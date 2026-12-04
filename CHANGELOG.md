# Changelog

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
