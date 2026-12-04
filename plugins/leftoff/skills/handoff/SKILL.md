---
name: handoff
description: Save a short Leftoff handoff so the next session, teammate or agent tool can continue without a recap. Use when the user says to hand off, wrap up or stop, or finishes a task in a repo that has a .handoff folder.
argument-hint: "[what this session did]"
---

Update this repo's Leftoff memory so the next session can continue without a recap. Re-read each memory file before you edit it. If `.handoff/` does not exist, tell the user to run `/leftoff:init` first and stop.

Write:

1. `.handoff/NEXT.md`: replace the Now section with the concrete next steps. Update Blocked and Don't redo only if they changed. Keep the file under 40 lines.
2. `.handoff/SESSIONS.md`: add one entry at the top. The heading starts with `YYYY-MM-DD HH:mm`, then bullets Did, Next and Files. Under 8 lines. No code or logs.
3. `.handoff/DECISIONS.md`: add an entry only if this session made a decision that would be costly to reverse. Include why and what was rejected.
4. `.handoff/BRIEF.md`: change only if the stack, layout, conventions or how to run the project changed.

If SESSIONS.md or DECISIONS.md is past the cap named at the top of the file, run `node .handoff/leftoff.mjs tidy`.

If the user added a note after the command, treat it as what this session did: $ARGUMENTS

Never put secrets in these files. Anything committed is shared with the next clone.

When the files are updated, reply with the Now list and nothing else.
