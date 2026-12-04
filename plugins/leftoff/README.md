# Leftoff plugin for Claude Code

Leftoff is shared project memory that lives in your repo. You commit the handoff with the code, so the whole team has the same notes, and the same files work in Claude Code, Cursor / Grok Build and other agent tools. This plugin adds three skills to Claude Code so you can set it up and keep it current without leaving the session.

Claude Code's built-in auto memory is private to your machine. Leftoff's notes are plain markdown in `.handoff/`, shared through git, and readable by any tool. The two work well together.

## Install

```text
/plugin marketplace add Leftoff/leftoff
/plugin install leftoff@leftoff-marketplace
```

## Skills

| Command | What it does |
| --- | --- |
| `/leftoff:init` | Runs `npx leftoff-ai init` to create `.handoff/` and wire up the Claude Code and Cursor / Grok Build hooks. Safe to re-run. |
| `/leftoff:handoff [note]` | Writes the next steps, a short session entry and any decisions into `.handoff/` so the next session starts where this one stopped. |
| `/leftoff:status` | Shows whether the notes are fresh, aging or stale. |

## Requirements and privacy

Node 18 or newer. The `init` skill downloads the `leftoff-ai` package from npm once. After that Leftoff needs no account, no API key and no network, and it sends nothing anywhere. The optional paid Pro sync is a separate feature of the CLI and is never started by this plugin.

## Links

- Website: https://leftoffai.com
- Source and issues: https://github.com/Leftoff/leftoff
- npm: https://www.npmjs.com/package/leftoff-ai
- License: MIT
