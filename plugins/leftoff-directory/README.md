# Leftoff for Claude Code

Leftoff keeps shared project memory in your repo. The notes are plain markdown in `.handoff/`: where you left off, what is next, the decisions you made and the session log. You commit them with the code, so a teammate, another laptop or another AI tool starts from the same page instead of from zero.

This plugin is the markdown-only edition. It adds skills and one command that tell Claude how to use those notes. It contains no scripts, no hooks, no servers and no network access, and it asks for no account, key or credential.

## Install

Install it from Anthropic's plugin directory on claude.ai or in Claude Code. Then run the setup skill once in a repo, and Claude takes it from there.

## What you get

| Command | What it does |
| --- | --- |
| `/leftoff:setup` | Creates the `.handoff/` folder with the four starter notes, fills in the project brief from the repo, and offers a short section for your project's instructions file. Never overwrites an existing note. |
| `/leftoff:resume` | Reads the notes at the start of work and gives a short orientation before Claude begins. Claude also does this on its own when a repo has a `.handoff/` folder. |
| `/leftoff:save` | Saves progress, next steps and decisions back to the notes when a task ends. Claude also offers to do this when you say you are stopping. |
| `/leftoff:leftoff` | The same save as a short command: `/leftoff:leftoff what I did today`. |
| `/leftoff:decision` | Records one decision with its reason and what was rejected. |
| `/leftoff:brief` | Prints a read-only brief of where you left off, combining the notes with recent git history. |

## The note format

The files are the same ones the Leftoff command line tool writes, so the two work on the same repo without any conversion:

- `NEXT.md`: the current plan, with Now, Blocked and Don't redo lists.
- `BRIEF.md`: what the project is, the stack, the layout, conventions and how to run it.
- `DECISIONS.md`: newest first, each with Decision, Why and Rejected.
- `SESSIONS.md`: newest first, each with Did, Next and Files.

## What this edition does not do

A skill can only act when Claude runs it, so this edition does not load the notes by itself at the start of every session, remind you before a session ends or compacts, search old notes, or sync encrypted notes between machines. For those, and for Cursor and other tools, see the install page at https://leftoffai.com/install/. Leftoff is free and MIT licensed, and the notes stay readable markdown either way.

## Data and privacy

The skills only read and write files in your project's `.handoff/` folder and read your git history. Nothing is sent anywhere by this plugin. Do not put secrets in the notes, because they are committed and shared. Privacy policy: https://leftoffai.com/privacy/

## Links

- Website: https://leftoffai.com
- Source and issues: https://github.com/Leftoff/leftoff
- Support: https://leftoffai.com/faq/
- License: MIT
