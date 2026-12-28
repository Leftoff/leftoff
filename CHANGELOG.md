# Changelog

## 0.9.9

- Added `trim-memory` (`npx leftoff-ai trim-memory` and `node .handoff/leftoff.mjs trim-memory`) to move Claude Code `MEMORY.md` overflow (past the 200-line or 25 KB cap) into `.handoff/archive/claude-memory.md` while keeping a concise summary inside `MEMORY.md`. Nothing is lost: archived entries stay searchable via `leftoff search` and the MCP tool `leftoff_search`, a backup is saved before writing, and `--undo` restores the previous `MEMORY.md` and archive. Also supports `--dry-run`, `--check`, `--file <path>`, and `--json`, and `doctor` reports when `MEMORY.md` is over the limit.
- Fixed: `sync-rules` output now keeps whitespace between the status column and filename when mixing `unchanged` and `updated` lines (previously printed `unchangedCLAUDE.md`).

## 0.9.8

- Fixed: when `DECISIONS.md` went past its cap, the archived line in `.handoff/archive/decisions.md` kept only the heading and the `- Decision:` text, so the `- Why:` and `- Rejected:` notes were dropped from the archive. The archived line now keeps them: `- <date> — <title> — <decision> | Why: <why> | Rejected: <rejected>` (one line per decision, up to 600 characters). `search` and `leftoff_search` find an archived decision by words that only appeared in its Why or Rejected note. Decisions archived by older versions are not rewritten; their Why and Rejected text is still in git history (`git log -p .handoff/DECISIONS.md`).
- `search` and `leftoff_search` show up to 600 characters of a matching line (was 200), and a longer line is shown around the match, so the part that matched stays visible.

## 0.9.7

- Added `sync-rules` (`npx leftoff-ai sync-rules` and `node .handoff/leftoff.mjs sync-rules`) to keep shared project rules in one plain Markdown file (`.handoff/RULES.md`) and sync a managed block (`<!-- leftoff:rules:start -->` ... `<!-- leftoff:rules:end -->`) into `CLAUDE.md`, `AGENTS.md`, and `.cursor/rules/leftoff-rules.mdc` without overwriting custom content outside the markers.
- `sync-rules` creates `.handoff/RULES.md` automatically if missing (seeding from existing custom rules in `CLAUDE.md` or `AGENTS.md` when present) and supports `--check` (exits non-zero with drift details and fix command for CI or pre-commit) and `--json`.
- `init` now creates a starter `.handoff/RULES.md` when missing, and `doctor` detects rules drift (`doctor --fix` re-syncs automatically).

## 0.9.6

- Fixed: `SessionStart` returned nothing for `compact`, `resume`, `clear` or `fork` when it came right after another SessionStart in the same session. The hook skips a repeat of the same event inside 5 seconds (Claude Code can fire a hook twice), but it matched on the session id alone, so a different source in that window was skipped as a duplicate. It now matches on session id and source: every source gets the same memory, and only an exact repeat is skipped. A compaction later in a session was never affected; this hit an event that arrived within 5 seconds of the one before it (Claude Code, Cursor and Codex hooks).
- New: after a successful `init`, a person at a terminal sees one line about the Leftoff newsletter (https://leftoffai.com/newsletter), once. It never prints in a pipe, CI, an agent terminal, `--json`, a hook, or with `hints off` or `LEFTOFF_NO_TIPS=1`.
- Docs: the README says every SessionStart source loads the same notes; the site's llms-full.txt now lists all six MCP tools (it was missing `leftoff_search`).
- Tests: every Claude Code SessionStart source (startup, resume, clear, compact, fork) is covered, in one session and in fresh ones, and through the installed hook script.

## 0.9.5

- Windsurf support (Windsurf is now Devin Desktop). Plain `init` finds it (a `.windsurf`, `.windsurfrules`, or `.devin` folder in the repo, Windsurf or Devin settings in your home folder, or `windsurf`/`devin` on PATH) and writes `.devin/hooks.v1.json`: `SessionStart` adds the notes to the session and `Stop` asks once for a handoff. `AGENTS.md` is already an always-on rule there. `init --windsurf` always does this and also adds the MCP server to `.devin/mcp_config.json`. Checked with Devin CLI 3000.16.16 offline (rules and MCP config, from the root and a subfolder) and against Devin's hook docs; a signed-in session and the Windsurf app were not run.
- `init --codex` sets up Codex in one step: the hooks, the MCP server in `.codex/config.toml`, and the two things only you can do (trust the folder, then trust the hooks with `/hooks`), printed after init. Checked end to end with Codex CLI 0.175.0 against a local stand-in for the model API: a new session gets the `AGENTS.md` section, the notes, and all six MCP tools, from the root or a subfolder; `leftoff_read` works; `Stop` asks once; the notes come back after compaction.
- Fixed: the Codex MCP entry used a relative path, so Codex started in a subfolder had no Leftoff tools. It now uses a one-line Node launcher that finds the repo's `.handoff` (no shell, works on Windows). The Windsurf entry uses it too. Re-running `init` updates the old block.
- Fixed: Codex `PreCompact` returned a block decision, which Codex counts as a failed hook. It now returns a warning and lets compaction run.
- Fixed: after a compaction, `SessionStart` reset the session's starting point, so `Stop` forgot files changed before the compaction. It now keeps it (Claude Code and Codex).
- `init` copies a settings file you already had to `<file>.leftoff-backup` once, before it first changes it, and lists the copy. `*.leftoff-backup` is gitignored. Init still never writes to your home folder.
- Clearer errors. A file init cannot merge is left alone with what is wrong and how to fix it, for example invalid JSON, or a `.codex/config.toml` that already has its own `[mcp_servers.leftoff]` table (Codex refuses duplicate tables).
- A test now checks that the MCP server reports the package version on connect, from the package, from the installed copy, and after `init` replaces an old installed copy. An old copy (for example from 0.8.0) keeps its old number until you re-run `init` or `doctor --fix`.

## 0.9.4

- Sync no longer deletes or blanks notes. `sync pull` and `sync push` stop, change nothing, and explain in plain words when the other side is empty or much smaller (under a third of the size and at least 400 characters shorter). Auto-sync does the same and warns once per session. `sync pull --force` and `sync push --force` say which side wins. Whatever is replaced is first saved under `.handoff/state/backups/` (git-ignored, newest 20 per file kept), including a copy of the server note before a push. A bare `sync --force` is refused, and `sync key reset` refuses when this machine has no notes unless `--force`.
- Upgrade hints are smarter and quieter. They show only to a person at a terminal (never in Claude Code, Cursor, Codex and other agents, CI, hooks, `--json`, or the installed script), at most once a day, at three moments: `sync` without a key (Pro, $6/month, $60/year or $49 Founding), a repo that looks used from a second machine (Pro), and a repo with three or more recent committers (Team, $10 per seat per month). They use local git history only. `npx leftoff-ai hints off` turns them off for good in every project, `hints on` brings them back, and `LEFTOFF_NO_TIPS=1` still works. The weekly generic hint is gone.
- The MCP docs and the AGENTS.md section that `init --mcp` writes now list all six tools, including `leftoff_search`.
- `import` no longer drops claude-mem rows past 30 or notes past 4,000 characters. Everything comes in, split into parts of at most 4,000 characters, and `import` warns when a file is not valid JSON, rows had no text, or the import is very large.


## 0.9.3

- Team invites in one command. `team invite` prints `npx leftoff-ai team join <code>` for a teammate. Run in their clone, that one command joins the team, gets the project key and syncs, with no recovery code to pass around. The project key travels inside the invite, encrypted with a secret only the code holds, so the server never sees it. Invites work once, expire after 7 days by default (`--expires 1h` to `30d`), count against your seats while pending, and can be revoked with `team revoke <invite-id>`. `--email` ties an invite to an address.
- `team members` lists the team and pending invites. `team remove <member>` stops that member's sync at once (they keep the notes already on their machines). `team rotate-key`, or `remove --rotate`, re-encrypts the synced notes under a new key that every remaining member picks up on their next sync. `team transfer <member>` makes someone else the admin. `doctor` checks team membership.
- Invites need 0.9.3 on both machines and the matching server. An older CLI that runs `team join` or `team invite` is told to update with `npx leftoff-ai@latest`.
- Server (leftoffai.com): signed `/api/team` calls (invite, members, remove, rotate) get 60 requests a minute per license, with a 120-a-minute per-IP guard. Anonymous calls keep 10 a minute per IP.

## 0.9.2

- When the sync server says too many requests (HTTP 429), a typed `sync`, `sync push`, `sync pull`, or `login` waits as long as the server asks and retries quietly, up to three times. Only if that runs out does it print one plain note, and it never shows a stack trace. Hooks and the MCP server skip that sync silently and pick up after the wait. Notes on disk are never touched.
- The MCP server reports the installed package version when a client connects, instead of 0.8.0.
- `team join` says what it does today: it saves your member key and prints it, and you still need the project recovery code from your team admin (`sync key show`) to run `login <member-key> --recovery <code>`.
- Server (leftoffai.com): `/api/sync` is rate-limited per license and per IP, with limits far above heavy normal use. Sync keeps a hidden history before deletes and overwrites, ignores a reset, and caps timestamps set in the future. Pro monthly and yearly subscriptions are supported by the license webhook; that tier is not on sale yet.

## 0.9.1

- The package declares its MCP registry name (`io.github.Leftoff/leftoff`) so the MCP server can be listed in the official MCP registry. No behavior change.

## 0.9.0

- `npx leftoff-ai` with no arguments shows the one next step: set up, or status plus a save example. A command run from a subfolder uses the git root.
- `doctor` checks Node, git, hooks, Codex trust, MCP config for each tool, the digest workflow, and the license, and prints the exact fix. `doctor --fix` updates the installed scripts.
- A mistyped command or flag suggests the closest real one. `command --help` shows one or two examples. Errors say how to fix them, and hide the stack unless `LEFTOFF_DEBUG=1`.
- `init --digest` prints the exact `gh secret set` commands. On a terminal it can store the Slack webhook with gh and send a test message. The webhook is never printed.

## 0.8.1

- The scheduled digest posts to Slack or email only when the license check confirms an active Team plan. Otherwise it prints the digest in the job log and skips delivery. If Leftoff cannot be reached, or returns a server error, it still delivers.
- A second `import --write` that finds nothing new says nothing changed.

## 0.8.0

- `leftoff save` from the installed script keeps a `dont` list sent as JSON on stdin.
- Plan saves are one file each under `.handoff/next/`. The NEXT view is the union, so two sessions do not erase each other, and a conflicted `NEXT.md` is rebuilt from those files.
- `leftoff search` and `leftoff_search` look through the notes, the archive, and commits that touched `.handoff`.
- `leftoff import` reads Claude Code memory, a Cline memory bank, Cursor rules, and a claude-mem JSON export. `leftoff export` writes a marked notes block into `AGENTS.md` and `CLAUDE.md`. Both preview first.
- `leftoff digest` prints a weekly or daily Team brief from the repo. `init --digest` adds a GitHub workflow that posts it to the customer's Slack or Resend account after a license check that sends only the license key.

## 0.7.0

- `leftoff brief` and the MCP tool `leftoff_brief` print a short handoff for the next tool: goal, recent decisions, ruled out, next step, recent files, and a short git status. It stays under about 2,500 characters. `--json` is supported.
- `leftoff status`, `leftoff check`, and `leftoff_status` warn when notes have drifted from the repo: commits since NEXT.md changed, missing paths named in the notes, a branch named in the notes that is merged or gone, and notes older than a few days with newer repo activity. SessionStart adds one line when that happens. It does not block.
- Stop and PreCompact record files, commit subjects, and a test result when one is easy to see. `"autoCapture": false` turns that off. The agent still writes the why.
- `init` writes Codex hooks for SessionStart, PreCompact, and Stop in `.codex/hooks.json`. Codex supports all three. They run after you trust the project and review the hooks. `status` lists that file.
- `save` now reads JSON piped on stdin.

## 0.6.0

- Pro and Team sync is end to end encrypted. The sync key is 32 random bytes created on the first login and stored in `.handoff/state/sync-key.json`. It is never sent to the server and is not derived from the license or from `LEFTOFF_LICENSE_SECRET`.
- The first login prints a recovery code. `sync key show` prints it again. `login <license> --recovery <code>` adds another machine. A login without the code does not overwrite notes the server already has.
- `sync key reset` makes a new key, deletes the synced copy, and uploads this machine's notes. It asks first unless you pass `--yes`.
- License keys are now `payload.signature`. Older three-part keys still log in. Their third part is not the sync key unless a local config already used it, and that keeps working until `sync key reset`.
- A key mismatch in a hook or the MCP tools warns once per session and does not block the session.
- The sync API refuses a write that carries no key fingerprint once a project has one, so an older client cannot put ciphertext under another key into a project.

## 0.5.0

- `npx leftoff-ai mcp` serves the handoff over stdio. Tools: `leftoff_read`, `leftoff_save`, `leftoff_decision`, `leftoff_status`. No extra dependency.
- Logged-in Pro and Team users with auto-sync on pull before `leftoff_read` and push after `leftoff_save` and `leftoff_decision`. Offline sync stays quiet.
- `leftoff save` reads the same handoff from flags or from one JSON object on stdin.
- `leftoff init --mcp` and `leftoff mcp install` add the server for Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), and Codex (`.codex/config.toml`). Plain `init` mentions that option once. `status` shows whether those files are wired.

## 0.4.0

- Logged-in Pro and Team sessions pull notes at the start, before the notes are injected, and push after `.handoff` changes. A slow or offline sync is skipped and the session continues.
- If both machines edited different session or decision entries, those entries are combined. If they edited the same entry, or the same part of NEXT.md, the newer copy stays and the other is saved in `.handoff/conflicts/`.
- `sync auto off` turns automatic sync off. `sync auto on` turns it back on. `login` and `init` download notes already stored for this project.
- A fresh `init` on a machine that is not logged in prints one tip about committing `.handoff`, using a synced folder, or Pro. It is not repeated.
- `init` writes an `AGENTS.md` section for Codex and other tools that read that file. It is instructions only: no Codex hooks, and no save on compaction.

## 0.3.1

- `init` and `status` print one quiet hint about Pro and Team, at most once every 7 days. It shows only in a terminal, never in `--json`, hooks, or the installed `.handoff/leftoff.mjs`. Set `LEFTOFF_NO_TIPS=1` to turn it off. It stays off when you are logged in.
- `team portal` prints a Stripe billing portal link for a team key.
- README: a short Leftoff Pro and Team section.

## 0.3.0

- Team CLI: `team status`, `team claim`, `team invite`, and `team join <invite-code>`.
- Package metadata now points at the public GitHub repo and Leftoff support contacts.

## 0.2.0

- Pro sync: `npx leftoff-ai login <key>`, then `sync push` and `sync pull`. Notes are encrypted on the machine before they leave it. The default API is `https://leftoffai.com/api/sync`.
- A license key is a signed HMAC token. Production keys are minted by the Stripe checkout webhook and shown on the thanks page.
- Set `"autoSync": true` in `.handoff/config.json` to pull at session start and push at session end. Logged-out commands still make no network calls.

## 0.1.1

- After `init`, status, save, and tidy run with `node .handoff/leftoff.mjs`, so an `npx` install does not need `leftoff` on `PATH`.
- Re-running `init` refreshes those instructions in an existing repo.

## 0.1.0

- `init`, `status`, `save`, and `tidy` for a short project memory in `.handoff/`.
- Claude Code `CLAUDE.md`, SessionStart, Stop, PreCompact, and `/leftoff`. Cursor rules, hooks, and `/leftoff`.
