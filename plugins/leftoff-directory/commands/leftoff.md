---
description: Save a short Leftoff handoff so the next session can continue without a recap
argument-hint: "[what this session did]"
---

Save this session's progress into the repo's `.handoff/` folder, in Leftoff's markdown format. If the folder does not exist, tell the user to run the `leftoff:setup` skill first and stop.

If the user added a note, treat it as what this session did: $ARGUMENTS

Re-read each file before you edit it, use the current UTC time written `YYYY-MM-DD HH:mm` for timestamps, and put newest entries at the top.

1. `.handoff/NEXT.md`: replace the `## Now` list with the concrete next steps. Change `## Blocked` and `## Don't redo` only if they changed. If a `.handoff/next/` folder exists, follow the `leftoff:save` skill, which also adds a plan file there.
2. `.handoff/SESSIONS.md`: add one entry at the top with the bullets `Did`, `Next` and `Files`. No code or logs.
3. `.handoff/DECISIONS.md`: add an entry with `Decision`, `Why` and `Rejected` only if this session made a decision that would be costly to reverse.
4. `.handoff/BRIEF.md`: change it only if the stack, layout, conventions or run steps changed.

Never put secrets in these files. When the files are updated, reply with the Now list and nothing else.
