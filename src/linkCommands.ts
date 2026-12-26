import { Message } from 'discord.js';
import { LinkSettings, LinkStatus, OsrsLinkClient, OsrsLinkError } from './osrsLink';

export interface LinkCommandResult {
  handled: boolean;
  // What the command did, safe to show in the channel and keep in the trace: never the token
  response?: string;
  // The command already answered (by DM), so `response` is only for the trace
  sent?: boolean;
  // IDs of the messages it sent itself
  replies?: string[];
}

const NOT_CONFIGURED = "❌ Linking a RuneLite client isn't set up on this bot.";
const UNAVAILABLE = "❌ I couldn't reach the RuneScape data service. Try again in a minute.";
const OWNER = "ℹ️ You run the data service: your bank already comes from your own plugin setup, so there's nothing to link or unlink.";

/**
 * The DM that links a RuneLite client. It is the only place the token appears, and it goes to
 * the person who asked and nobody else.
 */
function linkInstructions(settings: LinkSettings): string {
  return [
    '🔗 **Link your RuneLite client**',
    ...(settings.replaced ? ['Your previous token no longer works; use this one.'] : []),
    '',
    '1. In RuneLite, install **Group Ironmen Tracker** from the Plugin Hub (you don\'t need a group ironman account).',
    '2. In its settings, set:',
    `   • **Group Name**: \`${settings.group}\``,
    `   • **Group Token**: \`${settings.token}\``,
    `   • **Self Hosted Config > Server base URL override**: \`${settings.base_url}\``,
    '3. Log in and open your bank once. Then ask me things like "what\'s in my bank?" or "can I afford a whip?".',
    '',
    '**Good to know**',
    '• The token is not your RuneScape login. It only lets your client upload, and can\'t read anything back. Keep it to yourself anyway; `--link` again replaces it.',
    '• I keep your bank, inventory, worn gear, rune pouch and quiver. The plugin also sends your skills, position and HP, which are thrown away.',
    '• Only you can ask me about your bank. Whoever runs this bot can see what is stored.',
    '• The plugin talks to one server, so it stops updating groupiron.men if you use that.',
    '• `--unlink` deletes your token and everything stored. `--linkStatus` shows what I have.',
  ].join('\n');
}

function statusText(status: LinkStatus): string {
  if (!status.linked) {
    return "❌ You haven't linked a RuneLite client. Send `--link` and I'll DM you the setup.";
  }
  const accounts = status.accounts ?? [];
  if (accounts.length === 0) {
    return '🔗 Linked, but RuneLite hasn\'t sent anything yet. Check the plugin\'s three settings, log in, and open your bank once.';
  }
  const lines = accounts.map((account) => {
    const at = account.bank_updated_at ? Date.parse(account.bank_updated_at) : NaN;
    const bank = Number.isNaN(at)
      ? 'no bank yet (open your bank in game)'
      : `bank updated <t:${Math.floor(at / 1000)}:R>`;
    return `  • \`${account.rsn}\`: ${bank}`;
  });
  return `🔗 ${status.owner ? 'Your accounts' : 'Linked'}:\n${lines.join('\n')}`;
}

/** What to tell the user about a failed call, logging only its codes. */
function failure(command: string, error: unknown): string {
  if (error instanceof OsrsLinkError) {
    if (error.code === 'owner') return OWNER;
    console.error(`${command} failed: ${error.code} ${error.status} ${error.code === 'unavailable' ? error.message : ''}`);
  } else {
    console.error(`${command} failed: ${error instanceof Error ? error.name : 'error'}`);
  }
  return UNAVAILABLE;
}

/**
 * Handles --link, --unlink and --linkStatus, which connect the author's own RuneLite client so
 * they can ask about their bank and gear. They work in a server or a DM, always for the
 * message's author.
 *
 * --link answers by DM even when it was sent in a channel, because the answer holds the upload
 * token. That token must not reach a channel, the trace or the journal, so this function sends
 * the DM itself and returns only a description of what it did.
 */
export async function handleLinkCommand(
  message: Message,
  content: string,
  links: OsrsLinkClient | null,
): Promise<LinkCommandResult> {
  const command = content.match(/--(linkStatus|unlink|link)(?![A-Za-z])/i)?.[1].toLowerCase();
  if (!command) {
    return { handled: false };
  }
  if (!links) {
    return { handled: true, response: NOT_CONFIGURED };
  }
  const userId = message.author.id;

  if (command === 'linkstatus') {
    try {
      return { handled: true, response: statusText(await links.status(userId)) };
    } catch (error) {
      return { handled: true, response: failure('--linkStatus', error) };
    }
  }

  if (command === 'unlink') {
    try {
      const { unlinked } = await links.unlink(userId);
      return {
        handled: true,
        response: unlinked
          ? '✅ Unlinked. Your token no longer works and your stored bank and gear are deleted. You can clear the plugin\'s settings or uninstall it.'
          : "⚠️ You hadn't linked a RuneLite client.",
      };
    } catch (error) {
      return { handled: true, response: failure('--unlink', error) };
    }
  }

  let settings: LinkSettings;
  try {
    settings = await links.link(userId);
  } catch (error) {
    return { handled: true, response: failure('--link', error) };
  }
  try {
    const sent = await message.author.send(linkInstructions(settings));
    return message.guild
      ? { handled: true, response: "📬 I've DMed you the setup for linking your RuneLite client." }
      : { handled: true, response: '[link setup sent]', sent: true, replies: [sent.id] };
  } catch (error) {
    // Closed DMs, most likely. The token made above was never delivered; the next --link
    // replaces it. Log the error's name and code only.
    const code = (error as { code?: unknown })?.code;
    console.error(`--link: could not DM the setup: ${error instanceof Error ? error.name : 'error'} ${typeof code === 'number' || typeof code === 'string' ? code : ''}`);
    return {
      handled: true,
      response: "❌ I couldn't DM you the setup. Allow direct messages from members of this server, or DM me `--link`.",
    };
  }
}
