---
name: status
description: Show how fresh the Leftoff project memory is for this repo. Use when the user asks whether the handoff notes are current or stale.
---

Run `node .handoff/leftoff.mjs status` in the project root. If `.handoff/leftoff.mjs` does not exist, tell the user to run `/leftoff:init` first and stop.

Report the result in a few lines: each file's size and freshness (untouched, fresh, aging or stale) and the overall verdict. If anything is stale or over its cap, suggest `/leftoff:handoff`. Do not edit any files.
