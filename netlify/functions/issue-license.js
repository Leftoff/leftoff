import { issueDevLicense } from '../../src/lib/pro-core.js'

// Dev-only issuer. Production keys are meant to come from the Stripe webhook.
// This stays dark unless LEFTOFF_DEV_KEYS=1.

export const config = { path: '/api/dev/license' }

export default async function issueLicense() {
  if (process.env.LEFTOFF_DEV_KEYS !== '1') {
    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  }
  const secret = process.env.LEFTOFF_LICENSE_SECRET
  if (!secret) {
    return new Response(JSON.stringify({ error: 'server_unconfigured' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    })
  }
  return new Response(JSON.stringify({ key: issueDevLicense(secret) }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}
