# Deploy Leftoff

Someone with the Netlify token deploys this repository. The npm package is published separately and is not part of this script.

## Environment

Set these in the Netlify site (`leftoff-ai`, id `1e7419d8-ff20-4931-958f-556e8224f55f`) before the first production deploy that includes functions.

| Variable | Required | Purpose |
| --- | --- | --- |
| `LEFTOFF_LICENSE_SECRET` | Yes, for sync | HMAC secret for Pro license keys. The same value is used by `node scripts/dev-license.mjs`. |
| `NETLIFY_SITE_ID` | Yes, on the machine that runs the script | Id of the Netlify site (`1e7419d8-ff20-4931-958f-556e8224f55f` for leftoff-ai). |
| `NETLIFY_AUTH_TOKEN` | Yes, on the machine that runs the script | Personal access token. Not stored in the repo. |
| `LEFTOFF_DEV_KEYS` | No | Set to `1` only on a non-production site. Enables `POST /api/dev/license`. Leave unset on production. |
| `STRIPE_WEBHOOK_SECRET` | Yes, for Pro checkout | Signing secret (`whsec_...`) of the Stripe webhook endpoint that points at `https://leftoffai.com/api/stripe/webhook`. Without it the webhook answers 500 and Stripe keeps retrying. |
| `LEFTOFF_PAYMENT_LINK_IDS` | No | Comma-separated Payment Link ids that earn a key. Defaults to the live Founding Member link `plink_1UiyiS0y1cLVuPKMtbgxfnaf`. |
| `LEFTOFF_PRO_SUB_LINK_IDS` | No | Comma-separated Payment Link ids for Pro monthly ($6) and yearly ($60). Unset means the tier is off. Set only after the Stripe test-mode flow passed and the live links exist. |
| `LEFTOFF_SYNC_URL` | No | Client override. Defaults to `https://leftoffai.com/api/sync`. |

Netlify Blobs are available to functions on this site without an extra token. The store name is `leftoff-sync`.

## Deploy

```bash
export NETLIFY_AUTH_TOKEN=...
./scripts/deploy-netlify.sh
```

The script builds the static site, then runs:

```bash
npx netlify-cli deploy --prod --site "$NETLIFY_SITE_ID" --dir dist-site
```

Run it from a checkout of this repository so `netlify/functions` is present. `node_modules` must be a real folder from `npm ci`, not a symlink: a symlinked `node_modules` is not packaged, and every function then fails with "Cannot find package '@netlify/blobs'". A zip of `dist-site` alone updates the pages and not the sync API.

`netlify.toml` publishes `dist-site`, redirects `www.leftoffai.com` and `leftoff-ai.netlify.app` to `https://leftoffai.com`, and redirects `/docs` to `/faq`. The same rules are in `site/public/_redirects` so a directory upload still has them.

## Verify

1. `https://leftoffai.com/` returns 200 and the canonical link is `https://leftoffai.com/`.
2. `https://www.leftoffai.com/` and `https://leftoff-ai.netlify.app/` return 301 to the apex.
3. `https://leftoffai.com/docs` returns 301 to `/faq`.
4. `https://leftoffai.com/faq`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, and `/og.jpg` return 200.
5. View source on `/` and confirm the waitlist form still has `name="waitlist"`, `data-netlify="true"`, an `email` field, and a `bot-field` honeypot. Netlify may rewrite `data-netlify` in the response after it registers the form. Check Site → Forms for a form named `waitlist`.
6. Submit a test email. With JavaScript it should stay on the page and say you are on the list. Without JavaScript it should land on `/thanks.html`.
7. `curl -sI https://leftoffai.com/api/sync` should not be a 404 once functions are deployed. A GET without a license should be 401, not an HTML page.
8. Issue a dev key only against a non-production site (`LEFTOFF_DEV_KEYS=1`), then `login`, `sync push`, and `sync pull` from a second directory. Production keys wait on the Stripe webhook.

Do not commit `NETLIFY_AUTH_TOKEN` or `LEFTOFF_LICENSE_SECRET`.

## Pro checkout (Stripe)

1. Customer pays through the Founding Member Payment Link and lands on `/thanks-pro?session_id=cs_...`.
2. Stripe calls `POST /api/stripe/webhook` with `checkout.session.completed`. The function verifies `Stripe-Signature` against the raw body (5 minute tolerance), checks the session came from the allowed Payment Link and is paid, mints a key with `LEFTOFF_LICENSE_SECRET`, and stores it in the Blobs store `leftoff-licenses` under `license/<session id>`. Retries do not mint a second key.
3. The thanks page polls `GET /api/pro/key?session_id=...` until the key is ready and shows it. The session id is the credential, so the page is `noindex` with `no-referrer`.

Create the webhook endpoint in Stripe (event `checkout.session.completed`, optionally `checkout.session.async_payment_succeeded`), copy its signing secret into `STRIPE_WEBHOOK_SECRET` on Netlify, then deploy. No Stripe API key is needed: the function never calls Stripe.

## Revocation (refunds and disputes)

The same webhook also handles `charge.refunded` and `charge.dispute.created`. Add both events to the Stripe webhook endpoint (keep the two checkout events).

- `pi/<payment_intent>` in the `leftoff-licenses` store maps a payment to its license. It is written whenever a key is issued.
- A fully refunded charge (`refunded: true`, or `amount_refunded >= amount`) or any new dispute writes `revoked/<license id>`. Partial refunds are ignored. Replays are no-ops. If Blobs is down the webhook answers 500 and Stripe retries.
- `/api/sync` reads `revoked/<license id>` with strong consistency on every request and returns `403 {"error":"license_revoked"}`. If the check cannot run it returns 503 and does not sync.
- `/api/pro/key` returns `403 {"status":"revoked"}` and no key once revoked.
- Notes already pulled to a machine stay there. The CLI prints `Sync failed (license_revoked).`
- A dispute that is later won (`charge.dispute.closed`) does not restore the license automatically. Delete `revoked/<license id>` by hand to restore it.

## Rate limiting

`/api/sync` and `/api/team` have two layers (the Personal plan allows two native rules per site; `/api/pro/key` moved to the app limiter only in 0.9.2 so `/api/sync` could have one):

- A native Netlify code-based rule (`/api/team`: 120 requests / 60 seconds per IP + domain, a flood guard; `/api/sync`: 600). Netlify counts this asynchronously so that it adds no latency, and enforcement can take up to 10 seconds. Counts may also be applied per edge node. This rule is a backup. It does not reliably set `x-ratelimit-remaining`; those headers come from the app limiter.
- An app-level fixed-window limiter in `src/lib/rate-limit.js`, stored in the `leftoff-licenses` Blobs store under `ratelimit/<bucket>/<hashed-ip>/<window>`. It uses `context.ip`, or the `x-nf-client-connection-ip` header, never `X-Forwarded-For`. Reads use strong consistency. Increments use If-Match / If-None-Match so a stale read cannot reset the counter. A Blobs outage fails open.

`/api/team` app limits, in `src/lib/team-http.js`: calls without a valid Leftoff key (config, key polling, checkout, join) get 10 a minute per IP. Calls signed with a valid key (invite, members, remove, revoke, transfer, rotate, status, portal) get 60 a minute per license plus 120 a minute per IP, so setting up a team never trips the anonymous cap.

`/api/pro/key` and `/api/pro/spots` use only the app limiter.

`/api/sync` limits, in `src/lib/sync-rate.js` (plus the native 600 / minute per IP rule, which blocks a flood at the edge before the function runs):

- 600 requests a minute per client IP, checked before the license, so a flood with bad keys is cut off. Far above the per-license cap so a team behind one office IP never shares a tight limit.
- 120 requests a minute and 5,000 a day (UTC) per license. A pull is 1 request and a push is 2; the Stop hook pushes at most every 5 seconds per session, so rapid saves on three machines are about 72 a minute.

Over a limit, `/api/sync` answers 429 with `Retry-After` and `{"error":"rate_limit","message":"...","retryAfter":N}`. The CLI waits and retries quietly; hooks and the MCP server skip that sync and resume after the wait.

## Pro monthly / yearly (subscription)

The site card is behind the `PROMONTH` copy gate and stays hidden unless the deploy runs with `LEFTOFF_PRO_MONTHLY=on`, `LEFTOFF_PRO_MONTH_URL` and `LEFTOFF_PRO_YEAR_URL` (live `https://buy.stripe.com/...` links). Each Payment Link is subscription mode, redirects to `https://leftoffai.com/thanks-pro?session_id={CHECKOUT_SESSION_ID}&plan=monthly` (or `plan=yearly`), and its id goes in `LEFTOFF_PRO_SUB_LINK_IDS`.

- `checkout.session.completed` from one of those links (paid, $6 or $60) mints a Pro key derived from the subscription id, stored like a Founding key under `license/<session id>`, plus `prosub/<subscription>` and `prosub-cust/<customer>`. The Founding counter is not touched.
- `customer.subscription.deleted`, or `customer.subscription.updated` to `unpaid`, `canceled` or `incomplete_expired`, writes `revoked/<license id>`. `past_due` keeps working while Stripe retries. An `unpaid` lapse that becomes `active` again is restored.
- A full refund of a $6 or $60 charge revokes the customer's Pro subscription keys. A refund in the Dashboard does not cancel the subscription; cancel it too. A dispute on a subscription charge is not matched (disputes carry no customer); cancel the subscription.
- The webhook endpoint already sends the subscription events. No new events are needed. `/api/stripe/webhook` is not rate-limited here.

To verify, send 15 sequential requests to `/api/pro/key` from one stable client IP. The first 10 should be handled by the app (for an invalid session id, 400 with `x-ratelimit-remaining` counting down 9..0); the rest should be 429 with `{"error":"rate_limit"}` and `Retry-After`. Wait a full 60 seconds between bursts: the app uses a calendar minute window, and the native rule uses a rolling window and can return a headerless 429 with an empty body for a short time after the app window resets.

If the client IP changes between requests (IPv6 privacy addresses, or an egress NAT pool), each address has its own counter and `x-ratelimit-remaining` will jump around. Force IPv4 and a single stable egress when testing.

### Testing against Stripe test mode (local only)

`scripts/stripe-sandbox-harness.mjs` mounts the real webhook, key page and sync handlers on `127.0.0.1` with a file-backed store, so nothing touches Netlify. Forward events with `stripe listen --api-key <rk_test_...> --forward-to localhost:8899/api/stripe/webhook --events ...` and drive subscriptions with test clocks.

The webhook accepts test-mode events only when `STRIPE_TEST_WEBHOOK_SECRET` and `LEFTOFF_TEST_LICENSE_SECRET` are both set, they differ from the live `STRIPE_WEBHOOK_SECRET` and `LEFTOFF_LICENSE_SECRET`, and `CONTEXT` is not `production`. Test events must say `livemode: false`, mint keys signed with the test license secret (useless against a server that uses the real one), never send email, and never touch the Founding ledger. Never set those two variables on the deployed site.

## Team and Founding Member

These are also set on the Netlify site when those features are on:

| Variable | Purpose |
| --- | --- |
| `FOUNDING_CAP` | Set to `1` to enforce the 100-spot ledger. |
| `FOUNDING_CLOSED` | Set to `1` to refuse new founding keys. |
| `FOUNDING_SOLD_OFFSET` | Counts licenses issued before the ledger existed. |
| `TEAM_ENABLED` | Set to `1` to turn on `/api/team`. |
| `TEAM_LIVE` | Set to `1` to allow a live Stripe key. Otherwise only test keys are accepted. |
| `TEAM_SITE_ORIGIN` | Origin used in checkout and portal return URLs. Defaults to `https://leftoffai.com`. |
| `STRIPE_SECRET_KEY` | Restricted Stripe key used to create Team checkout and billing-portal sessions. Use `sk_test_` or `rk_test_` unless `TEAM_LIVE=1`. |
| `STRIPE_PRICE_TEAM_MONTH` | Recurring per-seat monthly price id. |
| `STRIPE_PRICE_TEAM_YEAR` | Recurring per-seat yearly price id. |
| `RESEND_API_KEY` | Optional. Sends the Founding Member and Team welcome email. |

Team members share one sync key. The first login prints a recovery code, and the other machines pass it to `login --recovery`. `LEFTOFF_LICENSE_SECRET` signs license keys. It cannot decrypt notes. The sync function stores ciphertext and an optional fingerprint. Deploy it so DELETE and the fingerprint field are live. No new secret is required.

## Copy gated on an npm release

Site copy that describes a CLI feature (automatic sync, Codex / AGENTS.md) is wrapped in `<!--V040:ON-->…<!--V040:OFF-->…<!--V040:END-->` markers so the site never describes something the published package does not do. `scripts/deploy-netlify.sh` requires `LEFTOFF_V040=on` (the release is on npm and tested) or `off`, resolves the markers with `scripts/gate-copy.mjs` in the deploy copy, and fails if a marker is left in `dist-site`.

## Attribution

`site/attribution.js` stores utm_source, utm_medium, utm_campaign, the referring host, and the landing path in localStorage for 30 days. They go out as hidden waitlist fields, as `client_reference_id` on the Founding Member Payment Link, and as metadata and `client_reference_id` on Team Checkout. Prices and products are unchanged.
