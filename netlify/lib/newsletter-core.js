// Shared helpers for the newsletter-subscribe and newsletter-confirm functions.
// No third-party dependencies. Uses global fetch (Node 18+).
import { createHash, createHmac } from 'node:crypto'

export const RESEND_API = 'https://api.resend.com'
export const DEFAULT_SITE_URL = 'https://leftoffai.com'
export const DEFAULT_FROM = 'The Handoff by Leftoff <support@leftoffai.com>'
export const DEFAULT_REPLY_TO = 'support@leftoffai.com'

// Limits (all tunable by env). The free Resend plan allows 100 transactional
// emails per UTC day, shared with Leftoff's own welcome emails, so the daily
// confirmation budget defaults well below that.
export const DEFAULTS = {
  ipHourlyLimit: 5,
  emailCooldownSeconds: 15 * 60,
  emailDailyLimit: 3,
  dailyEmailBudget: 60,
}

// ---------- email ----------

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

export function normalizeEmail(value) {
  if (typeof value !== 'string') return ''
  return value.trim().toLowerCase()
}

export function isValidEmail(email) {
  if (typeof email !== 'string') return false
  if (email.length < 6 || email.length > 254) return false
  if (email.includes('..')) return false
  const at = email.lastIndexOf('@')
  if (at < 1 || at > 64) return false
  return EMAIL_RE.test(email)
}

export function emailKey(email, secret) {
  // Keyed hash so blob keys don't reveal addresses.
  return createHmac('sha256', secret).update(email).digest('hex').slice(0, 32)
}

export function hashIp(ip) {
  return createHash('sha256').update(`handoff-nl:${ip}`).digest('hex').slice(0, 32)
}

export function clientIp(req, context) {
  if (context && typeof context.ip === 'string' && context.ip.trim()) return context.ip.trim()
  const direct = req?.headers?.get?.('x-nf-client-connection-ip') || ''
  return direct.trim() || 'unknown'
}

// ---------- config ----------

export function readConfig(env = process.env) {
  const siteUrl = (env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, '')
  const num = (v, d) => {
    const n = Number.parseInt(v ?? '', 10)
    return Number.isFinite(n) && n >= 0 ? n : d
  }
  return {
    resendApiKey: env.RESEND_API_KEY || '',
    signingSecret: env.NEWSLETTER_SIGNING_SECRET || '',
    segmentId: env.RESEND_SEGMENT_ID || '',
    siteUrl,
    from: env.NEWSLETTER_FROM || DEFAULT_FROM,
    replyTo: env.NEWSLETTER_REPLY_TO || DEFAULT_REPLY_TO,
    businessName: env.NEWSLETTER_BUSINESS_NAME || '{{BUSINESS_NAME}}',
    postalAddress: env.NEWSLETTER_POSTAL_ADDRESS || '{{POSTAL_ADDRESS}}',
    ipHourlyLimit: num(env.NEWSLETTER_IP_HOURLY_LIMIT, DEFAULTS.ipHourlyLimit),
    emailCooldownSeconds: num(env.NEWSLETTER_EMAIL_COOLDOWN_SECONDS, DEFAULTS.emailCooldownSeconds),
    emailDailyLimit: num(env.NEWSLETTER_EMAIL_DAILY_LIMIT, DEFAULTS.emailDailyLimit),
    dailyEmailBudget: num(env.NEWSLETTER_DAILY_EMAIL_BUDGET, DEFAULTS.dailyEmailBudget),
  }
}

export function missingConfig(cfg) {
  const missing = []
  if (!cfg.resendApiKey) missing.push('RESEND_API_KEY')
  if (!cfg.signingSecret || cfg.signingSecret.length < 32) missing.push('NEWSLETTER_SIGNING_SECRET')
  if (!cfg.segmentId) missing.push('RESEND_SEGMENT_ID')
  return missing
}

// ---------- request parsing ----------

export async function readForm(req) {
  const type = (req.headers.get('content-type') || '').toLowerCase()
  const out = {}
  try {
    if (type.includes('application/json')) {
      const body = await req.json()
      if (body && typeof body === 'object') {
        for (const [k, v] of Object.entries(body)) out[k] = typeof v === 'string' ? v : v == null ? '' : String(v)
      }
    } else {
      const text = await req.text()
      if (text.length > 8192) return { tooLarge: true }
      for (const [k, v] of new URLSearchParams(text)) out[k] = v
    }
  } catch {
    return { bad: true }
  }
  return out
}

export function wantsJson(req) {
  const accept = (req.headers.get('accept') || '').toLowerCase()
  const type = (req.headers.get('content-type') || '').toLowerCase()
  return accept.includes('application/json') && !type.includes('application/x-www-form-urlencoded')
}

// ---------- responses ----------

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
}

export function redirect(location, status = 303) {
  return new Response(null, { status, headers: { ...BASE_HEADERS, location } })
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8' },
  })
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// ---------- Resend API ----------

async function resendRequest(cfg, method, path, body, fetchImpl = globalThis.fetch, extraHeaders = {}) {
  const res = await fetchImpl(`${RESEND_API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${cfg.resendApiKey}`,
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined,
  })
  let payload = null
  try {
    payload = await res.json()
  } catch {
    payload = null
  }
  return { status: res.status, ok: res.ok, payload }
}

const contactPath = (email) => `/contacts/${encodeURIComponent(email)}`

// Returns { found: true, contact } | { found: false } | { error, status }
export async function getContact(cfg, email, fetchImpl) {
  const r = await resendRequest(cfg, 'GET', contactPath(email), undefined, fetchImpl)
  if (r.status === 404) return { found: false }
  if (!r.ok || !r.payload) return { error: 'get_failed', status: r.status }
  return { found: true, contact: r.payload }
}

// Creates a new contact as globally unsubscribed (pending confirmation).
// No segment is attached: segment membership is what marks "confirmed".
export async function createPendingContact(cfg, email, fetchImpl) {
  const r = await resendRequest(cfg, 'POST', '/contacts', { email, unsubscribed: true }, fetchImpl)
  if (r.ok) return { ok: true, id: r.payload?.id }
  // Lost a race with a parallel submit for the same address: treat as existing.
  const again = await getContact(cfg, email, fetchImpl)
  if (again.found) return { ok: true, existed: true }
  return { ok: false, status: r.status }
}

export async function setUnsubscribed(cfg, email, unsubscribed, fetchImpl) {
  const r = await resendRequest(cfg, 'PATCH', contactPath(email), { unsubscribed }, fetchImpl)
  return { ok: r.ok, status: r.status }
}

export async function getContactSegmentIds(cfg, email, fetchImpl) {
  const r = await resendRequest(cfg, 'GET', `${contactPath(email)}/segments`, undefined, fetchImpl)
  if (r.status === 404) return { ok: true, ids: [] }
  if (!r.ok) return { ok: false, status: r.status }
  const list = Array.isArray(r.payload?.data) ? r.payload.data : Array.isArray(r.payload) ? r.payload : []
  return { ok: true, ids: list.map((s) => s?.id).filter(Boolean) }
}

export async function addContactToSegment(cfg, email, segmentId, fetchImpl) {
  const r = await resendRequest(
    cfg,
    'POST',
    `${contactPath(email)}/segments/${encodeURIComponent(segmentId)}`,
    undefined,
    fetchImpl,
  )
  if (r.ok) return { ok: true }
  // If the contact is already in the segment, Resend may answer with an error.
  // Re-check membership before reporting failure.
  const segs = await getContactSegmentIds(cfg, email, fetchImpl)
  if (segs.ok && segs.ids.includes(segmentId)) return { ok: true, already: true }
  return { ok: false, status: r.status }
}

export async function sendEmail(cfg, { to, subject, html, text, idempotencyKey }, fetchImpl) {
  const r = await resendRequest(
    cfg,
    'POST',
    '/emails',
    { from: cfg.from, to: [to], reply_to: cfg.replyTo, subject, html, text },
    fetchImpl,
    idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
  )
  return { ok: r.ok && !!r.payload?.id, status: r.status, id: r.payload?.id }
}

// ---------- rate limiting / dedupe (Netlify Blobs) ----------
//
// Keys (store "handoff-newsletter"):
//   ip/<iphash>/<hour>            count of submits from one IP in the hour
//   email/<emailkey>              { lastSentAt, day, dayCount }  confirmation sends per address
//   budget/<utc-day>              confirmation emails sent today (protects the 100/day cap)
//
// Blobs is last-write-wins, so two parallel requests can undercount. That is
// acceptable for a light limiter. A store failure fails OPEN so a Blobs outage
// does not break signups; the budget is a guard, not a billing control.

async function readJson(store, key) {
  try {
    return (await store.get(key, { type: 'json', consistency: 'strong' })) ?? null
  } catch {
    return null
  }
}

async function writeJson(store, key, value) {
  try {
    await store.setJSON(key, value)
    return true
  } catch {
    return false
  }
}

export function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10)
}

export async function checkIpLimit(store, ip, { now = Date.now(), limit }) {
  if (!store || limit <= 0) return { allowed: true }
  const hour = Math.floor(now / 3_600_000)
  const key = `ip/${hashIp(ip)}/${hour}`
  const cur = (await readJson(store, key)) || { count: 0 }
  if (cur.count >= limit) return { allowed: false }
  await writeJson(store, key, { count: cur.count + 1 })
  return { allowed: true }
}

// Decides whether to send a confirmation email to this address now.
export async function checkEmailDedupe(store, eKey, { now = Date.now(), cooldownSeconds, dailyLimit }) {
  if (!store) return { send: true }
  const cur = await readJson(store, `email/${eKey}`)
  if (!cur) return { send: true }
  if (cur.lastSentAt && now - cur.lastSentAt < cooldownSeconds * 1000) return { send: false, reason: 'cooldown' }
  if (cur.day === utcDay(now) && cur.dayCount >= dailyLimit) return { send: false, reason: 'daily_limit' }
  return { send: true }
}

export async function recordEmailSent(store, eKey, { now = Date.now() }) {
  if (!store) return
  const day = utcDay(now)
  const cur = (await readJson(store, `email/${eKey}`)) || {}
  const dayCount = cur.day === day ? (cur.dayCount || 0) + 1 : 1
  await writeJson(store, `email/${eKey}`, { lastSentAt: now, day, dayCount })
}

export async function checkDailyBudget(store, { now = Date.now(), budget }) {
  if (!store || budget <= 0) return { allowed: true }
  const cur = (await readJson(store, `budget/${utcDay(now)}`)) || { count: 0 }
  return { allowed: cur.count < budget }
}

export async function recordBudgetUse(store, { now = Date.now() }) {
  if (!store) return
  const key = `budget/${utcDay(now)}`
  const cur = (await readJson(store, key)) || { count: 0 }
  await writeJson(store, key, { count: cur.count + 1 })
}

// ---------- confirmation email ----------

export function buildConfirmEmail(cfg, { email, confirmUrl, ttlHours = 48 }) {
  const subject = 'Confirm your subscription to The Handoff'
  const footerText = `${cfg.businessName}\n${cfg.postalAddress}`
  const text = `Hi,

Please confirm that you want to receive The Handoff, a weekly newsletter about AI coding agents from the team behind Leftoff.

Confirm your subscription:
${confirmUrl}

This link expires in ${ttlHours} hours. If you didn't sign up, ignore this email and you won't be added.

${footerText}
`
  const safeUrl = escapeHtml(confirmUrl)
  const html = `<!doctype html>
<html lang="en"><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
<p>Hi,</p>
<p>Please confirm that you want to receive <strong>The Handoff</strong>, a weekly newsletter about AI coding agents from the team behind Leftoff.</p>
<p><a href="${safeUrl}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 18px;border-radius:6px">Confirm my subscription</a></p>
<p style="font-size:14px;color:#444">Or paste this link into your browser:<br><a href="${safeUrl}">${safeUrl}</a></p>
<p style="font-size:14px;color:#444">This link expires in ${ttlHours} hours. If you didn't sign up, ignore this email and you won't be added.</p>
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
<p style="font-size:12px;color:#666">${escapeHtml(cfg.businessName)}<br>${escapeHtml(cfg.postalAddress)}</p>
</body></html>`
  return { subject, html, text, to: email }
}
