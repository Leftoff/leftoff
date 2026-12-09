# Leftoff plugin for Claude Code

Leftoff is shared project memory that lives in your repo. The notes are plain markdown in `.handoff/` (where we left off, next steps, decisions, session log), committed with the code, so the whole team and other agent tools read the same handoff. This plugin brings that into Claude Code: it loads the notes at the start of a session, reminds you to update them before you stop or compact, and adds a `/leftoff` command and a local MCP server for reading and writing them.

Claude Code's built-in auto memory is private to your machine. Leftoff's notes are plain files in the repo, shared through git, and readable by Cursor and other tools. The two work well together.

## Install

From Leftoff's own marketplace:

```text
/plugin marketplace add Leftoff/leftoff
/plugin install leftoff@leftoff-marketplace
```

## What the plugin adds

| Component | What it does |
| --- | --- |
| SessionStart hook | When the repo has a `.handoff/` folder, adds the current notes (plan, decisions, brief, recent sessions) to Claude's context. Does nothing in repos without `.handoff/`. |
| Stop and PreCompact hooks | If project files changed during the session and the notes were not updated, asks Claude to update `.handoff/` before stopping or compacting. At most once per session. Before compaction, it also passes the notes along so they survive the summary. |
| `/leftoff:leftoff` command | Writes the next steps, a short session entry and any decisions into `.handoff/`. |
| `/leftoff:init` skill | Runs `npx leftoff-ai@0.9.4 init` to create `.handoff/` and wire up the Claude Code and Cursor hooks. Safe to re-run. |
| `/leftoff:handoff` skill | Same job as the `/leftoff:leftoff` command. |
| `/leftoff:status` skill | Shows whether the notes are fresh, aging or stale. |
| MCP server `leftoff` | Local stdio server with six tools: `leftoff_read`, `leftoff_save`, `leftoff_decision`, `leftoff_status`, `leftoff_brief` and `leftoff_search`. |

The hooks and the MCP server run the bundled scripts in `runtime/`, which are copies of the scripts that `npx leftoff-ai@0.9.4 init` writes into `.handoff/hooks/`. They need Node 18 or newer.

## Using it with `leftoff init`

The plugin's hooks work on their own. If you also ran `npx leftoff-ai@0.9.4 init`, the repo has the same hooks in `.claude/settings.json`, so both copies can fire. Leftoff guards against repeats within a session: the notes are injected once, and the stop reminder is shown at most once. If you also ran `leftoff mcp install`, the repo's `.mcp.json` starts a second copy of the same MCP server; you can remove either one.

## Network and data

- The hooks and MCP server read and write files in the project's `.handoff/` folder and run `git` locally to see which files changed.
- The plugin's hooks do not read the session transcript or the conversation. On Stop and PreCompact, the plugin drops the transcript path Claude Code passes in before running the hook logic, so the session summary it records in `.handoff/SESSIONS.md` lists only changed files and commit subjects from `git`.
- No network calls are made unless you have logged in to the optional paid Leftoff Pro sync. For logged-in users, auto sync is on by default: the hooks pull encrypted notes at session start and push them at stop, to Leftoff's sync service. Turn it off with `node .handoff/leftoff.mjs sync auto off`. Without a Pro login, nothing leaves your machine.
- The `/leftoff:init` skill downloads the `leftoff-ai` package from npm once, because it runs `npx leftoff-ai@0.9.4 init`.

## Requirements

Node 18 or newer for the hooks and MCP server. No account and no API key.

## Links

- Website: https://leftoffai.com
- Source and issues: https://github.com/Leftoff/leftoff
- npm: https://www.npmjs.com/package/leftoff-ai
- License: MIT
