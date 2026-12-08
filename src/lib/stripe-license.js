// Stripe checkout to license key. No network: callers pass the raw body, headers and a store.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { deriveId, signLicense } from './pro-core.js'
import {
  claimFoundingSlot,
  foundingCapEnabled,
  foundingForceClosed,
  foundingOffset,
  logFoundingRefund,
  releaseFoundingSlot,
} from './founding-cap.js'
import { handleTeamStripeEvent, TEAM_EVENTS, teamEnabled } from './team-core.js'
import { maybeSendTeamWelcome, sendFoundingWelcome } from './welcome.js'
import {
  PRO_SUB_MONTH_CENTS,
  PRO_SUB_YEAR_CENTS,
  fulfillProSubscription,
  handleProSubscriptionEvent,
  isProSubCheckout,
  isProSubscriptionEvent,
  revokeProSubscriptionsForCustomer,
} from './pro-subscription.js'
import { withRateLimit } from './rate-limit.js'

// Payment Link for "Leftoff Pro: Founding Member" (live mode, account SL AUTOMATION AI LLC).
export const DEFAULT_PAYMENT_LINK_IDS = ['plink_1UiyiS0y1cLVuPKMtbgxfnaf']
export const FOUNDING_MEMBER_PRICE_CENTS = 4900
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

function isTeamEvent(event) {
  if (TEAM_EVENTS.has(event?.type)) return true
  const session = event?.data?.object
  return (event?.type === 'checkout.session.completed' || event?.type === 'checkout.session.async_payment_succeeded')
    && session?.mode === 'subscription'
    && session?.metadata?.kind === 'team'
}

async function licenseIdForPayment(store, paymentIntent) {
  const index = await getJSON(store, paymentIntentKey(paymentIntent))
  return index?.licenseId || null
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

const PRO_SUB_CHARGE_AMOUNTS = new Set([PRO_SUB_MONTH_CENTS, PRO_SUB_YEAR_CENTS])

// A refund or dispute whose payment is not a Founding payment may be a Pro subscription charge.
// Those are found by customer. Only charges of the Pro monthly or yearly amount count.
async function proSubFallback(store, result, object, { reason, event, now }) {
  let body
  try {
    body = await result.clone().json()
  } catch {
    return null
  }
  if (body.revoked || body.duplicate) return null
  if (!PRO_SUB_CHARGE_AMOUNTS.has(Number(object?.amount))) return null
  const revoked = await revokeProSubscriptionsForCustomer(store, object?.customer, { reason, event, now })
  if (!revoked.length) return null
  return json({ received: true, revoked: true, reason, plan: 'pro', count: revoked.length })
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

// Stripe TEST-mode events are accepted only when BOTH of these are configured, and never in production:
//   STRIPE_TEST_WEBHOOK_SECRET   the whsec_ of a test-mode endpoint (or `stripe listen`)
//   LEFTOFF_TEST_LICENSE_SECRET  a signing secret for test keys, which must differ from LEFTOFF_LICENSE_SECRET
// Test events are verified with the test webhook secret and must say livemode=false. Keys they mint are
// signed with the test license secret, so they do not work against a server that uses the real one.
// They never send email, never touch the Founding ledger, and never earn a Founding key.
export function testModeConfig(env = process.env) {
  const webhookSecret = String(env.STRIPE_TEST_WEBHOOK_SECRET || '')
  const licenseSecret = String(env.LEFTOFF_TEST_LICENSE_SECRET || '')
  if (!webhookSecret || !licenseSecret) return null
  if (licenseSecret === String(env.LEFTOFF_LICENSE_SECRET || '')) return null
  if (webhookSecret === String(env.STRIPE_WEBHOOK_SECRET || '')) return null
  if (env.CONTEXT === 'production') return null
  return { webhookSecret, licenseSecret }
}

// Returns a Response. Never logs or echoes the license key.
export async function handleStripeWebhook(req, { store, webhookSecret, licenseSecret, paymentLinks, now = Date.now(), env = process.env, log = console.error, fetchImpl } = {}) {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const testMode = testModeConfig(env)
  if (!(webhookSecret && licenseSecret) && !testMode) return json({ error: 'server_unconfigured' }, 500)

  const rawBody = await req.text()
  const signature = req.headers.get('stripe-signature')
  const liveSigned = Boolean(webhookSecret && licenseSecret) && verifyStripeSignature(rawBody, signature, webhookSecret, { now })
  const testSigned = !liveSigned && Boolean(testMode) && verifyStripeSignature(rawBody, signature, testMode.webhookSecret, { now })
  if (!liveSigned && !testSigned) return json({ error: 'signature' }, 400)

  let event
  try {
    event = JSON.parse(rawBody)
  } catch {
    return json({ error: 'json' }, 400)
  }

  if (testSigned) {
    // Signed with the test secret: must be a test-mode event, handled with the test license secret and no email.
    if (event?.livemode !== false) return json({ received: true, ignored: 'livemode' })
    return handleVerifiedEvent(event, {
      store,
      licenseSecret: testMode.licenseSecret,
      paymentLinks,
      now,
      env: { ...env, RESEND_API_KEY: undefined, FOUNDING_CAP: undefined },
      log,
      fetchImpl,
      testEvent: true,
    })
  }

  // Test-mode events are signed with a different secret in a correct setup.
  // Reject them anyway so a test secret installed on production cannot mint or revoke keys.
  if (event?.livemode !== true) return json({ received: true, ignored: 'livemode' })
  return handleVerifiedEvent(event, { store, licenseSecret, paymentLinks, now, env, log, fetchImpl, testEvent: false })
}

async function handleVerifiedEvent(event, { store, licenseSecret, paymentLinks, now, env, log, fetchImpl, testEvent }) {
  // Pro monthly / yearly subscriptions. Checked before Team, which shares the subscription events.
  if (isProSubCheckout(event, env)) {
    const result = await fulfillProSubscription(store, event.data.object, { licenseSecret, now })
    if (result.record && !result.duplicate) {
      await sendFoundingWelcome({ store, record: result.record, recordKey: result.recordKey, env, fetchImpl, log })
    } else if (result.record && result.duplicate && !result.record.welcomeEmailId && env.RESEND_API_KEY) {
      let revoked = true
      try {
        revoked = await isLicenseRevoked(store, result.record.licenseId)
      } catch {
        revoked = true
      }
      if (!revoked) await sendFoundingWelcome({ store, record: result.record, recordKey: result.recordKey, env, fetchImpl, log })
    }
    return result.response
  }
  if (await isProSubscriptionEvent(store, event)) {
    return handleProSubscriptionEvent(store, event, { now })
  }

  if (isTeamEvent(event)) {
    if (!teamEnabled(env)) return json({ received: true, ignored: 'team_disabled' })
    const result = await handleTeamStripeEvent(store, event, { secret: licenseSecret, now })
    // Mail never decides the response. The Team welcome is best effort and sends once per subscription.
    await maybeSendTeamWelcome({ store, event, result, env, fetchImpl, log })
    return json(result)
  }

  if (REVOKE_EVENTS.has(event?.type)) {
    const object = event.data?.object
    if (event.type === 'charge.refunded') {
      // Partial refunds keep the license. Only a full refund revokes.
      if (!isFullyRefunded(object)) return json({ received: true, ignored: 'partial_refund' })
    const result = await revokeForPaymentIntent(store, {
      paymentIntent: object?.payment_intent,
      chargeId: object?.id,
      reason: 'refunded',
      event,
      now,
    })
    if (foundingCapEnabled(env)) await releaseFoundingSlot(store, await licenseIdForPayment(store, object?.payment_intent))
    return (await proSubFallback(store, result, object, { reason: 'refunded', event, now })) || result
  }
  const disputeResult = await revokeForPaymentIntent(store, {
      paymentIntent: object?.payment_intent,
      chargeId: typeof object?.charge === 'string' ? object.charge : null,
    reason: 'disputed',
    event,
    now,
  })
  if (foundingCapEnabled(env)) await releaseFoundingSlot(store, await licenseIdForPayment(store, object?.payment_intent))
  return (await proSubFallback(store, disputeResult, object, { reason: 'disputed', event, now })) || disputeResult
}

  if (!FULFILL_EVENTS.has(event?.type)) return json({ received: true, ignored: event?.type || 'unknown' })

  const session = event.data?.object
  if (!session || typeof session.id !== 'string' || !SESSION_ID_PATTERN.test(session.id)) {
    return json({ received: true, ignored: 'session' })
  }
  if (testEvent) return json({ received: true, ignored: 'test_payment' })
  if (session.mode !== 'payment') return json({ received: true, ignored: 'mode' })
  // The account sells other things too. Only the Founding Member link earns a key.
  const links = paymentLinks || allowedPaymentLinks()
  if (!links.includes(session.payment_link)) return json({ received: true, ignored: 'payment_link' })
  // "no_payment_required" is a 100% promotion code, which is a deliberate comp.
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    return json({ received: true, ignored: 'unpaid' })
  }
  // A discounted Payment Link checkout is still "paid". Only the full price mints a key.
  // no_payment_required is the explicit 100% comp path.
  if (session.payment_status === 'paid' && session.amount_total !== FOUNDING_MEMBER_PRICE_CENTS) {
    return json({ received: true, ignored: 'amount' })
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
    // A retry may resend a welcome that failed earlier, but never for a revoked license.
    if (!existing.welcomeEmailId && env.RESEND_API_KEY) {
      let revoked = true
      try {
        revoked = await isLicenseRevoked(store, existing.licenseId)
      } catch {
        revoked = true
      }
      if (!revoked) await sendFoundingWelcome({ store, record: existing, recordKey, env, fetchImpl, log })
    }
    return json({ received: true, issued: false, duplicate: true })
  }

  // The license id is derived from the session id, so a retry that races the first delivery mints
  // the same license, not a second one. The license does not contain the sync encryption key.
  const licenseId = deriveId(licenseSecret, `license:${session.id}`)
  if (foundingCapEnabled(env)) {
    if (foundingForceClosed(env)) {
      logFoundingRefund(session.id, 'founding_closed', log)
      return json({ received: true, issued: false, refund: true, reason: 'founding_closed' })
    }
    const claim = await claimFoundingSlot(store, {
      licenseId,
      sessionId: session.id,
      offset: foundingOffset(env),
    })
    if (!claim.ok) {
      logFoundingRefund(session.id, 'founding_cap', log)
      return json({ received: true, issued: false, refund: true, reason: 'founding_cap' })
    }
  }
  const key = signLicense({
    id: licenseId,
    plan: 'pro',
    iat: Number.isFinite(session.created) ? session.created : Math.floor(now / 1000),
    src: 'stripe',
  }, licenseSecret)
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : null
  // Write the index first. If the record write fails, Stripe retries and the index is simply rewritten.
  if (paymentIntent) await store.setJSON(paymentIntentKey(paymentIntent), { licenseId, sessionId: session.id })
  const record = {
    key,
    licenseId,
    sessionId: session.id,
    paymentIntent,
    customer: typeof session.customer === 'string' ? session.customer : null,
    email: session.customer_details?.email || session.customer_email || null,
    amountTotal: Number.isFinite(session.amount_total) ? session.amount_total : null,
    createdAt: new Date(now).toISOString(),
  }
  await store.setJSON(recordKey, record)
  // The license is written. The welcome email is best effort and must never fail the webhook.
  await sendFoundingWelcome({ store, record, recordKey, env, fetchImpl, log })
  return json({ received: true, issued: true })
}

// GET /api/pro/key?session_id=cs_... Possession of the unguessable session id is the credential.
export async function handleProKey(req, { store, now = Date.now(), rate, ip } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'method' }, 405)
  return withRateLimit(req, store, { bucket: 'pro-key', now, ip, ...rate }, async () => {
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
  })
}
