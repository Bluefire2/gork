# gork

Discord bot (discord.js v14 + `@google/genai`). Models are hard-coded in `src/index.ts`
(`GEMINI_MODEL_REGULAR`, `GEMINI_MODEL_ADVANCED`). Setup and scripts: see README.md.

The pre-commit hook (`.githooks/pre-commit`, enabled by `npm install`) regenerates
`src/version.ts` and adds it to every commit. That build ID is what `--version` reports.

## Production

| | |
|---|---|
| GCP project | `gen-lang-client-0117549220` (display name "Personal") |
| VM | `discord-bot-vm`, zone `us-central1-c`, Debian 12, e2-micro |
| Checkout | `/opt/gork`, owned by system user `gork` |
| Service | systemd `gork.service` (unit source: `deploy/gork.service`) |
| Secrets | `/opt/gork/config.json` (mode 600, owner `gork`) - never in the repo or in chat |
| Per-server settings | `/opt/gork/serverConfig.json` - written by the bot, the only copy, keep it |
| Deep-research runs | `/opt/gork/researchJobs.json` (keep it: it resumes runs after a restart) and reports in `/opt/gork/research/` |
| Gemini key | the "Discord" API key in the same GCP project |

Deep research uses the Interactions API, which needs `@google/genai` 2.x. Don't move to 3.x
without checking: it needs Node 22 (the VM has 22.22 as of 2026-11) and changes the default
API version from `v1beta` to `v1`.

The external IP is ephemeral; nothing depends on it.

**Also on this VM - do not touch:** TeXifier, run by pm2 as user `chernyshov_k`
(`pm2-chernyshov_k.service` resurrects it at boot). gork is *not* in pm2 any more; never
`pm2 start` gork or restore an old pm2 dump that contains it, or two bots will answer.

## Deploying

1. Push to `master` on GitHub. `deploy.sh` always deploys `origin/master`.
2. On the VM: `sudo bash /opt/gork/deploy/deploy.sh`. It fast-forwards, runs `npm ci` and
   the build, installs the unit if it changed, restarts, and exits 0 only after the bot
   logs `Bot is ready!` (= Discord login worked). On failure it prints the journal.
3. Verify in Discord - the script's check does not cover the Gemini calls:
   - `--version` shows the `BUILD_ID` from `src/version.ts` at the deployed commit
   - one normal message and one with `--advanced` both get answers
   - a DM to the bot (no mention) gets an answer
   - if the change touched images: a mention with an image attached (one over 2048 px, to cover
     the scaled download) and a mention replying to an image both get answers about the image
   - if the change touched traces or logging: after that DM, this prints nothing (it lists DM
     traces that are not in the reduced form):
     `sudo grep -rlZ '^  "guild": null' /opt/gork/traces | sudo xargs -0 -r grep -L '"private": true'`
   - if the change touched deep research: `--research <question>` posts a proposal (costs
     nothing until confirmed), and the journal shows `Resuming N deep-research job(s)` if any
     were running during the restart
   - if the change touched account linking or the bank tools: `--linkStatus` answers (so the
     bot routes and `osrs_bot_token` work), `--link` in a server puts the setup in a DM and not
     in the channel, and after a bank question in a server this prints the trace's path (the
     tool result was replaced, not stored):
     `sudo grep -l 'not recorded: private account data' /opt/gork/traces/<message ID>.json`

**Rollback:** `git revert` the bad commit, push, deploy again. Never edit files in
`/opt/gork` by hand; the next deploy refuses to fast-forward over local changes.

**Changing secrets:** edit `/opt/gork/config.json` on the VM, then
`sudo systemctl restart gork` and check `journalctl -u gork -n 20`.

Logs: `sudo journalctl -u gork -n 50`.

## Bug reports: traces

Each message gork handles (a mention in a server, or any DM) is saved to
`/opt/gork/traces/<message ID>.json` (newest 500 kept, mode 600). For a server message: build ID,
guild/channel/author, parsed flags, model, the **full prompt** (which
includes the channel history as the bot saw it) and how many history messages it used, each
tool call as it ran (so calls before a failed Gemini request are kept) with long strings truncated,
whether the tool-call limit was reached,
the images in the conversation and which were sent to Gemini and why (`images`; never the image
itself), the token counts of all its Gemini requests together (`tokens`),
the response, which image cards were attached (`cards`; a stats card needs Gemini to have
called `show_stats_card`), any error with its stack, and the IDs of the bot's reply messages.

**A DM is private, so its trace holds no text.** It has `"guild": null` and `"private": true`,
and keeps only: build ID, time and duration, channel and message IDs, the author (tag and ID),
flags, model, whether a command answered, how many history messages were used, the *names* of
the tools called, how many images there were, were sent and failed to load, token counts, whether
the tool-call limit was reached, how many cards were attached, a
deep-research refusal, any error with its stack, the reply IDs, and the lengths (`chars`) of the
message, prompt and response. The message, prompt, response and tool arguments and results are
never written. So a DM bug report tells you what the bot did and where it failed, not what was
said: ask the reporter for the text if you need it. The journal follows the same rule:
`Tool call: <name> <arguments>` for a server message, `Tool call: <name>` for a DM, and a failed
OSRS call in a DM is logged by its error codes alone. Keep it that way when adding a field to the
trace (`DmTrace` in `src/trace.ts` lists what a DM may keep) or a log line: the bot must not put
a DM's text, or anything derived from it, on disk or in the journal. The known exceptions: a
RuneScape name the user asks it to save from a DM goes to `serverConfig.json` like any other,
and an error's own message, which is kept, can in rare cases quote a fragment. At startup the bot
reduces any DM trace that an older build saved in full, and deletes one it cannot read.

**A linked user's bank and gear are private too, in a server as well.** `get_my_bank` and
`get_my_gear` (`src/bankTool.ts`) read the author's own account from rs-mcp's bot routes. Their
trace entry keeps the tool name and arguments, and `"[not recorded: private account data]"` in
place of the result (an error result, such as "not linked", is kept). The bot's reply is in the
trace as always: the user asked in a channel, so it is as public as the channel. The upload
token `--link` hands out goes to the user by DM and nowhere else: not the channel, not the trace
(`response` is a fixed description), not the journal. Keep both rules when changing
`src/linkCommands.ts`, `src/bankTool.ts` or `traced()`. The Discord ID passed to rs-mcp is
always `message.author.id`; never make it a tool argument. What rs-mcp holds for a user
(`--linkStatus` shows it) is in its Firestore, not on this VM.

A bug report is usually a Discord message link,
`https://discord.com/channels/<guild>/<channel>/<message>` (`@me` in place of the guild for a
DM). The last ID is either the user's
message (the trace's file name) or one of the bot's replies (listed in `replies`). The directory
is readable only by `gork`, so search it with `sudo` rather than `cd`-ing in:

```bash
sudo grep -rl '"<message ID>"' /opt/gork/traces
```

Pruning deletes old traces, but the daily disk snapshots keep them for as long as the snapshots
are retained. Server traces hold other people's messages: read them on the VM, quote only what
the bug needs, and don't copy whole files off the VM or into commits.

**Deep research** spans several messages and a background run, so it has its own records. The
mention that got the proposal and the one that confirmed it each have a trace with a `research`
field (`proposal`, `jobId`, `dropped`, or `refused` with the reason). The run itself is an entry
in `/opt/gork/researchJobs.json`: the Gemini interaction ID, agent, brief and clarifications,
requester, the proposal/confirmation/reply message IDs, status, Gemini's final status, any error,
and where the report went (`dm` or `channel`). The report is `/opt/gork/research/<interaction ID>.md`.
From a message link:

```bash
sudo grep -rl '"<message ID>"' /opt/gork/researchJobs.json /opt/gork/traces
```

Gemini keeps the interaction for 55 days (paid tier), so `interactions.get(<interaction ID>)`
with the bot's key shows its side (status, errors, steps).

## Running commands on the VM from Windows

gcloud on Windows uses PuTTY (plink). It stops at a host-key prompt and swallows stdin, so:
pipe `n` into it, and pass multi-line scripts base64-encoded in `--command`.

```bash
B64=$(base64 -w0 script.sh)
echo n | gcloud compute ssh discord-bot-vm --zone us-central1-c \
  --project gen-lang-client-0117549220 --quiet --command "echo $B64 | base64 -d | bash"
```

- Redirect output to a log and check `$?`; don't pipe through `tail`, which hides the exit code.
- Never print `config.json` contents. Copy secrets server-side (`sudo install -m 600 ...`).
- In remote one-liners, `pkill -f` / `ps | grep` can match the command's own text. Use
  `pgrep -x <name>` instead.
- If SSH says "Server refused our key" for both gcloud and the Console's browser SSH,
  the Google guest agent has stopped installing keys. Restarting it fixed this once
  (2026-10): add a temporary `startup-script` metadata entry that runs
  `systemctl restart google-guest-agent`, reboot, then remove the metadata. The serial
  console (`gcloud compute instances get-serial-port-output`) is readable without SSH.

## Backups

The boot disk has a daily snapshot schedule. Take an extra snapshot
(`gcloud compute disks snapshot discord-bot-vm --zone us-central1-c ...`) before risky changes.
