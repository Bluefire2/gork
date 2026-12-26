import { CallableTool, FunctionCall, FunctionDeclaration, Part, Tool } from '@google/genai';
import { Attachment, Message, MessageReferenceType } from 'discord.js';

export const VIEW_IMAGE = 'view_image';

// Images sent with the prompt: those in the message itself, then those in the one it replies to.
const MAX_DIRECT = 4;
// Images from the rest of the conversation that Gemini may open per reply. Each lookup resends
// the prompt, and an opened image is sent again with every later round of tool calls.
const MAX_LOOKUPS = 2;

// The formats Gemini reads that Discord also serves as still images
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
// Bigger images are fetched scaled down, which bounds the download and the memory it takes
const MAX_SIDE = 2048;
const MAX_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_NAME = 80;

/** What the trace says about an image that was sent to Gemini, or would have been. */
export interface ImageTrace {
  number: number;
  message: string;
  name: string;
  // Why it was sent: it is in the message, in the message replied to, or Gemini opened it
  source: 'message' | 'reply' | 'lookup';
  type?: string;
  bytes?: number;
  error?: string;
}

interface ChatImage {
  number: number;
  messageId: string;
  author: string;
  name: string;
  url: string;
  // In the message replied to
  repliedTo: boolean;
  // Set for the images sent with the prompt
  direct?: 'message' | 'reply';
}

function imageAttachments(message: Message): Attachment[] {
  return [...message.attachments.values()].filter((a) => TYPES.has(mimeType(a.contentType)));
}

export function hasImages(message: Message | null): boolean {
  return message !== null && imageAttachments(message).length > 0;
}

/** The message this one replies to, or null if it isn't a reply or that message is gone. */
export async function fetchRepliedTo(message: Message): Promise<Message | null> {
  const reference = message.reference;
  // A forward also has a reference, to a message the bot may not be able to see
  if (!reference?.messageId || reference.type !== MessageReferenceType.Default) return null;
  if (reference.channelId !== message.channelId) return null;
  return message.channel.messages.fetch(reference.messageId).catch(() => null);
}

/**
 * The images in a conversation, numbered in the order they were posted. Only the ones the user
 * is evidently asking about are sent with the prompt: those in their message and in the message
 * it replies to. The rest are just markers in the text, neither downloaded nor sent, unless
 * Gemini opens one with view_image.
 */
export class ConversationImages {
  private readonly images: ChatImage[] = [];

  /**
   * @param message - The message being answered
   * @param repliedTo - The message it replies to, if any
   * @param history - The earlier messages in the prompt, oldest first
   * @param botUserId - The bot's own ID: its cards are left out, unless replied to
   * @param sendOwnCards - Whether the bot's cards in the message replied to are sent, rather than
   *   left as markers
   */
  constructor(
    message: Message,
    repliedTo: Message | null,
    history: Message[],
    botUserId: string | undefined,
    sendOwnCards: boolean
  ) {
    for (const msg of [...history, message]) {
      const source = msg.id === message.id ? 'message' : msg.id === repliedTo?.id ? 'reply' : undefined;
      const own = msg.author.id === botUserId;
      if (!source && own) continue;
      for (const attachment of imageAttachments(msg)) {
        this.images.push({
          number: this.images.length + 1,
          messageId: msg.id,
          author: own ? 'you' : msg.author.username,
          name: cleanName(attachment.name),
          url: imageUrl(attachment),
          repliedTo: source === 'reply',
          direct: own && !sendOwnCards ? undefined : source,
        });
      }
    }
    // Past the limit an image is still there to be opened, like one from the history
    const direct = [
      ...this.images.filter((i) => i.direct === 'message'),
      ...this.images.filter((i) => i.direct === 'reply'),
    ];
    for (const image of direct.slice(MAX_DIRECT)) image.direct = undefined;
  }

  get count(): number {
    return this.images.length;
  }

  /** Whether any image is sent with the prompt. */
  get hasDirect(): boolean {
    return this.images.some((i) => i.direct);
  }

  /** Whether any image was left out of the prompt. */
  get hasUnsent(): boolean {
    return this.images.some((i) => !i.direct);
  }

  find(number: number): ChatImage | undefined {
    return this.images.find((i) => i.number === number);
  }

  /**
   * The markers for a message's images, to follow its text: " [image 2: cat.png]". One that was
   * replied to but not sent says so, since nothing else tells Gemini what the reply is to.
   */
  markers(messageId: string): string {
    return this.images
      .filter((i) => i.messageId === messageId)
      .map((i) => ` [image ${i.number}: ${i.name}]${i.repliedTo && !i.direct ? ' (in the message they are replying to)' : ''}`)
      .join('');
  }

  /** The parts that follow the prompt text: each image sent with it, after a line naming it. */
  async directParts(trace: ImageTrace[]): Promise<Part[]> {
    const direct = this.images.filter((i) => i.direct);
    const loaded = await Promise.all(direct.map((i) => load(i, i.direct!)));
    const parts: Part[] = [];
    direct.forEach((image, i) => {
      const { data, trace: entry } = loaded[i];
      trace.push(entry);
      const where = image.direct === 'message' ? 'the message you are answering' : 'the message it replies to';
      const label = `Image ${image.number}, posted by ${image.author} in ${where}`;
      if (data) {
        parts.push({ text: `${label}:` }, { inlineData: data });
      } else {
        parts.push({ text: `${label}, could not be loaded, so you can't see it.` });
      }
    });
    return parts;
  }
}

const DECLARATIONS: FunctionDeclaration[] = [
  {
    name: VIEW_IMAGE,
    description:
      'Look at an image posted earlier in the conversation, by the number in its ' +
      '"[image N: file name]" marker. Costs money, so only when your answer depends on what the ' +
      "image shows. Not out of curiosity, and not for images you've already been given. " +
      `At most ${MAX_LOOKUPS} per reply.`,
    parametersJsonSchema: {
      type: 'object',
      properties: { number: { type: 'integer', description: 'The number in the marker' } },
      required: ['number'],
    },
  },
];

/** Lets Gemini open an image from the history that was only a marker in the prompt. */
export class ViewImageTool implements CallableTool {
  private readonly opened = new Set<number>();

  constructor(private readonly images: ConversationImages, private readonly trace: ImageTrace[]) {}

  async tool(): Promise<Tool> {
    return { functionDeclarations: DECLARATIONS };
  }

  // Gemini's automatic function calling hands every tool all of a turn's calls; skip the rest.
  async callTool(functionCalls: FunctionCall[]): Promise<Part[]> {
    const parts: Part[] = [];
    for (const call of functionCalls) {
      if (call.name !== VIEW_IMAGE) continue;
      parts.push({ functionResponse: { id: call.id, name: call.name, ...(await this.view(Number(call.args?.number))) } });
    }
    return parts;
  }

  private async view(number: number): Promise<{ response: Record<string, string>; parts?: Part[] }> {
    const image = this.images.find(number);
    if (!image) return { response: { error: 'There is no image with that number.' } };
    if (image.direct || this.opened.has(number)) {
      return { response: { error: 'You were already given this image, or told it could not be loaded.' } };
    }
    if (this.opened.size >= MAX_LOOKUPS) {
      return { response: { error: `You can only open ${MAX_LOOKUPS} images per reply. Answer with what you have.` } };
    }
    this.opened.add(number);
    const { data, trace } = await load(image, 'lookup');
    this.trace.push(trace);
    if (!data) return { response: { error: 'The image could not be loaded.' } };
    return {
      response: { output: `Image ${number}, posted by ${image.author}, is attached.` },
      parts: [{ inlineData: data }],
    };
  }
}

function mimeType(contentType: string | null): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

// The name is the poster's text: keep it from breaking out of its marker
function cleanName(name: string): string {
  return name.replace(/[\[\]\s]+/g, ' ').trim().slice(0, MAX_NAME);
}

/** Discord's media proxy scales an image to the size asked for; small ones are fetched as posted. */
function imageUrl(attachment: Attachment): string {
  const { width, height } = attachment;
  const longest = Math.max(width ?? 0, height ?? 0);
  if (!width || !height || longest <= MAX_SIDE) return attachment.url;
  const scale = MAX_SIDE / longest;
  const url = new URL(attachment.proxyURL);
  url.searchParams.set('width', String(Math.max(1, Math.round(width * scale))));
  url.searchParams.set('height', String(Math.max(1, Math.round(height * scale))));
  url.searchParams.set('format', 'webp');
  return url.toString();
}

/** Downloads an image. Never throws: the reply goes on without one that can't be loaded. */
async function load(
  image: ChatImage,
  source: ImageTrace['source']
): Promise<{ data?: { mimeType: string; data: string }; trace: ImageTrace }> {
  const trace: ImageTrace = { number: image.number, message: image.messageId, name: image.name, source };
  try {
    const { type, bytes } = await download(image.url);
    return {
      data: { mimeType: type, data: bytes.toString('base64') },
      trace: { ...trace, type, bytes: bytes.length },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No file name: in a DM, that is part of a private conversation
    console.error(`Could not load an image: ${reason}`);
    return { trace: { ...trace, error: reason } };
  }
}

async function download(url: string): Promise<{ type: string; bytes: Buffer }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const type = mimeType(response.headers.get('content-type'));
  const problem = !response.ok
    ? `HTTP ${response.status}`
    : !TYPES.has(type)
      ? `unexpected type ${type || '(none)'}`
      : Number(response.headers.get('content-length')) > MAX_BYTES
        ? 'too large'
        : null;
  if (problem || !response.body) {
    await response.body?.cancel();
    throw new Error(problem ?? 'empty response');
  }
  // The length header can be missing, so the limit is also kept while reading
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error('too large');
    }
    chunks.push(value);
  }
  return { type, bytes: Buffer.concat(chunks) };
}
