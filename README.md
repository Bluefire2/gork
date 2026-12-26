# Discord Bot - TypeScript + discord.js v14

A Discord bot scaffold built with TypeScript and discord.js v14.

## Setup

1. Install dependencies:
```bash
npm install
```

2. Copy the example config file and add your bot tokens:
```bash
cp config.json.example config.json
```

3. Edit `config.json` and add your bot tokens and Gemini API key:
```json
{
  "token": "YOUR_ACTUAL_BOT_TOKEN",
  "test_token": "YOUR_TEST_BOT_TOKEN",
  "gemini_api_key": "YOUR_GEMINI_API_KEY"
}
```

**Configuration Parameters:**
- `token` - Your main Discord bot token (used in regular/production mode)
- `test_token` - Your test Discord bot token (used in test mode)
- `gemini_api_key` - Your Google Gemini API key (required for AI functionality)
- `osrs_mcp_url`, `osrs_mcp_token` - Optional. The public endpoint of the
  [rs-mcp](https://github.com/Bluefire2/rs-mcp) server and its bearer token. When both are set,
  Gemini can look up Old School RuneScape data (stats, boss kill counts, quests, diaries, gains,
  GE prices and price history) for any player by name, and read OSRS Wiki pages for game
  knowledge. The endpoint serves public data only. If it can't be reached, the bot answers
  without these tools. The production token is in the rs-mcp project's Secret Manager as
  `osrs-mcp-public-api-tokens`. Replies get image cards (`src/cards.ts`): a player's skills tab
  (with quest points, diaries, combat achievements, clues and collection log underneath) when
  their stats are looked up *and* Gemini calls `show_stats_card` (`src/statsCardTool.ts`),
  which the prompt tells it to do only when someone asks to see their stats or the question is
  about their account as a whole, not for answers that need a couple of levels; and a price
  chart whenever an item's price history is looked up. Skill and
  progress icons are from the [OSRS Wiki](https://oldschool.runescape.wiki) and fonts from
  [RuneStar/fonts](https://github.com/RuneStar/fonts) under CC0, both in `assets/osrs/`; item
  icons for the price chart are fetched from the Wiki when needed.

  Users can save their RuneScape name by just telling the bot ("set my rsn to Lynx Titan",
  "forget my rsn"), which Gemini does with the `set_my_rsn` / `clear_my_rsn` tools
  (`src/rsnTool.ts`), or with `--setRsn <name>`, `--getRsn` and `--removeRsn`. Then "what are my
  stats?" works without asking. The tools are bound to the message's author, so nobody can set
  someone else's name. The name is per Discord user, the same in every server and DMs, and
  stored in `serverConfig.json` under `users`. Saved names of the people in the conversation
  are passed to Gemini.
- `osrs_bot_url`, `osrs_bot_token` - Optional. rs-mcp's bot routes (`<rs-mcp URL>/bot`) and
  their token, which is a different one from `osrs_mcp_token` because it reaches private data
  (production: the `osrs-mcp-bot-api-tokens` secret). When both are set, people can link their
  own RuneLite client and ask gork about their own bank and gear; see below.

**Your own bank and gear:** `--link` makes gork DM you three settings for the
[Group Ironmen Tracker](https://github.com/christoabrown/group-ironmen-tracker) RuneLite plugin
(Plugin Hub; no group ironman account needed). Once your client has sent your bank, "what's in my
bank?", "can I afford a whip?" or "what am I wearing?" work, in a DM or a server. `--linkStatus`
shows what gork has, `--unlink` deletes your token and everything stored, and `--link` again
replaces the token. How it stays yours (`src/linkCommands.ts`, `src/bankTool.ts`,
`src/osrsLink.ts`):
- No RuneScape login is involved. Your client is already logged in; the token only lets it
  upload to rs-mcp, and can't read anything back.
- The token is sent by DM even when you ask in a channel, and is never written to a trace or
  the journal. rs-mcp stores only its hash.
- Only you can ask about your bank. The tools Gemini gets (`get_my_bank`, `get_my_gear`) are
  bound to the message author's Discord ID, which is not an argument, so no message can point
  them at someone else. rs-mcp stores each user's data under their Discord ID.
- If you ask in a server, the answer is in the channel like any other, but what the tools
  returned is left out of that message's trace.
- Whoever runs rs-mcp can read what is stored there (bank, inventory, worn gear, rune pouch,
  quiver). The plugin also sends skills, position and HP, which rs-mcp discards.

**Where gork answers:** in a server channel, any message that mentions the bot; in a DM, every
message (no mention needed). DMs get the same features - flags like `--advanced`, the OSRS tools,
`--setRsn`, `--link` and `--version` - with the DM's own recent messages as context. Server settings
(`--setFlag`, `--setPersonality` and friends) belong to a server, so in a DM those commands get
an explanation instead, and no server's personality or `runescape` mode applies. Deep research
is refused in DMs because its daily limit is per server. Note that anyone who shares a server
with the bot can DM it, and DMs have no per-server controls or limits of their own.

**Images:** gork can see PNG, JPEG and WebP attachments (`src/images.ts`). To keep the cost down,
only images the user is evidently asking about are sent to Gemini with the prompt: those in the
message itself and in the message it replies to, at most 4. So replying to a picture with just a
mention works. Any other image in the recent messages is only a `[image N: file name]` marker in
the prompt, and is not downloaded; Gemini can open one with the `view_image` tool when the answer
depends on it, at most 2 per reply. Large images are fetched scaled down by Discord's media proxy.
An image costs about 1,100 prompt tokens each time it is sent (measured 2026-12), and it is sent
again with every later round of tool calls in the same reply. GIFs, stickers, forwarded messages
and link previews are not supported, and gork's own cards are skipped unless
replied to: then they are sent if the reply has no text (or uses `--research`), and otherwise
left for Gemini to open.

**Deep research:** for questions that deserve a proper multi-source investigation, gork can hand
them to Gemini's Deep Research agent, which takes 5–20 minutes and sends the report by DM
(`src/research.ts`, `src/researchTool.ts`). Either Gemini proposes it when a question clearly
calls for it, or the user asks for it with `--research` (`-r`). Either way nothing runs until the
user confirms: gork posts the research brief and up to three clarifying questions, and the user
replies to that message with answers (or just "go"), or "cancel". The proposal is forgotten after
30 minutes, or if the bot restarts. The run then goes to the agent in the background; when it is
done, the user gets a DM with the start of the report and the whole report attached as Markdown
(posted in the channel instead if their DMs are closed), and a short "done" reply in the channel.
`--advanced` with `--research` (or on the confirmation) picks the slower, more thorough "max"
agent. Each run costs real money (roughly $1–3, max agent $3–7, billed to the Gemini key), so:
one running job per user, three overall, and a per-server daily limit of 5 (`--setFlag="researchDaily: N"`);
`--setFlag="research: false"` turns the feature off for a server. Runs are recorded in
`researchJobs.json` (gitignored; also what resumes polling after a restart) and reports in
`research/<interaction ID>.md`. Needs `@google/genai` 2.x (Interactions API) and Node 20+.

**Getting a Gemini API Key:**
1. Go to https://aistudio.google.com/app/apikey
2. Create a new API key or use an existing one
3. Copy the API key and add it to `config.json`

## Running the Bot

### Development Mode (with hot reload using ts-node)

**Regular mode:**
```bash
npm run dev
```

**Test mode:**
```bash
npm run dev:test
```

### Production Mode (compiled)

1. Build the TypeScript code:
```bash
npm run build
```

2. Run the bot:

**Regular mode:**
```bash
npm start
```

**Test mode:**
```bash
npm run test
```

## Scripts

- `npm run build` - Compile TypeScript to JavaScript
- `npm start` - Run the compiled bot in regular mode
- `npm run dev` - Run the bot in development mode (regular mode)
- `npm run dev:test` - Run the bot in development mode (test mode)
- `npm run test` - Run the compiled bot in test mode

## Bot Setup & Permissions

### OAuth Scopes Required
- `bot` - Required for all bots
- `applications.commands` - Optional (only needed if using slash commands)

### Bot Permissions Required
- **View Channels** - To see channels
- **Send Messages** - To send messages/replies
- **Read Message History** - To fetch previous messages for context
- **Use External Emojis** - Optional, for emoji support
- **Embed Links** - Optional, for rich embeds

### Gateway Intents
The bot asks for the Guilds, Guild Messages and Direct Messages intents (none of them
privileged) plus Message Content. Receiving DMs also needs the `Channel` partial, which
`src/index.ts` enables: otherwise discord.js drops a DM's message unless the bot has already
opened or fetched that DM channel since it started.

⚠️ **Important**: This bot requires the **Message Content Intent** (privileged intent), which must be enabled in the Discord Developer Portal:
1. Go to https://discord.com/developers/applications
2. Select your bot application
3. Go to the "Bot" section
4. Enable "Message Content Intent" under "Privileged Gateway Intents"

### Invite URL
Use this format to invite your bot (replace `YOUR_BOT_CLIENT_ID` with your bot's client ID):
```
https://discord.com/api/oauth2/authorize?client_id=YOUR_BOT_CLIENT_ID&permissions=19456&scope=bot
```

The permissions value `19456` includes: View Channels, Send Messages, Read Message History, Use External Emojis, and Embed Links.

## Test Mode

**Test mode** is a special debugging mode that provides additional logging and uses a separate bot token. When test mode is enabled:

- The bot uses `test_token` from `config.json` instead of the regular `token`
- Additional debug logging is enabled (prompts sent to Gemini, responses received, etc.)
- Available Gemini models are listed on startup
- Useful for development and testing without affecting your production bot

**How to enable test mode:**
- Set the `TEST_MODE` environment variable to `'true'` when running the bot
- Or use the test mode npm scripts: `npm run dev:test` or `npm run test`

**What is `test_token`?**
The `test_token` is a separate Discord bot token used exclusively when running in test mode. This allows you to:
- Test bot functionality without affecting your production bot
- Use a different bot account for development/testing
- Keep your production bot running while testing new features

You can create a separate Discord application in the Discord Developer Portal to get a test bot token, or use a different bot token from an existing application.

## Deployment

The bot runs on a small Linux VM (Debian, Node at `/usr/bin/node`) as a systemd service.
Files in `deploy/`:

- `gork.service` - systemd unit. Runs `node dist/index.js` from `/opt/gork` as the `gork` user, restarts on failure, and gives up after 5 failed starts in 5 minutes.
- `deploy.sh` - run on the VM with `sudo`. Creates the user and the `/opt/gork` checkout on first run, fast-forwards to `origin/master`, runs `npm ci` and `npm run build`, installs the unit, restarts, and waits for `Bot is ready!` in the journal.

First install:
```bash
curl -fsSLO https://raw.githubusercontent.com/Bluefire2/gork/master/deploy/deploy.sh
sudo bash deploy.sh   # stops and asks for /opt/gork/config.json
sudo cp config.json.example /opt/gork/config.json && sudo nano /opt/gork/config.json
sudo bash deploy.sh
```

Subsequent deploys:
```bash
sudo bash /opt/gork/deploy/deploy.sh
```

Logs: `journalctl -u gork -f`

Traces: every message the bot handles (a mention in a server, or a DM) is saved to `traces/<message ID>.json` (gitignored, newest 500 kept): the parsed flags, model, full prompt and history length, which images were sent, token counts, tool calls, response, any error, and the IDs of its replies. Useful for bug reports - see AGENTS.md.

DMs are private: the bot stores none of their text, apart from a RuneScape name you ask it to save. A DM's trace keeps only what is needed to debug a failure (IDs, the author, timing, model, flags, the names of the tools called, text lengths, any error), and the logs name a DM's tool calls without their arguments. The message still goes to Gemini to be answered, and Discord keeps the conversation as it does any DM.

Deep-research runs are in `researchJobs.json` (newest 200 finished kept, running ones always) and their reports in `research/`. Both are written by the bot next to `serverConfig.json`; keep `researchJobs.json` across deploys, or runs in progress at restart are lost.

## Notes

- The bot automatically switches between tokens based on the `TEST_MODE` environment variable
- `config.json` is gitignored to protect your tokens and API keys
- Make sure to add your actual tokens and Gemini API key to `config.json` before running the bot

