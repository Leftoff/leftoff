# Changelog

## 0.4.0

- Logged-in Pro and Team sessions pull notes at the start, before the notes are injected, and push after `.handoff` changes. A slow or offline sync is skipped and the session continues.
- If both machines edited different session or decision entries, those entries are combined. If they edited the same entry, or the same part of NEXT.md, the newer copy stays and the other is saved in `.handoff/conflicts/`.
- `sync auto off` turns automatic sync off. `sync auto on` turns it back on. `login` and `init` download notes already stored for this project.
- A fresh `init` on a machine that is not logged in prints one tip about committing `.handoff`, using a synced folder, or Pro. It is not repeated.
- `init` writes an `AGENTS.md` section for Codex and other tools that read that file. It is instructions only: no Codex hooks, and no save on compaction.

## 0.3.1

- `init` and `status` print one quiet hint about Pro and Team, at most once every 7 days. It shows only in a terminal, never in `--json`, hooks, or the installed `.handoff/leftoff.mjs`. Set `LEFTOFF_NO_TIPS=1` to turn it off. It stays off when you are logged in.
- `team portal` prints a Stripe billing portal link for a team key.
- README: a short Leftoff Pro and Team section.

## 0.3.0

- Team CLI: `team status`, `team claim`, `team invite`, and `team join <invite-code>`.
- Package metadata now points at the public GitHub repo and Leftoff support contacts.

## 0.2.0

- Pro sync: `npx leftoff-ai login <key>`, then `sync push` and `sync pull`. Notes are encrypted on the machine before they leave it. The default API is `https://leftoffai.com/api/sync`.
- A license key is a signed HMAC token. Production keys are minted by the Stripe checkout webhook and shown on the thanks page.
- Set `"autoSync": true` in `.handoff/config.json` to pull at session start and push at session end. Logged-out commands still make no network calls.

## 0.1.1

- After `init`, status, save, and tidy run with `node .handoff/leftoff.mjs`, so an `npx` install does not need `leftoff` on `PATH`.
- Re-running `init` refreshes those instructions in an existing repo.

## 0.1.0

- `init`, `status`, `save`, and `tidy` for a short project memory in `.handoff/`.
- Claude Code `CLAUDE.md`, SessionStart, Stop, PreCompact, and `/leftoff`. Cursor / Grok Build rules, hooks, and `/leftoff`.
