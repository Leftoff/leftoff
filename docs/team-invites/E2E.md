# True end-to-end run

What it does: a local `netlify dev --offline` (unlinked, so it uses local Blobs files under
`.netlify/blobs-serve`, never the production stores) serves this branch's functions. The CLI is
`npm pack` of the branch, run through `npm exec` like `npx leftoff-ai`. Each machine gets an empty
HOME, its own npm cache and its own git clone of a sample project. Stripe is never called: the team
is created by a Stripe-format `checkout.session.completed` event signed with a throwaway local webhook
secret, exactly what the real webhook delivers.

```bash
git clone --branch team-invites https://github.com/Leftoff/leftoff.git server && cd server
npm ci && npm run site:build
umask 077; node -e "const c=require('crypto');console.log(['LEFTOFF_LICENSE_SECRET='+c.randomBytes(32).toString('hex'),'STRIPE_WEBHOOK_SECRET=whsec_'+c.randomBytes(24).toString('hex'),'STRIPE_SECRET_KEY=sk_test_placeholder_never_called','TEAM_ENABLED=1','TEAM_LIVE=0'].join('\n'))" > .e2e-secrets.env
(set -a; . ./.e2e-secrets.env; set +a; unset NETLIFY_AUTH_TOKEN NETLIFY_SITE_ID; npx netlify-cli dev --offline --dir dist-site --port 8888) &
LEFTOFF_E2E_SERVER=$PWD node scripts/e2e-team-invites.mjs
```

The run pauses for about a minute twice, because `/api/team` allows 10 requests per minute per IP.

Note: the webhook ignores events with `livemode: false` by design, so the local event is marked
`livemode: true`. That also means a real Stripe **test-mode** checkout never provisions a team on any
deploy. To test with real Stripe test mode, that guard needs a test-only switch.

Output of the run on 2026-12-08: `e2e-output-2026-12-08.txt` (31 of 31 steps passed; codes, keys and
recovery codes redacted).
