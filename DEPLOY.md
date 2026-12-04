# Deploy Leftoff

Someone with the Netlify token deploys this repository. The npm package is published separately and is not part of this script.

## Environment

Set these in the Netlify site (`leftoff-ai`) before the first production deploy that includes functions.

| Variable | Required | Purpose |
| --- | --- | --- |
| `LEFTOFF_LICENSE_SECRET` | Yes, for sync | HMAC secret for Pro license keys. The same value is used by `node scripts/dev-license.mjs`. |
| `NETLIFY_SITE_ID` | Yes, on the machine that runs the script | Id of your Netlify site. |
| `NETLIFY_AUTH_TOKEN` | Yes, on the machine that runs the script | Personal access token. Not stored in the repo. |
| `LEFTOFF_DEV_KEYS` | No | Set to `1` only on a non-production site. Enables `POST /api/dev/license`. Leave unset on production. |
| `STRIPE_WEBHOOK_SECRET` | Yes, for Pro checkout | Signing secret (`whsec_...`) of the Stripe webhook endpoint that points at `https://leftoffai.com/api/stripe/webhook`. Without it the webhook answers 500 and Stripe keeps retrying. |
| `LEFTOFF_PAYMENT_LINK_IDS` | No | Comma-separated Payment Link ids that earn a key. Defaults to the live Founding Member link `plink_1UiyiS0y1cLVuPKMtbgxfnaf`. |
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

Run it from a checkout of this repository so `netlify/functions` is present. A zip of `dist-site` alone updates the pages and not the sync API.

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
