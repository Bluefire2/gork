import { ChannelType, Client, GatewayIntentBits, Events, Message, MessageReplyOptions, OmitPartialGroupDMChannel, Partials } from 'discord.js';
import { FunctionCallingConfigMode, GoogleGenAI, Part } from '@google/genai';
import { buildPrompt, MESSAGE_HISTORY_LIMIT } from './prompt';
import { parseFlags, BotFlags } from './flags';
import { handleServerConfigCommand } from './commands';
import { getServerSetting } from './serverConfig';
import { OsrsTool } from './osrs';
import { OsrsLinkClient } from './osrsLink';
import { handleLinkCommand } from './linkCommands';
import { BankTool } from './bankTool';
import { RsnTool } from './rsnTool';
import { Research } from './research';
import { PROPOSE_DEEP_RESEARCH, proposalFromArgs, RESEARCH_DECLARATIONS, ResearchTool } from './researchTool';
import { replyCards } from './cards';
import { StatsCardTool } from './statsCardTool';
import { ConversationImages, fetchRepliedTo, hasImages, ViewImageTool } from './images';
import { splitMessage } from './split';
import { generateAnswer } from './generate';
import { newTrace, reduceStoredDmTraces, addTokens, saveTrace, traced, Trace } from './trace';
import { BUILD_ID } from './version';
import * as fs from 'fs';
import * as path from 'path';

interface Config {
  token: string;
  test_token: string;
  gemini_api_key: string;
  // Optional: the rs-mcp public endpoint and its bearer token, for Old School RuneScape lookups
  osrs_mcp_url?: string;
  osrs_mcp_token?: string;
  // Optional: rs-mcp's bot routes (<rs-mcp URL>/bot) and their own token, for users linking
  // their RuneLite client and asking about their own bank and gear
  osrs_bot_url?: string;
  osrs_bot_token?: string;
}

// Load configuration
const configPath = path.join(__dirname, '..', 'config.json');
const config: Config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

// Determine which token to use based on TEST_MODE environment variable
const isTestMode = process.env.TEST_MODE === 'true';
const token = isTestMode ? config.test_token : config.token;

// Gemini model names
// Common model names: gemini-3.8-flash, gemini-4-argon, gemini-3.6-flash, gemini-3.5-flash-lite
// If models don't work, use listAvailableModels() to see what's actually available
const GEMINI_MODEL_REGULAR = 'gemini-3.8-flash';
const GEMINI_MODEL_ADVANCED = 'gemini-4-argon';

/**
 * Lists all available Gemini models (useful for debugging).
 * Uncomment the call to this function in the ready event to see available models.
 * Note: This may not work with all API configurations - check Google's documentation.
 */
async function listAvailableModels(): Promise<void> {
  try {
    // Try to list models - this API may vary
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + config.gemini_api_key);
    const data = await response.json() as { models?: Array<{ name: string }> };
    if (data.models) {
      console.log('Available Gemini models:');
      data.models.forEach((model) => {
        console.log(`  - ${model.name}`);
      });
    } else {
      console.log('Could not retrieve model list. Common model names:');
      console.log('  - gemini-3.8-flash');
      console.log('  - gemini-4-argon');
      console.log('  - gemini-3.6-flash');
      console.log('  - gemini-3.5-flash-lite');
    }
  } catch (error) {
    console.error('Error listing models:', error);
    console.log('Common model names to try:');
    console.log('  - gemini-3.8-flash');
    console.log('  - gemini-4-argon');
    console.log('  - gemini-3.6-flash');
    console.log('  - gemini-3.5-flash-lite');
  }
}

/**
 * Logs a message only when the bot is running in test mode.
 * @param args - Arguments to pass to console.log
 */
function log(...args: any[]): void {
  if (isTestMode) {
    console.log(...args);
  }
}

if (!token || token === 'YOUR_BOT_TOKEN_HERE' || token === 'YOUR_TEST_BOT_TOKEN_HERE') {
  console.error(`Error: ${isTestMode ? 'Test' : 'Regular'} bot token is not set in config.json`);
  process.exit(1);
}

if (!config.gemini_api_key || config.gemini_api_key === 'YOUR_GEMINI_API_KEY_HERE') {
  console.error('Error: Gemini API key is not set in config.json');
  process.exit(1);
}

// Initialize Gemini AI
const genAI = new GoogleGenAI({ apiKey: config.gemini_api_key });

// Old School RuneScape tools, if configured
const osrsTool = config.osrs_mcp_url && config.osrs_mcp_token
  ? new OsrsTool(config.osrs_mcp_url, config.osrs_mcp_token)
  : null;
if (!osrsTool) {
  console.log('OSRS tools disabled: osrs_mcp_url / osrs_mcp_token not set in config.json');
}

// Linking a user's RuneLite client and reading their own bank and gear, if configured
const osrsLinks = config.osrs_bot_url && config.osrs_bot_token
  ? new OsrsLinkClient(config.osrs_bot_url, config.osrs_bot_token)
  : null;
if (!osrsLinks) {
  console.log('OSRS account linking disabled: osrs_bot_url / osrs_bot_token not set in config.json');
}

// Appended to the prompt for --research, where the only allowed move is the proposal tool
const RESEARCH_BRIEF_INSTRUCTION =
  'The user asked for deep research with --research. Do not answer their question. Call ' +
  `${PROPOSE_DEEP_RESEARCH} with a self-contained brief of what they want researched, built from ` +
  'their message and the conversation, and up to three clarifying questions, only if the answers ' +
  'would change the research.';

// Create a new client instance
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
  ],
  // A DM channel is only cached once the bot has opened or fetched it, so without this partial
  // discord.js drops the messageCreate event of nearly every DM. It also applies to servers: a
  // message in a guild channel the bot never saw created (a thread started during a gateway gap)
  // used to be dropped and is now delivered with a skeletal channel object, which is enough for
  // replying and fetching history.
  partials: [Partials.Channel],
});

// Deep-research proposals, confirmations and background runs
const research = new Research(client, genAI);

// When the client is ready, run this code (only once)
client.once(Events.ClientReady, async () => {
  console.log(`Bot is ready! Running in ${isTestMode ? 'TEST' : 'REGULAR'} mode`);
  console.log(`Logged in as ${client.user?.tag}`);

  // DM traces from a build that stored the conversation are cut down to what is stored now
  void reduceStoredDmTraces().then((reduced) => {
    if (reduced > 0) console.log(`Removed the conversation text from ${reduced} stored DM trace(s)`);
  });

  // Runs that were in progress when the bot last stopped
  research.resume();

  // List available models on startup in test mode (useful for debugging)
  if (isTestMode) {
    await listAvailableModels();
  }
});

// Respond to messages that mention/tag the bot in a server, and to every message in a DM
client.on('messageCreate', async (message) => {
  // Ignore messages from bots, and system messages (pins, joins), which nobody wrote to the bot
  if (message.author.bot || message.system) return;

  // In a server the bot answers only when mentioned; a DM is always addressed to it. The
  // DirectMessages intent also delivers group DMs, where a partial channel can't even be sent to.
  if (message.guild) {
    if (!message.mentions.has(client.user!)) return;
  } else if (message.channel.type !== ChannelType.DM) {
    return;
  }

  // Everything the bot saw and did for this message, saved for bug reports
  const trace = newTrace(message, BUILD_ID);
  const started = Date.now();
  try {
    await handleMention(message, trace);
  } catch (error) {
    // Log the stack, not the error object: a DiscordAPIError carries the request body, which is
    // the bot's whole reply (in a DM, part of a private conversation), and the journal is more
    // widely readable than the traces
    trace.error = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error('Error handling message:', trace.error);
    await message.reply('Sorry, I encountered an error while processing your request.').catch(() => {});
  } finally {
    trace.durationMs = Date.now() - started;
    await saveTrace(trace);
  }
});

async function handleMention(message: OmitPartialGroupDMChannel<Message>, trace: Trace): Promise<void> {
  // Send a reply and note its ID in the trace
  const reply = async (options: string | MessageReplyOptions) => {
    trace.replies.push((await message.reply(options)).id);
  };

  // Extract the message content, removing the bot mention (there isn't one in a DM, usually)
  const rawMessageContent = message.content
    .replace(new RegExp(`<@!?${client.user?.id}>`, 'g'), '')
    .trim();

  // Parse flags from the message
  const { flags, content: userMessageContent } = parseFlags(rawMessageContent);
  trace.flags = flags;

  // Check if this is a server config command (handles before LLM call)
  const commandResult = handleServerConfigCommand(message, rawMessageContent);
  if (commandResult.handled) {
    trace.command = true;
    trace.response = commandResult.response;
    await reply(commandResult.response || 'Command processed.');
    return;
  }

  // --link, --unlink, --linkStatus. After the commands above, so a personality text that
  // mentions one of them still gets set. --link answers by DM itself: its answer holds the
  // user's upload token, which must not reach a channel or the trace.
  const linkResult = await handleLinkCommand(message, rawMessageContent, osrsLinks);
  if (linkResult.handled) {
    trace.command = true;
    trace.response = linkResult.response;
    trace.replies.push(...(linkResult.replies ?? []));
    if (!linkResult.sent) {
      await reply(linkResult.response || 'Command processed.');
    }
    return;
  }

  // A reply to a pending deep-research proposal confirms or cancels it
  if (userMessageContent && await research.handleReply(message, userMessageContent, flags, trace)) return;

  // If there's nothing to answer after removing the mention and flags, neither text nor an image
  // here or in the message replied to, send a default response. A message with no text at all
  // (possible in a DM, or when replying to the bot) is a sticker, forwarded message or some other
  // attachment, which the bot can't read.
  const repliedTo = await fetchRepliedTo(message);
  if (!userMessageContent && !hasImages(message) && !hasImages(repliedTo)) {
    await reply(message.content.trim()
      ? 'Hello! How can I help you?'
      : 'I can only read text and images (PNG, JPEG or WebP). What would you like to ask?');
    return;
  }

  // Show typing indicator
  await message.channel.sendTyping();

  // Fetch previous messages for context
  // Priority: server-level context flag > per-message flag > default
  // Cap at 100 messages maximum
  const serverContext = message.guild ? getServerSetting<number>(message.guild.id, 'context') : undefined;
  const contextLimit = Math.min(100, serverContext ?? flags.context ?? MESSAGE_HISTORY_LIMIT);
  const previousMessages = await message.channel.messages.fetch({
    limit: contextLimit,
    before: message.id
  });

  // Convert to array and reverse to get chronological order (oldest to newest)
  // Exclude the current message, other bots' messages and system messages (pin and join
  // notices, which have no text and would show up as blank lines) from history
  const messageHistory = Array.from(previousMessages.values())
    .filter(msg => !msg.system && (!msg.author.bot || msg.author.id === client.user?.id))
    .reverse();
  // If the message replies to one with images that isn't in there (too old, or another bot's), add
  // it: those images are sent to Gemini, which needs to see where they came from
  if (repliedTo && hasImages(repliedTo) && !messageHistory.some(msg => msg.id === repliedTo.id)) {
    messageHistory.push(repliedTo);
    messageHistory.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  }
  trace.context = { limit: contextLimit, messages: messageHistory.length };

  // Images in this message and the one it replies to go with the prompt. The others are only
  // markers in it, and cost nothing unless Gemini opens one (--research allows no other tool).
  // Replying to one of the bot's own cards often just continues the chat, so a card is sent only
  // if the message has no text of its own, or for --research, where Gemini couldn't open it.
  const sendOwnCards = !userMessageContent || flags.research;
  const images = new ConversationImages(message, repliedTo, messageHistory, client.user?.id, sendOwnCards);
  const canViewImages = images.hasUnsent && !flags.research;
  if (images.count > 0) trace.images = { inConversation: images.count, sent: [] };

  // OSRS tools, unless the server can't be reached right now
  const osrs = osrsTool ? await osrsTool.ifAvailable() : null;

  // Gemini may propose deep research, unless this person or server can't run one right now
  const researchTool = research.offersTool(message) ? new ResearchTool() : null;

  // Build the prompt for Gemini with message history
  // Pass the cleaned content (without flags) as an override
  const prompt = buildPrompt(message, messageHistory, client.user?.id, userMessageContent, osrs !== null, researchTool !== null, images, canViewImages, osrsLinks !== null);

  // Determine which model to use based on flags
  const model = flags.advanced ? GEMINI_MODEL_ADVANCED : GEMINI_MODEL_REGULAR;
  trace.model = model;
  trace.prompt = prompt;

  // Log the prompt being sent to Gemini
  log(`Prompt being sent to Gemini (model: ${model}):`);
  log('---');
  log(prompt);
  log('---');

  // --research: no answer, just a research brief for the user to confirm
  if (flags.research) {
    const refusal = research.refusal(message.guildId, message.author.id);
    if (refusal) {
      trace.research = { refused: refusal };
      await reply(refusal);
      return;
    }
    const response = await genAI.models.generateContent({
      model: model,
      contents: [{ text: prompt }, ...await images.directParts(trace.images?.sent ?? []), { text: RESEARCH_BRIEF_INSTRUCTION }],
      config: {
        tools: [{ functionDeclarations: RESEARCH_DECLARATIONS }],
        toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [PROPOSE_DEEP_RESEARCH] } },
        // Mode ANY with automatic calling would loop: the only allowed response is a tool call
        automaticFunctionCalling: { disable: true },
      },
    });
    addTokens(trace, response);
    const call = response.functionCalls?.find((c) => c.name === PROPOSE_DEEP_RESEARCH);
    trace.toolCalls = [{ name: PROPOSE_DEEP_RESEARCH, args: call?.args }];
    const proposal = call ? proposalFromArgs(call.args) : null;
    if (!proposal) {
      await reply("I couldn't turn that into a research brief. Try stating the question in a sentence or two.");
      return;
    }
    await research.propose(message, proposal, flags, trace);
    return;
  }

  // The RSN tool (which can only change this author's saved name) and the stats-card tool
  // (which decides whether the skills card is attached) come with the OSRS tools
  const tools = [
    ...(researchTool ? [traced(researchTool, trace)] : []),
    ...(osrs
      ? [traced(message.guild ? osrs : osrs.forDm(), trace), traced(new RsnTool(message.author.id), trace), traced(new StatsCardTool(), trace)]
      : []),
    // The author's own bank and gear, and only theirs: the tool is bound to their Discord ID.
    // What it returns stays out of the trace.
    ...(osrsLinks ? [traced(new BankTool(message.author.id, osrsLinks), trace, { privateResults: true })] : []),
    // Last, because it comes and goes with the conversation's images: the tools before it then
    // stay the same start of the request, which is what Gemini can cache
    ...(canViewImages && trace.images ? [traced(new ViewImageTool(images, trace.images.sent), trace)] : []),
  ];

  const promptParts: Part[] = [{ text: prompt }, ...await images.directParts(trace.images?.sent ?? [])];

  // Gemini may propose deep research, which ends the exchange: the user is asked to confirm instead
  // of getting an answer
  const { text, history } = await generateAnswer(genAI, model, promptParts, tools, trace, () => !!researchTool?.proposal);
  if (researchTool?.proposal) {
    await research.propose(message, researchTool.proposal, flags, trace);
    return;
  }
  trace.response = text;

  // Log the response from Gemini
  log('Response from Gemini:');
  log('---');
  log(text);
  log('---');

  // Cards attached to the first reply: a skills card for each player Gemini looked up and asked
  // to show, a chart for each item whose price history it looked up
  const files = await replyCards(history);
  trace.cards = files.map((f) => f.name ?? '');

  // Check if we got a valid response
  if (!text || text.trim().length === 0) {
    await reply(files.length > 0 ? { files } : 'I received an empty response from Gemini.');
    return;
  }

  // A reply longer than a Discord message goes out in pieces cut at paragraph or line breaks;
  // the first is a reply to the mention and carries the cards, the rest follow it in the channel
  const pieces = splitMessage(text);
  await reply({ content: pieces[0], files });
  for (const piece of pieces.slice(1)) {
    trace.replies.push((await message.channel.send(piece)).id);
  }
}

// Log in to Discord with your client's token
client.login(token).catch((error) => {
  console.error('Failed to login:', error);
  process.exit(1);
});

