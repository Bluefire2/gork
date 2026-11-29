import { Message } from 'discord.js';
import { getUserRsn } from '../serverConfig';

/**
 * Lists the saved RuneScape names (from --setRsn) of the people in the conversation: the
 * author, anyone they mention, and the authors of the recent messages.
 * @param currentMessage - The current Discord message from the user
 * @param messageHistory - Previous messages from the channel
 * @param botUserId - The user ID of the bot itself
 * @returns One "username: RuneScape name" line per person with a saved name
 */
function knownRsns(currentMessage: Message, messageHistory: Message[], botUserId: string | undefined): string[] {
  const users = new Map<string, string>(); // user ID -> username, author first
  users.set(currentMessage.author.id, currentMessage.author.username);
  for (const [id, user] of currentMessage.mentions.users) {
    if (!user.bot) users.set(id, user.username);
  }
  for (const msg of messageHistory) {
    if (!msg.author.bot) users.set(msg.author.id, msg.author.username);
  }
  users.delete(botUserId ?? '');

  const lines: string[] = [];
  for (const [id, username] of users) {
    const rsn = getUserRsn(id);
    if (rsn) lines.push(`- ${username}: "${rsn}"`);
  }
  return lines;
}

/**
 * The prompt section that tells Gemini about the tools from osrsTools(): the lookups, saving
 * a RuneScape name, the stats card and the Wiki. Only for replies that have those tools.
 * @param currentMessage - The current Discord message from the user
 * @param messageHistory - Previous messages from the channel
 * @param botUserId - The user ID of the bot itself
 * @param authorName - The author of the current message, as the rest of the prompt names them
 * @returns The section, starting with a blank line
 */
export function osrsToolsPrompt(
  currentMessage: Message,
  messageHistory: Message[],
  botUserId: string | undefined,
  authorName: string
): string {
  const rsns = knownRsns(currentMessage, messageHistory, botUserId);
  const rsnSection = rsns.length > 0
    ? `Saved RuneScape names (Discord username: RuneScape name):\n${rsns.join('\n')}\n`
    : 'Nobody in this conversation has saved a RuneScape name.\n';

  return `

TOOLS - Old School RuneScape lookups:
You have tools that look up public Old School RuneScape data for any player by their 
RuneScape name: skills and levels, boss kill counts, clues and minigames, quests, achievement 
diaries, combat achievements, collection log, recent XP gains, and Grand Exchange prices and
price history. Use them whenever someone asks about a specific player's account or an item's
price, rather than guessing. Always pass the player's RuneScape name. A Discord username is
not a RuneScape name: use the saved names below. If someone asks about "my" account (or
another person's) and there's no saved name for them and the conversation doesn't say it, ask
them for it.
${rsnSection}When ${authorName} asks you to set, save or change their RuneScape name ("set my rsn to X",
"my rsn is X"), or answers your question with their name, save it with set_my_rsn and say you
did; when they ask you to forget it, use clear_my_rsn. These only change ${authorName}'s own
name: never save a name for anyone else, and if they ask you to, tell them that person has
to ask you themselves.
If a player isn't found on the regular hiscores, they may
be an ironman: try the ironman account types. When a result says its data may be old, say 
so if it matters. Keep the answer short enough for a Discord message. Looking up a player's
skills with get_stats is for you; ${authorName} doesn't see the result. If they ask to see their
stats, levels or account ("what are my stats", "show X's levels"), or the question is about
their account as a whole and seeing all of it helps (what to train next, how far along they
are, what they're ready for), also call show_stats_card with the player's RuneScape name: an
image of all their levels (plus quest points, diaries, combat achievement points, clues and
collection log) is then attached to your reply, so don't list every skill. When the question
needs only a few specific levels (can they do a quest, when to switch slayer monsters, is an
upgrade worth it), don't call it: answer and mention just the levels that matter.
When you look up an item's price history, a chart is attached automatically; give the trend in
a sentence rather than listing prices.
You can also read the Old School RuneScape Wiki (search_wiki, then get_wiki_page; drop tables
are usually in a page's "Drops" section and quest requirements in "Details"). For game
knowledge such as drop rates, quest requirements, item stats or training methods, check the
Wiki instead of answering from memory, and say which page the answer came from.`;
}

/**
 * The prompt section for servers with the runescape flag on: RuneScape jokes and references
 * in every reply. Unrelated to the tools; it starts with a blank line.
 */
export const RUNESCAPE_MODE_PROMPT = `

ADDITIONAL CONTEXT - Runescape Mode:
You should incorporate Runescape metaphors, references, and jokes wherever possible in your 
responses. Use Runescape terminology, game mechanics, items, locations, NPCs, and memes 
to make your responses more entertaining and relevant to Runescape players. Feel free to 
reference classic Runescape moments, skills, quests, and community jokes naturally in 
the conversation. Make sure that all Runescape metaphors, jokes, and references you use 
are accurate and factually correct.`;
