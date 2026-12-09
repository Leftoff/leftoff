---
name: save
description: Save progress, decisions and next steps into the repo's .handoff folder as markdown so the next session can continue without a recap. Use when a task ends, when a decision is made that would be costly to reverse, or when the user says to stop, hand off or wrap up.
argument-hint: "[what this session did]"
---

Write the handoff so the next session, teammate or AI tool can pick up from here. If there is no `.handoff/` folder, use the `leftoff:setup` skill first.

If the user added a note, treat it as what this session did: $ARGUMENTS

Before you edit a file, read it again, because another session may have changed it. Use the current UTC date and time for every timestamp, written `YYYY-MM-DD HH:mm`. Newest entries always go at the top.

1. `.handoff/NEXT.md`: replace the list under `## Now` with the concrete next steps. Change `## Blocked` and `## Don't redo` only if they changed. Do not keep history here, and keep the file under 40 lines. If a `.handoff/next/` folder exists, the Leftoff command line tool is in use and keeps one file per plan save there. Also add a file named `<YYYYMMDDTHHMMSSZ>-<8 random hex characters>.md` with the same three sections, in this shape, then make NEXT.md match it:

```markdown
---
id: <the 8 hex characters>
at: <ISO 8601 UTC time>
---

## Now

- first step

## Blocked

- (nothing)

## Don't redo

- (nothing)
```

2. `.handoff/SESSIONS.md`: add one entry at the top, under the intro text. The heading is `## YYYY-MM-DD HH:mm — short title`, followed by these bullets, in this order, and no code, logs or diffs:

```markdown
## 2026-01-31 14:05 — Short title

- Did: what changed and why it matters
- Next: first step; second step
- Files: path/one, path/two
```

3. `.handoff/DECISIONS.md`: add an entry only if this session made a decision that would be costly to reverse. Use the same heading shape, with the bullets `Decision`, `Why` and `Rejected` (what you ruled out, so nobody retries it).
4. `.handoff/BRIEF.md`: change it only if the stack, the layout, the conventions or the way to run the project changed. Keep it under 100 lines.
5. Keep `SESSIONS.md` to the newest 8 entries and `DECISIONS.md` to the newest 15. Move older entries, one line each, to `.handoff/archive/sessions.md` or `.handoff/archive/decisions.md` (create them if needed) as `- <heading> — <what it said>`. Never delete an entry without archiving it.

Never put secrets, tokens, passwords or customer data in these files, because anything committed is shared with every clone. When the files are updated, reply with the new Now list and nothing else.
