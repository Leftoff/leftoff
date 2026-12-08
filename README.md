# leftoff

**Shared project memory in the repo — where we left off, for the whole team.** Works with Claude Code, Cursor, Codex, and any agent tool that reads `AGENTS.md`.

[Website](https://leftoffai.com) · [GitHub](https://github.com/Leftoff/leftoff) · [npm](https://www.npmjs.com/package/leftoff-ai) · [FAQ](https://leftoffai.com/faq) · MIT licensed

[![Leftoff/leftoff MCP server](https://glama.ai/mcp/servers/Leftoff/leftoff/badges/score.svg)](https://glama.ai/mcp/servers/Leftoff/leftoff)

```bash
npx leftoff-ai init
```

Leftoff is shared project memory that lives in the repo. You commit the handoff with the code, so the whole team has the same notes. The same files work in Claude Code, Cursor, Codex, and other tools that read `AGENTS.md`. It is a clear record of where you left off.

Claude Code's auto memory is private to your machine and to Claude. Leftoff's handoff lives in the repo, is shared through git, and works across tools. They can be used together.

No account. No API key. No network. After `init`, it works offline on macOS, Linux, and Windows.

The npm package is `leftoff-ai`. The command is still `leftoff`. From a checkout of this repo, `node bin/leftoff.js` runs the same CLI.

## 30-second quickstart

```bash
npx leftoff-ai init
```

`npx leftoff-ai` with no arguments shows the one next step. In a new repo that is `init`. In a repo that is already set up, it prints status and a save example. Run it from a subfolder and it uses the git root. `npx leftoff-ai doctor` says what is wrong, including hooks, MCP config, and Codex trust, and `doctor --fix` updates the installed scripts. A mistyped command or flag gets a guess. `save --help` and the other commands show one or two examples. `init --digest` prints the `gh secret set` commands, and on a terminal it can store the Slack webhook and send a test message without printing the webhook. Color is only used on a terminal. `NO_COLOR` turns it off.

From a checkout, before or instead of the registry copy:

```bash
node bin/leftoff.js init
```

Commit the `.handoff` markdown. Open the repo in Claude Code or Cursor. The next session reads `NEXT.md` first.

When you are done, either tell the agent to hand off, run `/leftoff`, or save it yourself:

```bash
npx leftoff-ai save --did "Auth middleware" --next "Add refresh tokens"
npx leftoff-ai status
```

## Demo flow

This is the whole product, short enough to record.

```text
$ npx leftoff-ai init
created   .handoff/BRIEF.md
created   .handoff/DECISIONS.md
created   .handoff/SESSIONS.md
created   .handoff/NEXT.md
wired     CLAUDE.md, SessionStart, Stop, PreCompact, and /leftoff
wired     Cursor rule, hooks, and /leftoff

$ npx leftoff-ai save --did "Auth middleware" --next "Add refresh tokens"
saved     .handoff/SESSIONS.md
updated   .handoff/NEXT.md

$ npx leftoff-ai status
NEXT.md        12 lines     fresh · just now
BRIEF.md       18 lines     untouched
SESSIONS.md    1 entry      fresh · just now
Overall  fresh
```

Open the repo in Claude Code, Cursor, or another agent. It should know the next step is refresh tokens, from the notes in the repo.

## What init creates

```text
.handoff/
  BRIEF.md            what this repo is
  DECISIONS.md        choices already made
  SESSIONS.md         the last few sessions
  NEXT.md             start here next time
  config.json         caps and nudge switches
  leftoff.mjs         offline status, save, and tidy
  hooks/              node scripts the agents run
  archive/            older notes, not loaded into context
  state/              gitignored hook bookkeeping
.cursor/rules/leftoff.mdc
.cursor/hooks.json
.cursor/commands/leftoff.md
.cursor/rules/leftoff-snapshot.mdc   generated at session start, gitignored
.claude/settings.json
.claude/commands/leftoff.md
CLAUDE.md             a marked section, appended
AGENTS.md             a marked section for Codex and similar tools
.gitignore            two generated paths, appended
```

`init` is safe to re-run.

- Memory files are created only if they are missing. A brief you already edited is never replaced.
- `CLAUDE.md`, `AGENTS.md`, `.gitignore`, and the JSON settings files are merged. Your text and your other hooks stay.
- The blocks between `leftoff` markers are ours. Init rewrites those blocks so the instructions can improve. Everything outside them is kept.
- If a file we would have created is already yours and has no leftoff marker, init leaves it alone and says so.
- Invalid JSON is left untouched. JSON with comments is rewritten, and the original is copied once to `*.leftoff-backup`.

## How Claude Code picks it up

`CLAUDE.md` holds the standing instructions. The facts themselves are injected by hooks in `.claude/settings.json`, because they change every session:

- `SessionStart` (startup, resume, clear, compact, and fork) puts a capped copy of the memory into context, including after compaction. If the notes have drifted from the repo, it adds one line telling the agent to refresh them. It does not block.
- `Stop` blocks the turn once per session when the worktree changed and `.handoff` did not. Claude keeps going long enough to write the notes, then stops.
- `PreCompact` does the same once before context is summarized. If the notes are already current, the hook instead tells the summary to keep them.

`/leftoff` lives at `.claude/commands/leftoff.md`.

The hook scripts are `.mjs` files under `.handoff/hooks`, so they run with `node` even when the repo itself is CommonJS. They do not import the package and do not need a network.

Cursor can also load `.claude/settings.json` when third-party config import is on. The hooks claim a per-session lock, so a double fire does not inject the memory twice or nag twice.

## How Cursor picks it up

`.cursor/rules/leftoff.mdc` is `alwaysApply: true`, so every chat is told to read the four memory files before exploring the repo, and to update them when a task finishes or you say to hand off.

`.cursor/hooks.json` adds three hooks:

- `sessionStart` refreshes a gitignored snapshot rule, `.cursor/rules/leftoff-snapshot.mdc`. Some Cursor builds drop `additional_context` from `sessionStart`. The snapshot is the copy that still lands in the prompt. If it disagrees with `.handoff`, the files win.
- `stop` sends one follow-up per conversation, and only after git shows real edits that were not written back to `.handoff`. `loop_limit` is 1.
- `preCompact` tells you when memory is stale. Cursor cannot block compaction from this hook.

`/leftoff` is a project command in `.cursor/commands/leftoff.md`.

Cloud agents do not run `sessionStart`. They still get the always-on rule, which tells them to read the files.

## How Codex and other AGENTS.md tools pick it up

Codex, and other tools that read `AGENTS.md`, get a marked section in that file. `init` creates `AGENTS.md` when it is missing. If the file is already yours, init appends the section, or replaces the block between `<!-- leftoff:start -->` and `<!-- leftoff:end -->`. Text outside those markers stays put.

The section tells the agent to read `.handoff/NEXT.md` first, then the other memory files, before exploring the repo, and to update them when a task finishes or you say to hand off. That is the same instruction Claude Code and Cursor get.

`init` also writes `.codex/hooks.json`. Codex currently supports the same three events Leftoff uses: `SessionStart`, `PreCompact`, and `Stop`. The command resolves the hook from the git root, so it still runs if Codex was started in a subdirectory. Codex runs project hooks only after you trust the project, and it asks you to review new hooks with `/hooks` before they run. Leftoff does not edit `~/.codex/hooks.json` or `~/.codex/config.toml`.

`SessionStart` loads the notes and, when they look stale, adds one line telling the agent to refresh them. It does not block. `Stop` and `PreCompact` can ask for a note the same way Claude Code does. `PreCompact` on Codex does not accept a plain-text fact dump, so when the notes are already current the hook stays quiet. The next `SessionStart` after compaction loads the notes again.

`status` lists `.codex/hooks.json` with the Claude Code and Cursor wiring.

## MCP tools

`npx leftoff-ai mcp` speaks MCP on stdin and stdout. It uses the repo you launch it from, or the git root of that directory. There are six tools: `leftoff_read`, `leftoff_save`, `leftoff_decision`, `leftoff_status`, `leftoff_brief`, and `leftoff_search`. Descriptions are one line each. `leftoff_brief` prints the same short handoff as `leftoff brief`, and `leftoff_search` does what `leftoff search` does: it looks through the notes, the archive, and the commits that touched `.handoff`.

The server is a small JSON-RPC loop in this package. It does not depend on `@modelcontextprotocol/sdk`, so `npm install` stays the same size. It accepts both `Content-Length` frames and one JSON object per line, and it answers in the same framing.

If a Pro or Team key is logged in and auto-sync is on, `leftoff_read` pulls first and `leftoff_save` pushes after the write. The same 1.5 second timeout applies. A failure is ignored and the tool uses the files on disk. With no key, the tools stay local. `leftoff_status` then adds one line: Pro syncs these notes across machines.

`leftoff save` was already the flag form (`--did`, `--next`, `--decision`). It also accepts one JSON object on stdin when you pass no save flags:

```bash
printf '%s\n' '{"did":"Auth middleware","next":["Add refresh tokens"]}' | npx leftoff-ai save
```

Plain `init` does not add an MCP client config. It mentions `init --mcp` once. To add the configs:

```bash
npx leftoff-ai init --mcp
npx leftoff-ai mcp install
```

Claude Code, project `.mcp.json`:

```json
{
  "mcpServers": {
    "leftoff": {
      "command": "node",
      "args": [".handoff/leftoff.mjs", "mcp"]
    }
  }
}
```

Cursor, `.cursor/mcp.json`. Cursor's docs require `type` for a stdio server:

```json
{
  "mcpServers": {
    "leftoff": {
      "type": "stdio",
      "command": "node",
      "args": [".handoff/leftoff.mjs", "mcp"]
    }
  }
}
```

Codex reads a project `.codex/config.toml` only after you trust that project. Leftoff writes the project file and does not edit `~/.codex/config.toml`. The project block, which is also the snippet to paste into the home file if you want Leftoff in every project:

```toml
[mcp_servers.leftoff]
command = "node"
args = [".handoff/leftoff.mjs", "mcp"]
```

`status` prints `ok` or `off` for `.mcp.json`, `.cursor/mcp.json`, and `.codex/config.toml`. `off` is not an error. When the server is installed, the `AGENTS.md` section names the tools.

## Commands

```bash
npx leftoff-ai init
node .handoff/leftoff.mjs status [--json]
node .handoff/leftoff.mjs check [--json]
node .handoff/leftoff.mjs brief [--json]
node .handoff/leftoff.mjs search <query>
node .handoff/leftoff.mjs import
node .handoff/leftoff.mjs export
node .handoff/leftoff.mjs digest
node .handoff/leftoff.mjs save --did "what changed" --next "what is next"
node .handoff/leftoff.mjs handoff --did "what changed"   # same as save
node .handoff/leftoff.mjs tidy                            # rotate logs past the cap
```

`status`, `check`, `brief`, `save`, and `tidy` live in the repo after init, so they work when `npx` did not put a `leftoff` command on your PATH, and they work offline. `npx leftoff-ai status` is the same program when you would rather not use the local file. `leftoff` and `leftoff-ai` do the same thing if you installed the package.

`brief` is a compact handoff for the next tool, or for a fresh chat when you hit a usage limit. It includes the goal, recent decisions, what you ruled out, the next step, files touched recently, and a short `git status` plus `git diff --stat`. It stays under about 2,500 characters. `--json` prints the same fields.

`search` looks through `.handoff`, the archive, and commit subjects that touched `.handoff`. Every word has to appear. A quoted query is one phrase. `--json` prints the hits. There is no index.

`import` reads memory that is already on this machine: a Memory heading in `CLAUDE.md`, Claude Code auto memory under `~/.claude/projects/<path>/memory/` (or `autoMemoryDirectory` in `.claude/settings.json`), a Cline `memory-bank/` folder, Cursor rules in `.cursor/rules` and `.cursorrules`, and a claude-mem JSON export named `claude-mem-export.json` or passed with `--claude-mem`. It prints a dry run unless you pass `--write`. Running it again replaces the same marked block. Nothing is cut off: long notes and every claude-mem row are brought in, split into parts of at most 4,000 characters, and `import` prints a warning if a file cannot be read, rows had no text, or the result is very large.

`export` prints a short notes block for `AGENTS.md` and `CLAUDE.md`. It writes only with `--write`, and only inside `<!-- leftoff:notes -->` markers, so text outside that block stays put. A second write with the same notes changes nothing.

`digest` prints a Team brief for the last week, or the last day with `--daily`. Sections are What moved, Decisions recorded, Open or blocked, Suggested next, and a count of people and tools named. It reads only the repo. If that period has no notes, it prints one line. `init --digest` adds `.github/workflows/leftoff-digest.yml`. That workflow checks the Team subscription with `GET /api/team?op=status` and the `LEFTOFF_LICENSE` secret, which is the same check `team status` uses. The request is the license key only. The digest text goes to a Slack incoming webhook (`SLACK_WEBHOOK_URL`) or, if you set them, to your own Resend account (`RESEND_API_KEY`, `DIGEST_EMAIL_FROM`, `DIGEST_EMAIL_TO`). Leftoff's servers do not receive the notes. Slack and email go out only when that check confirms an active Team plan. Otherwise the job prints the digest in the log and skips posting, with a link to https://leftoffai.com/#pricing. If the check cannot be reached, or Leftoff returns a server error, the job still delivers and says so, so an outage does not stop a paying team.

`check` prints only the drift warnings. `status` prints them too, under Notes. A warning shows when NEXT.md is 5 or more commits behind, when a path named in the notes is missing, when a branch named in the notes is merged or gone, or when the notes are 7 or more days old and the repo has changed since. Change `staleAfterCommits` and `staleAfterDays` in `.handoff/config.json`. Nothing blocks.

On `Stop` and `PreCompact`, Leftoff writes a session entry with the files that changed, new commit subjects, and a test result when a known test command shows up in the session transcript. If there is no transcript, or no clear pass or fail, the test line is skipped. The same facts are not written twice. `"autoCapture": false` turns this off. It is on when the key is missing. The entry does not invent a reason. You still write the why.

`save` flags:

| Flag | Effect |
| --- | --- |
| `--did` | Session note. Omit it if you only want to update the plan or record a decision. |
| `--title` | Heading. Defaults to `--did`. |
| `--next`, `--blocked`, `--dont` | Repeatable. Adds that list. The NEXT view keeps lines from every session. |
| `--files` | Repeatable. Stored on the session entry. |
| `--decision`, `--why`, `--rejected` | One decision, prepended to `DECISIONS.md`. |
| `--cwd` | Project directory. Defaults to the current directory. |

Times written by `save` are UTC. Headings start with `YYYY-MM-DD HH:mm` so rotation can sort them.

## Auto-update memory with GitHub Actions

When a pull request merges, [Leftoff Memory Updater](https://github.com/Leftoff/leftoff-action) writes what changed, what's next, and any decisions into `.handoff`. The next session picks up where the team left off. No model API key is required.

Add this workflow in the project repo after `npx leftoff-ai init`:

```yaml
name: Leftoff

on:
  pull_request:
    types: [closed]

permissions:
  contents: write
  pull-requests: write

jobs:
  memory:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: Leftoff/leftoff-action@v1
```

See the [action README](https://github.com/Leftoff/leftoff-action) for inputs, modes, and a demo diff.

## Keeping it small

| File | Cap |
| --- | --- |
| `NEXT.md` | 40 lines. Current plan only. |
| `BRIEF.md` | 100 lines. No code samples. |
| `DECISIONS.md` | 15 full entries, newest first. |
| `SESSIONS.md` | 8 full entries, newest first. |

`save`, `tidy`, and the session-start hook move older entries into `.handoff/archive` as one line each. The archive is not injected. The hook bundle sent to Claude is capped at 8,000 characters, under Claude Code's 10,000-character context limit. `status` says when a file is over its cap, and whether memory is untouched, fresh (under 2 days), aging, or stale (14 days or more).

Turn the automatic nudge off in `.handoff/config.json` if you only want the explicit `/leftoff` command. Init will not overwrite that file once it exists.

```json
{
  "sessionLimit": 8,
  "decisionLimit": 15,
  "contextBudget": 8000,
  "stopNudge": true,
  "compactNudge": true,
  "autoSync": true
}
```

## What this does not do

- Neither tool can make the model write files after the session has already ended. The automatic update runs at the end of a turn where files changed, and again before compaction. If you want a guaranteed note, run `/leftoff` or `node .handoff/leftoff.mjs save`.
- Cursor's `sessionStart` hook does not run for cloud agents, and on some desktop surfaces its `additional_context` is dropped. The always-on rule and the snapshot cover those cases.
- Two sessions that save a plan each get their own file in `.handoff/next/`. The NEXT view is the union of those files, newest first, with duplicate lines dropped. A git merge can take both new files. If `NEXT.md` itself conflicts, the next `brief`, `status`, or session start rebuilds it from those files. Pro sync still keeps the newer copy of a whole file when two machines edit the same bytes, and saves the other under `.handoff/conflicts/`. Session and decision entries that do not overlap are combined.
- Memory is plain markdown in the repo. Do not put secrets in it. Anything you commit, the next clone gets.

## Leftoff Pro and Team

The free CLI stays free: `init`, `status`, `save`, `tidy`, and the hooks make no network calls and have no telemetry. Pro and Team add sync between machines.

- **Pro:** $6 per month or $60 per year for encrypted sync between your machines.
- **Founding Member:** $49 once, for lifetime encrypted sync. Limited to the first 100. Full refund within 14 days.
- **Team:** $10 per seat per month, or $96 per seat per year. Shared project memory for everyone on the team.

End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. If you lose your key on every machine, your synced copy can't be recovered, but your notes still live in your repo's .handoff folder and git history, and we'll reissue your license for free. See the [privacy policy](https://leftoffai.com/privacy). Details and checkout: https://leftoffai.com

The CLI can print one short hint about this, at most once a day, only to a person at a terminal. It never appears from hooks, from the installed `.handoff/leftoff.mjs`, in `--json` output, in CI, or inside Claude Code, Cursor, Codex and other agent terminals. It shows at one of these moments:

- you run `sync` without a Pro key, which shows what Pro costs and how to log in;
- `status` or `init` notice that you probably use the project from more than one machine (several recent commits to `.handoff` by your git email that were not made in this clone), which suggests Pro;
- `status` or `init` see three or more people (bots left out) who committed in the last 30 days, which suggests Team.

The checks read your local git history only. Nothing is sent anywhere, and Leftoff has no telemetry. Turn the hints off with `npx leftoff-ai hints off` (for you, in every project; `hints on` brings them back) or set `LEFTOFF_NO_TIPS=1`. They never show when you are logged in to the plan they would suggest.

## Pro sync

Pro copies the four memory files between machines without putting them on a server in the clear. The free commands (`status`, `save`, `tidy`, and the hooks while you are logged out) never open a network connection.

```bash
npx leftoff-ai login <license-key>
npx leftoff-ai sync push
npx leftoff-ai sync pull
```

`node .handoff/leftoff.mjs login` does the same thing after `init` from this version. On a checkout created by 0.1.1, run `npx leftoff-ai init` once so that local script learns `login`. `sync` with no extra word pulls, then pushes. The first sync writes `.handoff/project.json`. Commit that file so the other machine joins the same project. The license stays in `.handoff/state/`, which is gitignored.

Each file is encrypted on your machine with AES-256-GCM. The key is 32 random bytes created on the first `login` and stored in `.handoff/state/sync-key.json` (mode 0600). It is never sent to the server and is not derived from the license. The first login prints a recovery code. Save it in a password manager. The sync API stores ciphertext, a timestamp, the license id, and a fingerprint that is a hash of the key, not the key. When only one machine has changed a file since the last sync, that copy wins. When both have changed it, session and decision entries with different headings are combined. Everything else keeps the newer copy in the file and writes the other one under `.handoff/conflicts/`.

```bash
npx leftoff-ai sync key show
npx leftoff-ai login <license-key> --recovery <code>
npx leftoff-ai sync key reset
```

`sync key show` prints the recovery code on a machine that has it. `login --recovery` adds another machine. If that machine logs in without the code and the server already has notes, it does not overwrite them. `sync key reset` makes a new key, deletes the synced copy, and uploads this machine's notes. It asks first unless you pass `--yes`. Local notes and git history stay the source of truth. A key mismatch inside a hook warns once per session and does not block it.

After `login`, a session pulls at the start and pushes after `.handoff` changes. The pull has a short timeout. If the network is down, the session uses the notes already on disk and does not print an error. `logout` removes the key from this machine and leaves the notes in place. The hooks do not call the network when you are logged out.

```bash
npx leftoff-ai sync auto off
npx leftoff-ai sync auto on
```

Sync will not delete or blank your notes. Before `sync pull` or `sync push` replaces a note, it checks the swap. If the other side is empty, or much smaller (less than a third of the size and at least 400 characters shorter), it stops and says so in plain words. Nothing is changed or sent, and auto-sync does the same, with one warning per session. To go ahead anyway, say which side should win:

```bash
npx leftoff-ai sync pull --force   # the server copy replaces this machine's notes
npx leftoff-ai sync push --force   # this machine's notes replace the server copy
```

`--force` is never implied, and a bare `sync --force` is refused. Whatever gets replaced is saved first under `.handoff/state/backups/` (git-ignored), named like `NEXT-20261208T163000123Z.md`, and `-server` marks a copy taken from the server before a push. The newest 20 per file are kept. To restore one, copy it back over the file in `.handoff/`. `sync key reset` also refuses when this machine has no notes to upload, unless you pass `--force`.

`sync auto off` sets `"autoSyncOff": true` in `.handoff/config.json`. An older config that only says `"autoSync": false` does not turn this off, because that used to be the default written by `init`. On a second computer, `init` (if you are already logged in) or `login` downloads the notes for this project as soon as `.handoff/project.json` matches.

A license key is a payload and an HMAC signature. Older keys have a third part. That part is ignored for encryption. The server checks the signature and never receives the sync key. Production keys are issued by a signed Stripe webhook after checkout and shown on the thanks page. For a local key, set `LEFTOFF_LICENSE_SECRET` and run `node scripts/dev-license.mjs`. Point the CLI at a dev API with `LEFTOFF_SYNC_URL` or `"syncUrl"` in `.handoff/config.json`. The default API is `https://leftoffai.com/api/sync`.

### Team

```bash
npx leftoff-ai team invite --email dev@example.com   # prints: npx leftoff-ai team join lo1.…
npx leftoff-ai team join <code>                        # teammate, inside their clone
npx leftoff-ai team members
npx leftoff-ai team remove dev@example.com --rotate
```

An invite code carries a one-time secret. The admin's machine uses it to encrypt the project key and uploads only that encrypted blob and a hash of a join proof. The teammate's machine decrypts the key locally, so the server never sees the key. Invites are single use, expire after 7 days by default (`--expires 1h` to `30d`), count against the Stripe seat quantity while pending, and can be revoked with `team revoke <invite-id>`. `--email` binds an invite to an address. That is a check on the join, not identity proof: the code is the secret.

`team remove` stops that member's sync at once. They keep the notes already on their machines. `team rotate-key` (or `remove --rotate`) makes a new project key, seals it to each remaining member's X25519 public key, and re-uploads the notes under it. Members pick it up on their next sync. `team transfer <member>` makes someone else the admin. `doctor` checks team membership when a team key is saved. A recovery code still adds your own other machines.

Invites need Leftoff 0.9.3 or later on both machines. An older CLI is told to update with `npx leftoff-ai@latest`.

Deploying the API means deploying this repository to the Netlify site, not the npm package. The static zip of the landing page does not include the functions. Set `LEFTOFF_LICENSE_SECRET` and `STRIPE_WEBHOOK_SECRET` in the Netlify UI. Leave `LEFTOFF_DEV_KEYS` unset on that site. The webhook secret is the `whsec_...` value for `https://leftoffai.com/api/stripe/webhook`.

## Develop

Node 18 or newer.

```bash
npm install
npm test
npm run site
```

The site is a static page in `site/`. `npm run site` serves it at <http://127.0.0.1:47321>. `npm run site:build` writes `dist-site/` for any static host.

## License

MIT. The type on the landing page (Fraunces, Inter, JetBrains Mono) is SIL Open Font License. Copies of those licenses are in `site/fonts/`.
