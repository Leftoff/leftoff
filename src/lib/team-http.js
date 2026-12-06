// HTTP for Team checkout, portal, invites, and the Founding Member comp. Stripe test keys only unless TEAM_LIVE=1.
import { verifyLicense } from './pro-core.js'
import { isLicenseRevoked, SESSION_ID_PATTERN } from './stripe-license.js'
import { withRateLimit } from './rate-limit.js'
import {
  acceptInvite,
  assertStripeKey,
  claimFoundingTeam,
  createInvite,
  loadTeam,
  publicTeam,
  teamEnabled,
  teamSessionKey,
} from './team-core.js'

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  })
}

async function stripeForm(secret, path, params, fetchImpl, env) {
  assertStripeKey(secret, env)
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value != null) body.append(key, String(value))
  }
  const response = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  const payload = await response.json()
  if (!response.ok) {
    const error = new Error(payload?.error?.message || 'stripe')
    error.code = 'STRIPE'
    throw error
  }
  return payload
}

const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{6,64}$/
const STRIPE_URL_PATTERN = /^https:\/\/(checkout|billing)\.stripe\.com\//

function cleanEmail(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return undefined
  return value.trim()
}

// Only our own short codes ("TEAM" errors) are shown to callers. Anything else is reported generically.
function publicError(error, fallback) {
  return error?.code === 'TEAM' && typeof error.message === 'string' && /^[a-z_]{2,40}$/.test(error.message) ? error.message : fallback
}

function stripeUrl(session) {
  return typeof session?.url === 'string' && STRIPE_URL_PATTERN.test(session.url) ? session.url : null
}

function bearer(req) {
  const header = req.headers.get('authorization') || ''
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
}

function isRead(req) {
  return req.method === 'GET' || req.method === 'HEAD'
}

// Channel attribution from the site (utm_*, referrer host, landing path). Values are
// reduced to a safe character set and capped. Nothing here changes price or product.
const ATTRIBUTION_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'referrer', 'landing']
function attributionFields(input) {
  const out = {}
  if (!input || typeof input !== 'object') return out
  const parts = []
  for (const key of ATTRIBUTION_KEYS) {
    const value = typeof input[key] === 'string' ? input[key].toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) : ''
    if (!value) continue
    out[`metadata[${key}]`] = value
    out[`subscription_data[metadata][${key}]`] = value
    parts.push(`${key}-${value}`)
  }
  const reference = parts.join('__').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 190)
  if (reference) out.client_reference_id = reference
  return out
}

export async function handleTeamHttp(req, { store, secret, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), rate, ip } = {}) {
  const url = new URL(req.url)
  const op = url.searchParams.get('op') || 'config'
  return withRateLimit(req, store, { bucket: 'team', now, ip, ...rate }, async () => {
  if (!teamEnabled(env)) {
    if (op === 'config' && isRead(req)) return json({ enabled: false, live: env.TEAM_LIVE === '1' })
    return json({ error: 'team_disabled' }, 404)
  }
  if (op === 'config' && isRead(req)) {
    return json({
      enabled: true,
      live: env.TEAM_LIVE === '1',
      monthly: 10,
      yearlyPerSeat: 96,
      yearlyMonthly: 8,
    })
  }
  if (op === 'key' && isRead(req)) {
    const sessionId = url.searchParams.get('session_id') || ''
    if (!SESSION_ID_PATTERN.test(sessionId)) return json({ error: 'session_id' }, 400)
    const row = await store.get(teamSessionKey(sessionId), { type: 'json', consistency: 'strong' }).catch(() => null)
    if (!row?.key) return json({ status: 'pending' }, 202)
    return json({ status: 'ready', key: row.key, teamId: row.teamId })
  }
  if (op === 'checkout' && req.method === 'POST') {
    let body = {}
    try { body = await req.json() } catch { body = {} }
    const seats = Math.max(1, Math.min(500, Number(body.seats) || 1))
    const interval = body.interval === 'year' ? 'year' : 'month'
    const price = interval === 'year' ? env.STRIPE_PRICE_TEAM_YEAR : env.STRIPE_PRICE_TEAM_MONTH
    if (!price) return json({ error: 'team_unconfigured' }, 500)
    const origin = env.TEAM_SITE_ORIGIN || 'https://leftoffai.com'
    try {
      const session = await stripeForm(env.STRIPE_SECRET_KEY, 'checkout/sessions', {
        mode: 'subscription',
        'line_items[0][price]': price,
        'line_items[0][quantity]': seats,
        success_url: `${origin}/team/welcome?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/#team`,
        'metadata[kind]': 'team',
        'metadata[seats]': seats,
        'metadata[interval]': interval,
        'subscription_data[metadata][kind]': 'team',
        'subscription_data[metadata][seats]': seats,
        'subscription_data[metadata][interval]': interval,
        ...attributionFields(body.attribution),
      }, fetchImpl, env)
      const url = stripeUrl(session)
      if (!url) return json({ error: 'stripe' }, 502)
      return json({ url })
    } catch (error) {
      const status = error.code === 'STRIPE_MODE' ? 400 : 502
      return json({ error: error.code === 'STRIPE_MODE' ? 'stripe_mode' : 'stripe' }, status)
    }
  }
  if (op === 'join' && req.method === 'POST') {
    let body = {}
    try { body = await req.json() } catch { body = {} }
    const code = typeof body.code === 'string' ? body.code.trim() : ''
    if (!INVITE_CODE_PATTERN.test(code)) return json({ error: 'invite_not_found' }, 400)
    const email = cleanEmail(body.email)
    if (email === undefined) return json({ error: 'email' }, 400)
    try {
      const result = await acceptInvite(store, code, { secret, email, now })
      return json(result)
    } catch (error) {
      return json({ error: publicError(error, 'invite') }, 400)
    }
  }
  const license = verifyLicense(bearer(req), secret)
  if (!license) return json({ error: 'unauthorized' }, 401)

  if (op === 'claim' && req.method === 'POST') {
    // A refunded or disputed Founding key must not claim a free year of Team. Fail closed.
    try {
      if (await isLicenseRevoked(store, license.id)) return json({ error: 'license_revoked' }, 403)
    } catch {
      return json({ error: 'revocation_check_failed' }, 503)
    }
    try {
      const result = await claimFoundingTeam(store, license, { secret, now })
      return json({ created: result.created, teamId: result.teamId, key: result.key })
    } catch (error) {
      return json({ error: 'founding_required' }, 400)
    }
  }
  if (op === 'status' && req.method === 'GET') {
    if (license.plan !== 'team') return json({ plan: license.plan, team: null })
    const team = await loadTeam(store, license.teamId)
    return json({ plan: 'team', role: license.role || null, team: publicTeam(team) })
  }
  if (op === 'invite' && req.method === 'POST') {
    let body = {}
    try { body = await req.json() } catch { body = {} }
    const email = cleanEmail(body.email)
    if (email === undefined) return json({ error: 'email' }, 400)
    try {
      const result = await createInvite(store, license, { email, now })
      return json(result)
    } catch (error) {
      return json({ error: publicError(error, 'team') }, 403)
    }
  }
  if (op === 'portal' && req.method === 'POST') {
    if (license.plan !== 'team') return json({ error: 'team_required' }, 400)
    const team = await loadTeam(store, license.teamId)
    // Billing (cancel, card, invoices) is for the team admin only, not every invited member.
    if (!team || (license.role !== 'admin' && license.id !== team.adminId)) return json({ error: 'admin_required' }, 403)
    if (!team?.stripeCustomerId) return json({ error: 'no_billing' }, 400)
    const origin = env.TEAM_SITE_ORIGIN || 'https://leftoffai.com'
    try {
      const session = await stripeForm(env.STRIPE_SECRET_KEY, 'billing_portal/sessions', {
        customer: team.stripeCustomerId,
        return_url: `${origin}/#team`,
      }, fetchImpl, env)
      const url = stripeUrl(session)
      if (!url) return json({ error: 'stripe' }, 502)
      return json({ url })
    } catch (error) {
      return json({ error: error.code === 'STRIPE_MODE' ? 'stripe_mode' : 'stripe' }, error.code === 'STRIPE_MODE' ? 400 : 502)
    }
  }
  return json({ error: 'op' }, 404)
  })
}
