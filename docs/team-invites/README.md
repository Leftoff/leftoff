# Team invites (branch `team-invites`)

One-command Team invites that keep end-to-end encryption. Not released yet: this ships with the
next npm release and the next site deploy, together. The CLI and the functions must go out at the
same time, because 0.9.1 clients cannot read the new invite codes and the new server refuses old ones.

## Design in plain words

- Every project still has one 32-byte sync key, made on the admin's machine and never uploaded.
- `team invite` makes a one-time secret and puts it inside the invite code
  (`lo1.<invite-id>.<secret>`). From that secret the admin's machine derives two things:
  a **wrap key**, used to encrypt (AES-256-GCM) the project key, and a **join proof**.
  The server gets only the encrypted blob, the project id, and a SHA-256 hash of the join proof.
  It never sees the secret, the wrap key or the project key.
- `team join <code>` sends the invite id and the join proof. The server checks the proof against its
  hash, that the invite is unused, unexpired, unrevoked, that the email matches if the invite is bound
  to one, and that a seat is free. It then returns a member license and the encrypted blob. The joiner's
  machine decrypts the project key locally and syncs right away.
- Invites expire (7 days by default, `--expires` from 1h to 30d), work once (a create-only marker in
  Blobs means two joins with one code cannot both win), and can be revoked. Pending invites count
  against the seat count, which is the Stripe subscription quantity from the webhook.
- On join, each machine also makes an X25519 key pair and registers the public key. `team rotate-key`
  makes a new project key, seals it to each remaining member's public key, deletes the synced copy and
  re-uploads it under the new key. A member's next sync notices the key changed, fetches its sealed
  copy, opens it with its private key and carries on. Removed members get nothing.
- `team remove` takes the member off the team record, so `/api/sync` refuses them at once
  (`member_removed`). A removed member keeps whatever notes were already on their machine. Leftoff
  cannot delete files on someone else's computer. Rotation makes sure notes written afterwards use a
  key they never get.
- Admin rights come from the team record (`team.adminId`), not from the role inside a key. So
  `team transfer` works without issuing new keys, and an old admin key stops being an admin key.
- The email binding is a check, not proof of identity. Leftoff does not send the invite. The code
  itself is the secret, so share it like a password.

### Server records (Netlify Blobs store `leftoff-licenses`)

| Key | Holds |
|---|---|
| `team/<teamId>` | members (id, email, role, joinedAt, X25519 public key), pending invites (id, email, expiry), removed members, project ids that were rotated |
| `team-invite/<inviteId>` | teamId, projectId, proof hash, wrapped key blob (cleared after use or revoke), email, createdAt, expiresAt, status |
| `team-invite-used/<inviteId>` | create-only marker that makes the invite single use |
| `team-envelope/<teamId>/<projectId>/<memberId>` | the rotated key sealed to that member, and the new key's fingerprint |

## Commands

```
npx leftoff-ai team invite [--email <address>] [--expires 7d]
npx leftoff-ai team join <code> [--email <address>]
npx leftoff-ai team members
npx leftoff-ai team remove <member-id-or-email> [--rotate]
npx leftoff-ai team revoke <invite-id>
npx leftoff-ai team transfer <member-id-or-email>
npx leftoff-ai team rotate-key
npx leftoff-ai team status | claim | portal     (unchanged)
npx leftoff-ai doctor                          (now checks team membership when a team key is saved)
```

New HTTP ops on `/api/team`: `invite` (new body), `join` (new body, plus `check: true` dry run),
`members`, `remove`, `revoke`, `transfer`, `rotate`, `envelope`, `pubkey`. `/api/sync` is unchanged
apart from returning `member_removed` instead of `not_a_member` for someone who was removed.

## Error messages

| Server code | What the CLI says |
|---|---|
| invite_expired | This invite has expired. Ask your team admin to run `npx leftoff-ai team invite` and send you a new code. |
| invite_used | This invite was already used. Each invite works once. Ask your team admin for a new one (`npx leftoff-ai team invite`). |
| invite_revoked | The team admin revoked this invite. Ask them for a new one if you still need to join. |
| invite_not_found | That invite code is not valid. Copy the whole code (it starts with lo1.) or ask your team admin for a new one. |
| invite_old_format | That invite code is from an older version of Leftoff. It cannot carry the team key. Ask your team admin to run `npx leftoff-ai team invite` for a new code. |
| invite_email(_required) | This invite is for d***@example.com. Run the join command again with --email <that address>. |
| seat_cap (admin) | All 3 seats are taken (2 members, 1 pending invite). Add seats in `npx leftoff-ai team portal`, revoke a pending invite with `npx leftoff-ai team revoke <invite-id>`, or remove someone with `npx leftoff-ai team remove <member>`. |
| seat_cap (joiner) | The team has no free seat. Ask your team admin to add a seat (`npx leftoff-ai team portal`) or remove someone, then send a new invite. |
| admin_required | Only the team admin can do that. Run `npx leftoff-ai team members` to see who the admin is. |
| member_removed | You were removed from this team, so this machine can no longer sync with it. Notes already on this machine stay here. Ask the team admin for a new invite if this was a mistake. |
| team_inactive | The team subscription is not active, so team sync is paused. The team admin can fix billing with `npx leftoff-ai team portal`. |
| offline | Could not reach leftoffai.com. Check your connection and run the command again. Nothing was changed. |
| rate_limit | Too many team requests from this network in the last minute. Wait a minute and try again. |

## Tests

- `test/team-invites.test.js`: crypto (codes, wrap/unwrap, sealed rotation keys, lifetimes), server
  rules (single use, expiry, revoke, wrong secret, email binding, seats incl. pending, admin-only ops,
  removal cuts sync, rotation envelopes, admin transfer, portal), HTTP status codes and no leaks,
  plain-English messages, and a CLI flow over HTTP with three machines.
- `test/team-sync.e2e.test.js`: now joins with one command, no recovery code.
- `scripts/e2e-team-invites.mjs`: the true end-to-end run, see `E2E.md`.
