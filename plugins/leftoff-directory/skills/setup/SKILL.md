---
name: setup
description: Create the .handoff folder with Leftoff's four starter notes in this repo, so Claude and other AI tools share one project memory through git. Use when the user wants to set up Leftoff or project memory, or when a Leftoff skill finds no .handoff folder.
---

Set up Leftoff's shared project memory in the current repository, by writing plain markdown files.

1. Confirm the working directory is the root of the project the user means. If it is not a git repository, say so and ask before continuing.
2. Create the `.handoff/` folder if it does not exist. For each of the four files below, write it only if it does not exist yet. Never replace a file that exists, because the user or a teammate may have edited it. Write the contents exactly as shown, including the `<!-- leftoff:template -->` line, which marks a file as still unfilled.

`.handoff/NEXT.md`

```markdown
# Next

Current plan only. Replace the Now list when it changes. Do not keep history here.

<!-- leftoff:template -->

## Now

- (nothing yet)

## Blocked

- (nothing)

## Don't redo

- (nothing)
```

`.handoff/BRIEF.md`

```markdown
# Project brief

Keep this under 100 lines. What the next session needs so it does not re-read the repo. No code samples.

<!-- leftoff:template -->

## What this is

(Fill in on the first session. One paragraph.)

## Stack

- (fill in)

## Layout

- (fill in)

## Conventions

- (fill in)

## Run

- (fill in)
```

`.handoff/DECISIONS.md`

```markdown
# Decisions

Newest first. Keep 15 full entries. Add one only when a choice would be costly to reverse. Heading starts with `YYYY-MM-DD HH:mm`, then bullets Decision, Why, Rejected.

<!-- leftoff:template -->
```

`.handoff/SESSIONS.md`

```markdown
# Sessions

Newest first. Keep 8 full entries. Heading starts with `YYYY-MM-DD HH:mm`, then bullets Did, Next, Files. No code, logs, or diffs. Older entries are summarized into `.handoff/archive/`.

<!-- leftoff:template -->
```

3. Fill in `.handoff/BRIEF.md` now from what the repo shows: what the project is, the stack, the layout, the conventions and how to run it. Keep it under 100 lines and put no code samples or secrets in it. Leave the other three files for the first save.
4. Offer to add this section to the project's own instructions file for Claude (create it if it is missing), between the two marker lines shown, so a later session knows to read the notes. If the markers are already there, replace what is between them. Do not touch the rest of the file.

```markdown
<!-- leftoff:start -->
## Project memory (leftoff)

Living memory for this repo is in `.handoff/` (`NEXT.md`, `BRIEF.md`, `DECISIONS.md`, `SESSIONS.md`). At the start of a session, read those four files before exploring the code, and do not read `.handoff/archive/`.

When you finish a task, make a costly-to-reverse decision, or the user asks to stop or hand off, update the files:

- `NEXT.md`: replace the `## Now` list. Do not append history.
- `SESSIONS.md`: one new entry at the top. Heading starts with `YYYY-MM-DD HH:mm`, then bullets `Did`, `Next`, `Files`. No code or logs.
- `DECISIONS.md`: same heading shape, bullets `Decision`, `Why`, `Rejected`. Only for a real decision.
- `BRIEF.md`: only if stack, layout, conventions, or run steps changed.

Keep entries short.
<!-- leftoff:end -->
```

5. Tell the user to commit the `.handoff/` folder so teammates and other AI tools read the same notes.
6. Tell the user that this plugin only does what a skill can do: Claude reads and writes the notes when asked or when a task ends. For loading the notes automatically at the start of every session, reminders before a session stops, a search tool, the MCP server and encrypted sync between machines, see the install page at https://leftoffai.com/install/. The files made here use the same format, so nothing needs converting.
