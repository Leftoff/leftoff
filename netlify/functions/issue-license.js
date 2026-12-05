import { issueDevLicense } from '../../src/lib/pro-core.js'

// Dev-only issuer. Production keys are meant to come from the Stripe webhook.
// This stays dark unless LEFTOFF_DEV_KEYS=1.

export const config = { path: '/api/dev/license' }

// Dev keys are signed with the same secret as real keys, so this route answers only on a local
// machine (netlify dev). Deploy previews and branch deploys are not local, so they stay dark even
// if LEFTOFF_DEV_KEYS is set for all contexts by mistake.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function notFound() {
  return new Response(JSON.stringify({ error: 'not_found' }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  })
}

export default async function issueLicense(req) {
  if (process.env.LEFTOFF_DEV_KEYS !== '1') return notFound()
  if (req?.url) {
    let host = ''
    try {
      host = new URL(req.url).hostname
    } catch {
      return notFound()
    }
    if (!LOCAL_HOSTS.has(host)) return notFound()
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
