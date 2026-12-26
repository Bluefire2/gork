import { CallableTool, FunctionCall, GenerateContentResponse, Part, Tool } from '@google/genai';
import { Message } from 'discord.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { BotFlags } from './flags';
import { ImageTrace } from './images';

// One JSON file per message the bot handles (a mention in a server, or a DM), named by the
// message's ID, so a bug report only needs a message link. Only the newest MAX_TRACES are kept.
// A DM is stored in a reduced form with none of its text: see DmTrace.
export const TRACE_DIR = path.join(__dirname, '..', 'traces');
const MAX_TRACES = 500;

// Tool results can be large (a whole bank, a price history); the prompt and response are kept whole.
const MAX_TOOL_STRING = 4000;

export interface ToolCall {
  name?: string;
  args?: unknown;
  response?: unknown;
}

export interface Trace {
  build: string;
  time: string;
  durationMs?: number;
  guild: string | null;
  channel: string;
  message: string;
  author: string;
  content: string;
  flags?: BotFlags;
  // History actually fetched: the limit after server setting and cap, and the messages kept
  context?: { limit: number; messages: number };
  // true when a server config command answered instead of Gemini
  command?: boolean;
  model?: string;
  prompt?: string;
  // Images Gemini could have seen, and the ones it was sent (not the images themselves)
  images?: { inConversation: number; sent: ImageTrace[] };
  tokens?: TokenUsage;
  toolCalls?: ToolCall[];
  // Gemini wanted more tool calls than allowed, and was asked to answer without them
  toolLimitReached?: boolean;
  response?: string;
  // File names of the image cards attached to the first reply (stats cards need Gemini to ask)
  cards?: string[];
  // IDs of the messages the bot sent in reply
  replies: string[];
  error?: string;
  // Deep research: what this mention did about it (the run itself is in researchJobs.json)
  research?: ResearchTrace;
}

/**
 * Tokens of all the Gemini requests for a reply together. Each round of tool calls is a request
 * of its own that resends everything before it. A deep-research run itself is not included.
 */
export interface TokenUsage {
  requests: number;
  prompt: number;
  // The parts of the prompt that were images, and that Gemini had cached (billed at less)
  images: number;
  cached: number;
  output: number;
  thoughts: number;
}

/** Adds a request's tokens to the trace, as it happens, so they are kept if a later one fails. */
export function addTokens(trace: Trace, response: GenerateContentResponse): void {
  const usage = response.usageMetadata;
  const total = (trace.tokens ??= { requests: 0, prompt: 0, images: 0, cached: 0, output: 0, thoughts: 0 });
  total.requests += 1;
  total.prompt += usage?.promptTokenCount ?? 0;
  total.images += usage?.promptTokensDetails?.find((d) => d.modality === 'IMAGE')?.tokenCount ?? 0;
  total.cached += usage?.cachedContentTokenCount ?? 0;
  total.output += usage?.candidatesTokenCount ?? 0;
  total.thoughts += usage?.thoughtsTokenCount ?? 0;
}

export interface ResearchTrace {
  // A proposal was posted, and the user asked to confirm
  proposal?: { brief: string; questions: string[]; agent: string };
  // The user confirmed a proposal, starting this interaction
  jobId?: string;
  // The user cancelled a pending proposal
  dropped?: boolean;
  // A run or proposal was refused, and why
  refused?: string;
}

/**
 * What is stored for a DM: enough to see what the bot did and where it failed, and nothing that
 * either side wrote. A DM is a private conversation, so its text, the prompt (which also holds
 * the earlier messages), the answer, and the tool arguments and results never reach the disk.
 * This is a list of what to keep, not of what to drop, so a field added to Trace later stays out
 * of DM traces until someone adds it here.
 */
export interface DmTrace {
  build: string;
  time: string;
  durationMs?: number;
  guild: null;
  // Marks the reduced form
  private: true;
  channel: string;
  message: string;
  author: string;
  // Lengths in characters, in place of the text
  chars: { content: number; prompt?: number; response?: number };
  flags?: BotFlags;
  context?: { limit: number; messages: number };
  command?: boolean;
  model?: string;
  // Counts only: a file name is part of the conversation
  images?: { inConversation: number; sent: number; failed: number };
  tokens?: TokenUsage;
  // Tool names in the order they ran
  toolCalls?: string[];
  toolLimitReached?: boolean;
  // How many image cards were attached (their file names can hold a player or item name)
  cards?: number;
  replies: string[];
  error?: string;
  // Deep research is refused in a DM, so the reason is all there can be
  research?: { refused: string };
}

/** The reduced form of a DM's trace. Also given traces read back from disk, so nothing is assumed present. */
export function withoutContent(trace: Trace): DmTrace {
  return {
    build: trace.build,
    time: trace.time,
    durationMs: trace.durationMs,
    guild: null,
    private: true,
    channel: trace.channel,
    message: trace.message,
    author: trace.author,
    chars: { content: trace.content?.length ?? 0, prompt: trace.prompt?.length, response: trace.response?.length },
    flags: trace.flags,
    context: trace.context,
    command: trace.command,
    model: trace.model,
    images: trace.images && {
      inConversation: trace.images.inConversation,
      sent: trace.images.sent.filter((image) => !image.error).length,
      failed: trace.images.sent.filter((image) => image.error).length,
    },
    tokens: trace.tokens,
    toolCalls: Array.isArray(trace.toolCalls)
      ? trace.toolCalls.map((call) => (typeof call?.name === 'string' ? call.name : ''))
      : undefined,
    toolLimitReached: trace.toolLimitReached,
    cards: trace.cards?.length,
    replies: trace.replies ?? [],
    error: trace.error,
    research: trace.research?.refused ? { refused: trace.research.refused } : undefined,
  };
}

export function newTrace(message: Message, build: string): Trace {
  return {
    build,
    time: new Date().toISOString(),
    guild: message.guild ? `${message.guild.name} (${message.guild.id})` : null,
    channel: message.channelId,
    message: message.id,
    author: `${message.author.tag} (${message.author.id})`,
    content: message.content,
    replies: [],
  };
}

// Long strings cut short. Never throws: tracing must not affect the reply.
function truncated(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value, (_key, v) =>
      typeof v === 'string' && v.length > MAX_TOOL_STRING
        ? `${v.slice(0, MAX_TOOL_STRING)}... [${v.length - MAX_TOOL_STRING} more chars]`
        : v));
  } catch {
    return '[could not record]';
  }
}

// Stands in for a tool result that is private account data
export const PRIVATE_RESULT = '[not recorded: private account data]';

// A tool's refusal ({ error: "..." }), which says what went wrong and nothing about the account
function isErrorOnly(response: unknown): boolean {
  return typeof response === 'object' && response !== null
    && Object.keys(response).length === 1 && typeof (response as { error?: unknown }).error === 'string';
}

/**
 * Wraps a tool so each call it answers is added to the trace as it happens, so the calls made
 * before a failed Gemini request are still recorded. Also the one place tool calls are logged:
 * with their arguments for a server message, by name alone for a DM, whose arguments come from a
 * private conversation.
 *
 * `privateResults` is for a tool whose results are private account data (a bank): the trace then
 * keeps the call and its arguments but not what came back, unless it was an error.
 */
export function traced(tool: CallableTool, trace: Trace, options: { privateResults?: boolean } = {}): CallableTool {
  return {
    tool: (): Promise<Tool> => tool.tool(),
    async callTool(calls: FunctionCall[]): Promise<Part[]> {
      const parts = await tool.callTool(calls);
      // Without IDs, calls to the same function are matched in order
      const unmatched = [...calls];
      for (const part of parts) {
        const response = part.functionResponse;
        if (!response) continue;
        const i = unmatched.findIndex((c) => (response.id ? c.id === response.id : c.name === response.name));
        const call = i >= 0 ? unmatched.splice(i, 1)[0] : undefined;
        console.log(`Tool call: ${response.name}${trace.guild === null ? '' : ` ${JSON.stringify(call?.args ?? {})}`}`);
        (trace.toolCalls ??= []).push({
          name: response.name,
          args: truncated(call?.args),
          response: options.privateResults && !isErrorOnly(response.response)
            ? PRIVATE_RESULT
            : truncated(response.response),
        });
      }
      return parts;
    },
  };
}

/**
 * Writes the trace (a DM's in its reduced form) and deletes the oldest ones beyond the limit.
 * Never throws: a trace that can't be saved must not affect the reply.
 */
export async function saveTrace(trace: Trace, dir = TRACE_DIR, max = MAX_TRACES): Promise<void> {
  try {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const stored = trace.guild === null ? withoutContent(trace) : trace;
    await fs.writeFile(path.join(dir, `${trace.message}.json`), JSON.stringify(stored, null, 2), { mode: 0o600 });

    // Message IDs are snowflakes, which sort by creation time
    const ids = (await fs.readdir(dir))
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => BigInt(f.slice(0, -'.json'.length)))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const id of ids.slice(0, Math.max(0, ids.length - max))) {
      await fs.rm(path.join(dir, `${id}.json`), { force: true });
    }
  } catch (error) {
    console.error('Could not save trace:', error);
  }
}

// The top-level guild line of a DM's trace as saveTrace writes it, for a file that won't parse
const DM_GUILD_LINE = /^  "guild": null,?\r?$/m;

/**
 * Rewrites DM traces that an earlier build saved in full into the reduced form, and returns how
 * many it changed. A DM trace that can't be read back (cut short by a crash mid-write) still
 * holds its text and is no use for debugging, so it is deleted. Run at startup. Server traces
 * and DM traces already reduced are left alone. Never throws.
 */
export async function reduceStoredDmTraces(dir = TRACE_DIR): Promise<number> {
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return 0; // no traces yet
  }
  let reduced = 0;
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue;
    const filePath = path.join(dir, file);
    let text: string | undefined;
    try {
      text = await fs.readFile(filePath, 'utf-8');
      const trace = JSON.parse(text);
      if (trace?.guild !== null || trace.private === true) continue;
      await fs.writeFile(filePath, JSON.stringify(withoutContent(trace), null, 2), { mode: 0o600 });
      reduced++;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') continue; // pruned by saveTrace in the meantime
      // The error's name or code only: a JSON parse error quotes the text it choked on
      const why = code ?? (error instanceof Error ? error.name : 'error');
      if (text !== undefined && DM_GUILD_LINE.test(text)) {
        const deleted = await fs.rm(filePath, { force: true }).then(() => true, () => false);
        console.error(`DM trace ${file} could not be reduced (${why}): ${deleted ? 'deleted it' : 'COULD NOT DELETE IT, it still holds the conversation'}`);
      } else {
        console.error(`Could not check trace ${file}: ${why}`);
      }
    }
  }
  return reduced;
}
