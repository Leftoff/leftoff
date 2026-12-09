import { LOCAL_CMD } from '../hook/engine.js'

export const RULE_MDC = `---
description: Load and update the repo's leftoff project memory
alwaysApply: true
---

<!-- leftoff:start -->

This repo keeps a living project memory in \`.handoff/\` so a new chat does not start from zero.

At the start of every session, before exploring the code, read:

- \`.handoff/NEXT.md\`
- \`.handoff/BRIEF.md\`
- \`.handoff/DECISIONS.md\`
- \`.handoff/SESSIONS.md\`

Do not read \`.handoff/archive/\`. If a generated snapshot disagrees with those files, trust the files.

Update the memory when you finish a task, make a decision that would be costly to reverse, or the user says to stop, hand off, or wrap up:

- \`.handoff/NEXT.md\` — replace \`## Now\` with the current next steps. Do not keep history there.
- \`.handoff/SESSIONS.md\` — insert one entry at the top. The heading starts with \`YYYY-MM-DD HH:mm\`, then bullets \`Did\`, \`Next\`, and \`Files\`. A few lines. No code, logs, or diffs.
- \`.handoff/DECISIONS.md\` — same heading shape, bullets \`Decision\`, \`Why\`, and \`Rejected\`. Only for a real decision.
- \`.handoff/BRIEF.md\` — only when stack, layout, conventions, or how to run the project change.

Keep BRIEF under 100 lines and NEXT under 40. Newest entries stay at the top. \`${LOCAL_CMD} tidy\` summarizes older entries into \`.handoff/archive/\`.

<!-- leftoff:end -->
`

export const CLAUDE_SECTION = `## Project memory (leftoff)

Living memory for this repo is in \`.handoff/\` (\`NEXT.md\`, \`BRIEF.md\`, \`DECISIONS.md\`, \`SESSIONS.md\`). A SessionStart hook injects a short copy, and injects it again after compaction. Before editing a memory file, re-read it. Do not read \`.handoff/archive/\`.

When you finish a task, make a costly-to-reverse decision, or the user asks to stop or hand off, update the files:

- \`NEXT.md\`: replace the \`## Now\` list. Do not append history.
- \`SESSIONS.md\`: one new entry at the top. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets \`Did\`, \`Next\`, \`Files\`. No code or logs.
- \`DECISIONS.md\`: same heading shape, bullets \`Decision\`, \`Why\`, \`Rejected\`. Only for a real decision.
- \`BRIEF.md\`: only if stack, layout, conventions, or run steps changed.

Keep entries short. \`/leftoff\` writes a handoff on demand. \`${LOCAL_CMD} tidy\` folds old entries into \`.handoff/archive/\`. \`${LOCAL_CMD} status\` shows how fresh the notes are.`

export const AGENTS_SECTION = `## Project memory (leftoff)

This repo keeps a living project memory in \`.handoff/\`. Before exploring the code, read these files, in this order:

- \`.handoff/NEXT.md\`
- \`.handoff/BRIEF.md\`
- \`.handoff/DECISIONS.md\`
- \`.handoff/SESSIONS.md\`

Do not read \`.handoff/archive/\`. If another note disagrees with those files, trust the files.

When you finish a task, make a decision that would be costly to reverse, or the user says to stop, hand off, or wrap up, update the files:

- \`.handoff/NEXT.md\`: replace the \`## Now\` list. Do not keep history there.
- \`.handoff/SESSIONS.md\`: one new entry at the top. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets \`Did\`, \`Next\`, \`Files\`. A few lines. No code or logs.
- \`.handoff/DECISIONS.md\`: same heading shape, bullets \`Decision\`, \`Why\`, \`Rejected\`. Only for a real decision.
- \`.handoff/BRIEF.md\`: only if stack, layout, conventions, or how to run the project changed.

Keep BRIEF under 100 lines and NEXT under 40. Newest entries stay at the top. \`${LOCAL_CMD} tidy\` summarizes older entries into \`.handoff/archive/\`. \`${LOCAL_CMD} status\` shows how fresh the notes are. \`${LOCAL_CMD} brief\` prints a short handoff for the next tool.

init installs Codex hooks in \`.codex/hooks.json\` for SessionStart, PreCompact, and Stop. Codex runs them after you trust the project and review the hooks. Leftoff does not edit the home Codex config. A session can record files, commits, and a test result. You still write the why.`

export function agentsSection(mcp = false) {
  if (!mcp) return AGENTS_SECTION
  return `${AGENTS_SECTION}

Leftoff MCP tools are installed: leftoff_read, leftoff_save, leftoff_decision, leftoff_brief, leftoff_search, and leftoff_status. Read with leftoff_read before exploring. Save with leftoff_save when the task is done. leftoff_brief is the short handoff for another tool. leftoff_search finds older notes, archived entries, and commits that touched .handoff.`
}

export const CLAUDE_COMMAND = `---
description: Save a short project handoff so the next session can continue
argument-hint: "[what this session did]"
---

Update this repo's leftoff memory so the next session can continue without a recap. Re-read a memory file before you edit it.

<!-- leftoff:start -->

Write:

1. \`.handoff/NEXT.md\` — replace the Now section with the concrete next steps. Update Blocked and Don't redo only if they changed.
2. \`.handoff/SESSIONS.md\` — add one entry at the top. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Did, Next, and Files. Under 8 lines. Do not paste code or logs.
3. \`.handoff/DECISIONS.md\` — add an entry only if this session made a decision that would be costly to reverse. Include why and what was rejected.
4. \`.handoff/BRIEF.md\` — change only if stack, layout, conventions, or how to run the project changed.

If SESSIONS.md or DECISIONS.md is past the cap named at the top of the file, run \`${LOCAL_CMD} tidy\`.

If the user added a note after the command, treat it as what this session did: $ARGUMENTS

When the files are updated, reply with the Now list and nothing else.

<!-- leftoff:end -->
`

export const CURSOR_COMMAND = `---
description: Save a short project handoff so the next session can continue
---

Update this repo's leftoff memory so the next session can continue without a recap. Re-read a memory file before you edit it.

<!-- leftoff:start -->

Write:

1. \`.handoff/NEXT.md\` — replace the Now section with the concrete next steps. Update Blocked and Don't redo only if they changed.
2. \`.handoff/SESSIONS.md\` — add one entry at the top. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Did, Next, and Files. Under 8 lines. Do not paste code or logs.
3. \`.handoff/DECISIONS.md\` — add an entry only if this session made a decision that would be costly to reverse. Include why and what was rejected.
4. \`.handoff/BRIEF.md\` — change only if stack, layout, conventions, or how to run the project changed.

If SESSIONS.md or DECISIONS.md is past the cap named at the top of the file, run \`${LOCAL_CMD} tidy\`.

Use any details the user included with this command as what the session did.

When the files are updated, reply with the Now list and nothing else.

<!-- leftoff:end -->
`

export const GITIGNORE_BLOCK = `.handoff/state/
.cursor/rules/leftoff-snapshot.mdc
*.leftoff-backup`
