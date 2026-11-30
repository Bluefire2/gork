import { failureCodes } from './osrs';

// Covers a Cloud Run cold start of the rs-mcp server.
const TIMEOUT_MS = 30_000;

/** The three Group Ironmen Tracker settings that link a user's RuneLite client. */
export interface LinkSettings {
  base_url: string;
  group: string;
  // Lets the user's client upload, and nothing else. Goes to that user by DM only: never into
  // a channel, a trace or the journal.
  token: string;
  // An earlier token of theirs was replaced, and no longer works
  replaced: boolean;
}

export interface LinkStatus {
  linked: boolean;
  // The rs-mcp owner, whose data comes from their own plugin setup rather than a link
  owner?: boolean;
  created_at?: string | null;
  accounts?: { rsn: string; bank_updated_at: string | null }[];
}

export interface BankQuery {
  rsn?: string;
  search?: string;
  min_value?: number;
  sort?: 'value' | 'quantity' | 'name';
  limit?: number;
}

/**
 * A refusal from the routes, or a failure to reach them. `code` is the server's (`not_linked`,
 * `no_snapshot`, `unknown_rsn`, `owner`, ...) or `unavailable`. The message is the server's own
 * wording, written to be shown to the user, or for `unavailable` the failure's codes: it never
 * holds anything from a conversation.
 */
export class OsrsLinkError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = 'OsrsLinkError';
  }
}

/**
 * rs-mcp's bot routes (`<rs-mcp URL>/bot/...`): link a Discord user to their own RuneLite
 * client, and read back that user's own bank and gear. Unlike the public endpoint in osrs.ts,
 * these reach private data, with a token of their own.
 *
 * Every call names one Discord user, and rs-mcp answers for exactly that user. So the ID passed
 * here must always be the author of the message being answered, taken from Discord: never from
 * the message's text and never from Gemini.
 */
export class OsrsLinkClient {
  private readonly url: string;

  constructor(url: string, private readonly token: string) {
    this.url = url.replace(/\/+$/, '');
  }

  link(discordId: string): Promise<LinkSettings> {
    return this.post('link', { discord_id: discordId });
  }

  unlink(discordId: string): Promise<{ unlinked: boolean }> {
    return this.post('unlink', { discord_id: discordId });
  }

  status(discordId: string): Promise<LinkStatus> {
    return this.post('status', { discord_id: discordId });
  }

  bank(discordId: string, query: BankQuery = {}): Promise<Record<string, unknown>> {
    return this.post('bank', { ...query, discord_id: discordId });
  }

  gear(discordId: string, rsn?: string): Promise<Record<string, unknown>> {
    return this.post('gear', { ...(rsn ? { rsn } : {}), discord_id: discordId });
  }

  private async post<T>(route: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.url}/${route}`, {
        method: 'POST',
        // "Bot", not "Bearer": see rs-mcp's bot_api.py
        headers: { Authorization: `Bot ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new OsrsLinkError('unavailable', 0, failureCodes(error));
    }
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const refusal = (data ?? {}) as { error?: unknown; message?: unknown };
      throw new OsrsLinkError(
        typeof refusal.error === 'string' ? refusal.error : 'unavailable',
        response.status,
        typeof refusal.message === 'string' ? refusal.message : `HTTP ${response.status}`,
      );
    }
    if (data === null || typeof data !== 'object') {
      throw new OsrsLinkError('unavailable', response.status, 'not a JSON object');
    }
    return data as T;
  }
}
