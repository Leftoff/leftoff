---
name: brief
description: Give a short brief of where the user left off, from the repo's .handoff notes and recent git history, without changing any files. Use when the user asks where they left off, what is next, or wants a summary to hand to another person or AI tool.
---

Produce a compact handoff brief. This is read-only: do not edit any file.

1. Read `.handoff/NEXT.md`, `.handoff/BRIEF.md`, `.handoff/DECISIONS.md` and `.handoff/SESSIONS.md` if they exist. Skip `.handoff/archive/`. If the folder is missing, say that no notes exist yet and point to the `leftoff:setup` skill.
2. Look at recent git history and any uncommitted changes, so the brief also covers work that happened after the last note.
3. Answer in this shape, with each part short, and leave out a part that has nothing in it:
   - **Goal:** one sentence from BRIEF.md.
   - **Where we are:** the Now list, then anything newer in git that the notes do not mention.
   - **Decisions:** the last few, one line each.
   - **Ruled out:** the Rejected items and the Don't redo list, so they are not retried.
   - **Blocked:** what is waiting and on what.
   - **Files:** the files most recently touched.
4. If the notes are older than the latest commits, start with one line saying the notes are stale and by roughly how much.

Keep the whole brief under about 25 lines so it can be pasted into another tool as is.
