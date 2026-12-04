---
name: init
description: Set up Leftoff shared project memory in the current repo. Use when the user asks to install or set up Leftoff, or wants project memory that the whole team and other agent tools share.
disable-model-invocation: true
---

Set up Leftoff in the current repository.

1. Confirm the working directory is the root of the project the user means. If it is not a git repository, say so and ask before continuing.
2. Run `npx leftoff-ai init`. It needs Node 18 or newer. It needs no account, no API key and no network after the package is fetched.
3. Show the user the lines init printed, then explain in two sentences:
   - The notes live in `.handoff/` as plain markdown. Commit them so teammates and other tools (Cursor / Grok Build, other agents) read the same handoff.
   - Init is safe to re-run. It never replaces a file the user already edited.
4. Do not edit `.handoff/` yourself during setup. Do not commit anything unless the user asks.
