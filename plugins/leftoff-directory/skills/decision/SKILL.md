---
name: decision
description: Record a decision in the repo's .handoff/DECISIONS.md with its reason and what was rejected. Use when the user and Claude settle a choice that would be costly to reverse, such as a library, a data model or an architecture trade-off.
argument-hint: "[the decision]"
---

Record one decision so nobody has to rediscover it. If there is no `.handoff/` folder, use the `leftoff:setup` skill first.

The decision to record, if the user gave one: $ARGUMENTS

1. Read `.handoff/DECISIONS.md` again before you edit it.
2. Add one entry at the top, under the intro text. The heading is `## YYYY-MM-DD HH:mm — short title` with the current UTC time, then these bullets:
   - `Decision:` what was decided, in one sentence.
   - `Why:` the reason, in one or two sentences.
   - `Rejected:` the options that were ruled out and why.
3. Only record choices that would be costly to reverse. Ordinary code changes belong in the session entry that the `leftoff:save` skill writes.
4. Keep the newest 15 entries in the file. Move older ones, one line each, to `.handoff/archive/decisions.md`.

Never put secrets in the entry. Confirm in one line what you recorded.
