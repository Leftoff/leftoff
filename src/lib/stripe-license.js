// Stripe checkout to license key. No network: callers pass the raw body, headers and a store.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { signLicense } from './pro-core.js'

// Payment Link for "Leftoff Pro: Founding Member" (live mode, account SL AUTOMATION AI LLC).
export const DEFAULT_PAYMENT_LINK_IDS = ['plink_1UiyiS0y1cLVuPKMtbgxfnaf']
export const SIGNATURE_TOLERANCE_SECONDS = 300
export const SESSION_ID_PATTERN = /^cs_(live|test)_[A-Za-z0-9]{10,200}$/

export function licenseRecordKey(sessionId) {
  return `license/${sessionId}`
}

// Index so refund and dispute events (which carry a payment_intent, not a session) can find the license.
export function paymentIntentKey(paymentIntent) {
  return `pi/${paymentIntent}`
}

// One strongly consistent record per revoked license id.
export function revokedKey(licenseId) {
  return `revoked/${licenseId}`
}

export const PAYMENT_INTENT_PATTERN = /^pi_[A-Za-z0-9_]{6,200}$/
export const LICENSE_ID_PATTERN = /^[0-9a-f-]{36}$/i

export async function readRevocation(store, licenseId) {
  if (typeof licenseId !== 'string' || !LICENSE_ID_PATTERN.test(licenseId)) return null
  return (await store.get(revokedKey(licenseId), { type: 'json', consistency: 'strong' })) || null
}

export async function isLicenseRevoked(store, licenseId) {
  return Boolean(await readRevocation(store, licenseId))
}

function safeEqualHex(left, right) {
  const a = Buffer.from(String(left), 'utf8')
  const b = Buffer.from(String(right), 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// Verifies a Stripe-Signature header ("t=...,v1=...,v1=...") over `${t}.${rawBody}`.
// rawBody must be the exact bytes Stripe sent, as a string.
export function verifyStripeSignature(rawBody, header, secret, { now = Date.now(), tolerance = SIGNATURE_TOLERANCE_SECONDS } = {}) {
  if (!secret || !header || typeof rawBody !== 'string') return false
  let timestamp = null
  const signatures = []
  for (const part of String(header).split(',')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (name === 't') timestamp = value
    if (name === 'v1' && value) signatures.push(value)
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > tolerance) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')
  return signatures.some((candidate) => safeEqualHex(candidate, expected))
}

export function allowedPaymentLinks(env = process.env) {
  const extra = String(env.LEFTOFF_PAYMENT_LINK_IDS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  return extra.length ? extra : DEFAULT_PAYMENT_LINK_IDS
}

const FULFILL_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])
const REVOKE_EVENTS = new Set(['charge.refunded', 'charge.dispute.created'])

// A charge is fully refunded when Stripe says so, or when the refunded amount covers the charge.
export function isFullyRefunded(charge) {
  if (!charge) return false
  if (charge.refunded === true) return true
  return Number.isFinite(charge.amount) && charge.amount > 0 && Number(charge.amount_refunded) >= charge.amount
}

async function getJSON(store, key) {
  try {
    return await store.get(key, { type: 'json', consistency: 'strong' })
  } catch {
    return null
  }
}

async function revokeForPaymentIntent(store, { paymentIntent, reason, event, chargeId, now }) {
  if (typeof paymentIntent !== 'string' || !PAYMENT_INTENT_PATTERN.test(paymentIntent)) {
    return json({ received: true, ignored: 'payment_intent' })
  }
  // Strict reads: if Blobs is down these throw, the function answers 500, and Stripe retries.
  const index = await store.get(paymentIntentKey(paymentIntent), { type: 'json', consistency: 'strong' })
  if (!index?.licenseId) return json({ received: true, ignored: 'unknown_payment_intent' })
  if (await store.get(revokedKey(index.licenseId), { type: 'json', consistency: 'strong' })) {
    return json({ received: true, revoked: false, duplicate: true })
  }
  await store.setJSON(revokedKey(index.licenseId), {
    licenseId: index.licenseId,
    sessionId: index.sessionId || null,
    paymentIntent,
    chargeId: chargeId || null,
    reason,
    eventId: typeof event?.id === 'string' ? event.id : null,
    revokedAt: new Date(now).toISOString(),
  })
  return json({ received: true, revoked: true, reason })
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

// Returns a Response. Never logs or echoes the license key.
export async function handleStripeWebhook(req, { store, webhookSecret, licenseSecret, paymentLinks, now = Date.now() } = {}) {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  if (!webhookSecret || !licenseSecret) return json({ error: 'server_unconfigured' }, 500)

  const rawBody = await req.text()
  if (!verifyStripeSignature(rawBody, req.headers.get('stripe-signature'), webhookSecret, { now })) {
    return json({ error: 'signature' }, 400)
  }

  let event
  try {
    event = JSON.parse(rawBody)
  } catch {
    return json({ error: 'json' }, 400)
  }

  if (REVOKE_EVENTS.has(event?.type)) {
    const object = event.data?.object
    if (event.type === 'charge.refunded') {
      // Partial refunds keep the license. Only a full refund revokes.
      if (!isFullyRefunded(object)) return json({ received: true, ignored: 'partial_refund' })
      return revokeForPaymentIntent(store, {
        paymentIntent: object?.payment_intent,
        chargeId: object?.id,
        reason: 'refunded',
        event,
        now,
      })
    }
    return revokeForPaymentIntent(store, {
      paymentIntent: object?.payment_intent,
      chargeId: typeof object?.charge === 'string' ? object.charge : null,
      reason: 'disputed',
      event,
      now,
    })
  }

  if (!FULFILL_EVENTS.has(event?.type)) return json({ received: true, ignored: event?.type || 'unknown' })

  const session = event.data?.object
  if (!session || typeof session.id !== 'string' || !SESSION_ID_PATTERN.test(session.id)) {
    return json({ received: true, ignored: 'session' })
  }
  if (session.mode !== 'payment') return json({ received: true, ignored: 'mode' })
  // The account sells other things too. Only the Founding Member link earns a key.
  const links = paymentLinks || allowedPaymentLinks()
  if (!links.includes(session.payment_link)) return json({ received: true, ignored: 'payment_link' })
  // "no_payment_required" is a 100% promotion code, which is a deliberate comp.
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    return json({ received: true, ignored: 'unpaid' })
  }

  const recordKey = licenseRecordKey(session.id)
  let existing = null
  try {
    existing = await store.get(recordKey, { type: 'json', consistency: 'strong' })
  } catch {
    existing = null
  }
  if (existing?.key) {
    // Heal the payment_intent index for licenses issued before it existed.
    if (existing.paymentIntent && existing.licenseId && !(await getJSON(store, paymentIntentKey(existing.paymentIntent)))) {
      await store.setJSON(paymentIntentKey(existing.paymentIntent), { licenseId: existing.licenseId, sessionId: session.id })
    }
    return json({ received: true, issued: false, duplicate: true })
  }

  const licenseId = randomUUID()
  const key = signLicense({
    id: licenseId,
    plan: 'pro',
    iat: Math.floor(now / 1000),
    src: 'stripe',
  }, licenseSecret)
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : null
  // Write the index first. If the record write fails, Stripe retries and the index is simply rewritten.
  if (paymentIntent) await store.setJSON(paymentIntentKey(paymentIntent), { licenseId, sessionId: session.id })
  await store.setJSON(recordKey, {
    key,
    licenseId,
    sessionId: session.id,
    paymentIntent,
    customer: typeof session.customer === 'string' ? session.customer : null,
    email: session.customer_details?.email || session.customer_email || null,
    amountTotal: Number.isFinite(session.amount_total) ? session.amount_total : null,
    createdAt: new Date(now).toISOString(),
  })
  return json({ received: true, issued: true })
}

// GET /api/pro/key?session_id=cs_... Possession of the unguessable session id is the credential.
export async function handleProKey(req, { store } = {}) {
  if (req.method !== 'GET') return json({ error: 'method' }, 405)
  const sessionId = new URL(req.url).searchParams.get('session_id') || ''
  if (!SESSION_ID_PATTERN.test(sessionId)) return json({ error: 'session_id' }, 400)
  let record = null
  try {
    record = await store.get(licenseRecordKey(sessionId), { type: 'json', consistency: 'strong' })
  } catch {
    record = null
  }
  if (!record?.key) return json({ status: 'pending' }, 202)
  try {
    if (await isLicenseRevoked(store, record.licenseId)) return json({ status: 'revoked' }, 403)
  } catch {
    // Fail closed: never show a key we could not check.
    return json({ status: 'unavailable' }, 503)
  }
  return json({ status: 'ready', key: record.key })
}
