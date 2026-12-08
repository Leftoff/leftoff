// HTTP for Team checkout, portal, invites, and the Founding Member comp. Stripe test keys only unless TEAM_LIVE=1.
import { verifyLicense } from './pro-core.js'
import { isLicenseRevoked, SESSION_ID_PATTERN } from './stripe-license.js'
import { attachRateHeaders, checkRateLimit, clientIp, rateLimitedResponse, withRateLimit } from './rate-limit.js'
import {
  acceptInvite,
  assertStripeKey,
  claimFoundingTeam,
  createInvite,
  envelopeFor,
  isTeamAdmin,
  loadTeam,
  membersFor,
  publicTeam,
  registerPublicKey,
  removeMember,
  revokeInvite,
  rotateKey,
  teamEnabled,
  teamSessionKey,
  transferAdmin,
} from './team-core.js'

// Shown by older CLIs (0.9.1, 0.9.2), which print the server's `error` text directly.
export const OLD_CLIENT_JOIN = 'This invite needs the latest Leftoff. Update and join with: npx leftoff-ai@latest team join <code>. If the code is from an older version, ask your team admin for a new invite.'
export const OLD_CLIENT_INVITE = 'Team invites changed in Leftoff 0.9.3. Update and run: npx leftoff-ai@latest team invite'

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

const TEAM_STATUS = {
  admin_required: 403,
  not_a_member: 403,
  member_removed: 403,
  team_inactive: 403,
  team_not_found: 404,
  seat_cap: 409,
  invite_not_found: 404,
  invite_used: 410,
  invite_revoked: 410,
  invite_expired: 410,
  invite_email: 403,
  invite_email_required: 403,
  member_not_found: 404,
  member_ambiguous: 409,
  no_envelope: 404,
}

function teamFailure(error, fallback = 'team') {
  const code = publicError(error, fallback)
  const detail = error?.code === 'TEAM' && error.detail && typeof error.detail === 'object' ? error.detail : {}
  const safe = {}
  for (const key of ['seats', 'used', 'pending', 'email']) if (detail[key] != null) safe[key] = detail[key]
  return json({ error: code, ...safe }, TEAM_STATUS[code] || 400)
}

async function readBody(req) {
  try {
    const body = await req.json()
    return body && typeof body === 'object' ? body : {}
  } catch {
    return {}
  }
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

// /api/team limits. Anonymous calls (config, key polling, checkout, join) keep the tight per-IP cap.
// Calls signed with a valid Leftoff key (invite, members, remove, rotate, ...) get a per-license cap
// instead, plus a looser per-IP guard, so an admin setting up a team never trips the anonymous cap.
export const TEAM_LIMITS = Object.freeze({ anonPerIpPerMinute: 10, licensePerMinute: 60, signedPerIpPerMinute: 120 })

async function withTeamRateLimit(req, store, { secret, now, ip, rate = {} }, handler) {
  const license = secret ? verifyLicense(bearer(req), secret) : null
  if (!license) {
    return withRateLimit(req, store, { bucket: 'team', now, ip, limit: TEAM_LIMITS.anonPerIpPerMinute, ...rate }, handler)
  }
  const override = Number(rate.limit) || 0
  const ipLimit = Number(rate.signedIpLimit) || Math.max(override, TEAM_LIMITS.signedPerIpPerMinute)
  const licenseLimit = Number(rate.licenseLimit) || Math.max(override, TEAM_LIMITS.licensePerMinute)
  const windowMs = rate.windowMs
  const ipResult = await checkRateLimit(store, { ip: clientIp(req, ip), bucket: 'team-signed-ip', now, limit: ipLimit, windowMs })
  if (!ipResult.ok) return rateLimitedResponse(ipResult.retryAfter, { limit: ipResult.limit })
  const licenseResult = await checkRateLimit(store, { ip: `license:${license.id}`, bucket: 'team-license', now, limit: licenseLimit, windowMs })
  if (!licenseResult.ok) return rateLimitedResponse(licenseResult.retryAfter, { limit: licenseResult.limit })
  return attachRateHeaders(await handler(), licenseResult)
}

export async function handleTeamHttp(req, { store, secret, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), rate, ip } = {}) {
  const url = new URL(req.url)
  const op = url.searchParams.get('op') || 'config'
  return withTeamRateLimit(req, store, { secret, now, ip, rate }, async () => {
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
    const body = await readBody(req)
    const email = cleanEmail(body.email)
    if (email === undefined) return json({ error: 'email' }, 400)
    // Codes from older versions were a bare id with no secret. They cannot carry a key, so ask for a new one.
    // Leftoff 0.9.1 and 0.9.2 send { code } and print `error` as-is, so the error is a plain sentence for them.
    if (typeof body.code === 'string' && !body.inviteId) return json({ error: OLD_CLIENT_JOIN, code: 'invite_old_format' }, 400)
    try {
      const result = await acceptInvite(store, {
        inviteId: typeof body.inviteId === 'string' ? body.inviteId : '',
        proof: typeof body.proof === 'string' ? body.proof : '',
        email,
        publicKey: body.publicKey ?? null,
      }, { secret, now, check: body.check === true })
      return json(result)
    } catch (error) {
      return teamFailure(error, 'invite_not_found')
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
    const member = (team?.members || []).some((item) => item.id === license.id)
    const removed = !member && (team?.removed || []).some((item) => item.id === license.id)
    return json({
      plan: 'team',
      role: !team ? null : isTeamAdmin(team, license) ? 'admin' : member ? 'member' : null,
      member,
      removed,
      team: publicTeam(team),
    })
  }
  if (op === 'invite' && req.method === 'POST') {
    if (license.plan !== 'team') return json({ error: 'team_required' }, 400)
    const body = await readBody(req)
    const email = cleanEmail(body.email)
    if (email === undefined) return json({ error: 'email' }, 400)
    if (!body.inviteId && !body.verifier) return json({ error: OLD_CLIENT_INVITE, code: 'client_update_required' }, 400)
    try {
      const result = await createInvite(store, license, {
        inviteId: body.inviteId,
        verifier: body.verifier,
        wrapped: body.wrapped,
        projectId: body.projectId,
        ttlMs: body.ttlMs ?? undefined,
        publicKey: body.publicKey ?? null,
        email,
        now,
      })
      return json(result)
    } catch (error) {
      return teamFailure(error)
    }
  }
  if (license.plan === 'team' && (op === 'members' || op === 'envelope') && req.method === 'GET') {
    try {
      if (op === 'members') return json(await membersFor(store, license, { now }))
      return json(await envelopeFor(store, license, url.searchParams.get('project'), { now }))
    } catch (error) {
      return teamFailure(error)
    }
  }
  if (license.plan === 'team' && ['remove', 'revoke', 'transfer', 'rotate', 'pubkey'].includes(op) && req.method === 'POST') {
    const body = await readBody(req)
    try {
      if (op === 'remove') return json(await removeMember(store, license, body.member, { now }))
      if (op === 'revoke') return json(await revokeInvite(store, license, body.inviteId, { now }))
      if (op === 'transfer') return json(await transferAdmin(store, license, body.member, { now }))
      if (op === 'pubkey') return json(await registerPublicKey(store, license, body.publicKey, { now }))
      return json(await rotateKey(store, license, {
        projectId: body.projectId,
        fingerprint: body.fingerprint,
        envelopes: body.envelopes,
        publicKey: body.publicKey ?? null,
      }, { now }))
    } catch (error) {
      return teamFailure(error)
    }
  }
  if (op === 'portal' && req.method === 'POST') {
    if (license.plan !== 'team') return json({ error: 'team_required' }, 400)
    const team = await loadTeam(store, license.teamId)
    // Billing (cancel, card, invoices) is for the team admin only, not every invited member.
    if (!team || !isTeamAdmin(team, license)) return json({ error: 'admin_required' }, 403)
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
