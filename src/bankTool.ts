import { CallableTool, FunctionCall, FunctionDeclaration, Part, Tool } from '@google/genai';
import { BankQuery, OsrsLinkClient, OsrsLinkError } from './osrsLink';

const RSN = {
  type: 'string',
  description:
    'Which of their own linked accounts, when they have more than one and say which. Omit for ' +
    'the one they played most recently.',
};

const DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_my_bank',
    description:
      "The bank of the person you're replying to, as last seen by their own RuneLite client: " +
      "items with quantities and Grand Exchange values, the whole bank's total value, and when " +
      'it was last updated (updated_at; the bank only updates when they open it in game). Only ' +
      "ever their own bank: there is no way to look at anyone else's. Needs them to have linked " +
      'RuneLite with --link.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Only items whose name contains this text' },
        min_value: { type: 'integer', description: 'Only stacks worth at least this many gp' },
        sort: { type: 'string', enum: ['value', 'quantity', 'name'], description: 'Default: value' },
        limit: { type: 'integer', description: 'Max items to list, 1-500. Default 50' },
        rsn: RSN,
      },
    },
  },
  {
    name: 'get_my_gear',
    description:
      "What the person you're replying to is wearing (by slot), carrying in their inventory, and " +
      "has in their rune pouch and quiver, as last reported by their own RuneLite client. Each " +
      'section has its own age: hours old means a past session, not what they carry now. Only ' +
      'ever their own. Needs them to have linked RuneLite with --link.',
    parametersJsonSchema: { type: 'object', properties: { rsn: RSN } },
  },
];

const NOT_LINKED =
  "They haven't linked their RuneLite client, so you can't see their bank or gear. They can " +
  'link it by sending you --link: you then DM them a short setup. It needs a RuneLite plugin, ' +
  'not their RuneScape password.';
const UNAVAILABLE = 'Their bank and gear are unavailable right now.';

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function integer(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : undefined;
}

/** Gemini's arguments, kept to what the route accepts (it refuses anything else). */
function bankQuery(args: Record<string, unknown>): BankQuery {
  const sort = args.sort === 'quantity' || args.sort === 'name' || args.sort === 'value' ? args.sort : undefined;
  const query: BankQuery = {
    rsn: text(args.rsn, 40),
    search: text(args.search, 100),
    min_value: integer(args.min_value, 0, Number.MAX_SAFE_INTEGER),
    sort,
    limit: integer(args.limit, 1, 500),
  };
  // Drop what wasn't given, so the server's defaults apply
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
}

/**
 * Lets Gemini read the message author's own bank and gear, from the RuneLite client they linked
 * with --link. Made per message and bound to its author, like RsnTool: the Discord ID sent to
 * rs-mcp is never an argument, so nothing in a message or in Gemini's reasoning can point it at
 * someone else's account.
 *
 * The results are private account data. Wrap this with `traced(..., { privateResults: true })`
 * so a server's trace keeps the call but not what came back.
 */
export class BankTool implements CallableTool {
  constructor(private readonly userId: string, private readonly links: OsrsLinkClient) {}

  async tool(): Promise<Tool> {
    return { functionDeclarations: DECLARATIONS };
  }

  // Gemini's automatic function calling hands every tool all of a turn's calls; skip the rest.
  async callTool(functionCalls: FunctionCall[]): Promise<Part[]> {
    const parts: Part[] = [];
    for (const call of functionCalls) {
      if (call.name !== 'get_my_bank' && call.name !== 'get_my_gear') continue;
      parts.push({ functionResponse: { id: call.id, name: call.name, response: await this.run(call) } });
    }
    return parts;
  }

  private async run(call: FunctionCall): Promise<Record<string, unknown>> {
    const args = call.args ?? {};
    try {
      const output = call.name === 'get_my_bank'
        ? await this.links.bank(this.userId, bankQuery(args))
        : await this.links.gear(this.userId, text(args.rsn, 40));
      return { output };
    } catch (error) {
      if (error instanceof OsrsLinkError) {
        if (error.code === 'not_linked') return { error: NOT_LINKED };
        // The server's own wording, about the link's state: nothing from the account or the chat
        if (error.code === 'no_snapshot' || error.code === 'unknown_rsn') return { error: error.message };
        console.error(`Bank tool call failed: ${call.name} ${error.code} ${error.status}`);
      } else {
        console.error(`Bank tool call failed: ${call.name} ${error instanceof Error ? error.name : 'error'}`);
      }
      return { error: UNAVAILABLE };
    }
  }
}
