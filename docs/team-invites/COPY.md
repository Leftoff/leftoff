# Prepared copy: one-command Team join (do not publish before the release)

Apply this in the same release that ships the `team-invites` CLI and functions. Every sentence below
matches what the branch does and what the end-to-end run checked. Nothing here changes prices.
The 100 Founding spots are not mentioned or changed.

## Homepage, Team card (site/index.html, the `#team` section paragraph)

> $10 per seat per month, or $8 per seat per month billed yearly ($96 per seat per year). Invite a
> teammate with one command: `npx leftoff-ai team invite` prints a code, and they run
> `npx leftoff-ai team join <code>` in their clone. They are syncing the same project notes right away,
> with no recovery code to pass around. Notes stay end-to-end encrypted: the project key travels inside
> the invite, wrapped so Leftoff's server cannot read it. Invites work once, expire after 7 days, and can
> be revoked. See who is on the team with `team members` and remove someone with `team remove`.
> Automatic weekly digest delivery to your own Slack or email is part of Team. The digest command itself
> is free. Cancel any time. The first payment can be refunded within 14 days. A Founding Member can
> claim one free seat for 12 months.

## FAQ: "How does Team work?" (site/index.html FAQ, site/faq, and both JSON-LD copies)

> Team is $10 per seat per month, or $8 per seat per month billed yearly ($96 per seat per year). Seats
> share synced notes for the team's projects, end-to-end encrypted. The admin runs
> `npx leftoff-ai team invite` and sends the teammate the command it prints. The teammate runs
> `npx leftoff-ai team join <code>` inside their clone of the repo, and that one command joins the team,
> gets the project key and syncs. The key is inside the invite, encrypted with a secret that only the
> invite code holds, so Leftoff cannot read the key or the notes. Each invite works once, expires after
> 7 days (or what the admin sets, up to 30 days), counts against your seats until it is used, and can be
> revoked with `team revoke`. Cancel any time. The first payment can be refunded within 14 days. A
> Founding Member can claim one free Team seat for 12 months. Automatic weekly digest delivery to your
> own Slack or email is part of Team. The digest command itself is free. Leftoff's servers see only the
> license key, not the digest.

## FAQ: new entry "What happens when I remove someone from Team?"

> Run `npx leftoff-ai team remove <their email or ID>`. Their machines are refused by sync right away.
> They keep the notes that were already on their computers. Leftoff can't delete files on someone else's
> machine, and the notes are also in your git history. Add `--rotate` (or run
> `npx leftoff-ai team rotate-key` later) to re-encrypt the synced notes under a new key. Everyone still
> on the team picks up the new key automatically on their next sync. The removed person never gets it,
> so notes written from then on are unreadable to them. Lower your seat count in `team portal` if you
> want to pay for fewer seats.

## FAQ: the key paragraph (site/faq "How the key works", last sentence)

Replace "On Team, each project has one key, shared with teammates by the recovery code. Each person logs
in with their own license key and `--recovery <code>`." with:

> On Team, each project has one key. `team join` hands it to a new teammate inside the invite, so nobody
> passes a recovery code by hand. When the admin rotates the key, teammates get the new one on their next
> sync.

## Team welcome page (site/team/welcome/index.html)

Paragraph 1, replace "Share that code with your team, and each person runs `npx leftoff-ai login
<their-key> --recovery <code>`." with:

> Keep that code for your own other computers. Teammates don't need it: they join with an invite.

Paragraph 2:

> Then run `team invite` in the project to get a one-command invite for a teammate. They run
> `npx leftoff-ai team join <code>` in their clone and are syncing right away. `team members` shows who
> is on the team, `team remove <member>` takes someone off, and `team portal` opens the Stripe billing
> portal to change seats. The first payment can be refunded in full within 14 days by emailing
> support@leftoffai.com.

## Team welcome email (src/lib/email.js, teamWelcomeEmail)

Replace "Share the recovery code from the first login. Each person passes it to login with --recovery."
with:

> Invite each teammate with `npx leftoff-ai team invite`. It prints one command for them to run in their
> clone. That command joins the team and syncs, with no recovery code to share.

(The `welcome.test.js` assertion on "team invite" still holds.)

## README (replace the line "A team shares one recovery code...")

> ### Team
>
> ```bash
> npx leftoff-ai team invite --email dev@example.com   # prints: npx leftoff-ai team join lo1.…
> npx leftoff-ai team join <code>                        # teammate, inside their clone
> npx leftoff-ai team members
> npx leftoff-ai team remove dev@example.com --rotate
> ```
>
> An invite code carries a one-time secret. The admin's machine uses it to encrypt the project key and
> uploads only that encrypted blob and a hash of a join proof. The teammate's machine decrypts the key
> locally, so the server never sees the key. Invites are single use, expire after 7 days by default
> (`--expires 1h` to `30d`), count against the Stripe seat quantity while pending, and can be revoked
> with `team revoke <invite-id>`. `--email` binds an invite to an address. That is a check on the join,
> not identity proof: the code is the secret.
>
> `team remove` stops that member's sync at once. They keep the notes already on their machines.
> `team rotate-key` (or `remove --rotate`) makes a new project key, seals it to each remaining member's
> X25519 public key, and re-uploads the notes under it. Members pick it up on their next sync.
> `team transfer <member>` makes someone else the admin. `doctor` checks team membership when a team key
> is saved. A recovery code still adds your own other machines.

## Not to claim yet

- No invite link page. The CLI accepts a link with the code after `#`, but there is no
  `leftoffai.com/team/join` page.
- Leftoff does not email invites. Say "send them the command", not "we email your teammate".
- Do not say "removed members lose access to their notes". They keep what they already have.
