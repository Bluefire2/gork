import { CallableTool } from '@google/genai';
import { OsrsTool } from './mcpTool';
import { RsnTool } from './rsnTool';
import { StatsCardTool } from './statsCardTool';

// Everything Old School RuneScape: the prompt sections (prompt.ts), the tools Gemini gets
// (the rs-mcp lookups in mcpTool.ts, rsnTool.ts, statsCardTool.ts) and the image cards drawn
// from their results (cards.ts). The rest of the bot uses only what this file exports.

export { osrsToolsPrompt, RUNESCAPE_MODE_PROMPT } from './prompt';
export { replyCards } from './cards';

export interface OsrsConfig {
  // Optional: the rs-mcp public endpoint and its bearer token, for Old School RuneScape lookups
  osrs_mcp_url?: string;
  osrs_mcp_token?: string;
}

// The connection to the rs-mcp server, shared by all messages; null until configured.
let lookups: OsrsTool | null = null;

/**
 * Sets up the OSRS tools from config.json. Call once at startup.
 * @returns False if they aren't configured: osrsTools() then always returns none.
 */
export function configureOsrs(config: OsrsConfig): boolean {
  lookups = config.osrs_mcp_url && config.osrs_mcp_token
    ? new OsrsTool(config.osrs_mcp_url, config.osrs_mcp_token)
    : null;
  return lookups !== null;
}

/**
 * The OSRS tools for one reply: the lookups, the RSN tool (which can only change this
 * author's saved name) and the stats-card tool (which decides whether the skills card is
 * attached). All or nothing: when the lookups aren't configured or their server can't be
 * reached right now there are none, and the reply's prompt must then leave out
 * osrsToolsPrompt().
 * @param authorId - The user ID of the author of the message being answered
 */
export async function osrsTools(authorId: string): Promise<CallableTool[]> {
  const available = lookups ? await lookups.ifAvailable() : null;
  return available ? [available, new RsnTool(authorId), new StatsCardTool()] : [];
}
