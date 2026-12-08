// Pro monthly / yearly: a Stripe subscription that earns the same Pro license as the lifetime
// Founding Member key. No network: the webhook passes verified events and a store.
//
// Records in the leftoff-licenses store:
//   license/<checkout session id>  the key, shown by /api/pro/key on the thanks page
//   prosub/<subscription id>       { licenseId, sessionId, customer }
//   prosub-cust/<customer id>      { licenseIds: [...] } so a refund or dispute can find the key
//   revoked/<license id>           the existing revocation record that /api/sync checks
//
// A subscription mints its key once, on checkout. Cancellation (customer.subscription.deleted),
// an unpaid lapse (status unpaid, canceled, or incomplete_expired), a full refund, or a dispute
// writes revoked/<license id>. past_due keeps working while Stripe retries the card. If a lapsed
// subscription is paid and becomes active again, the lapse revocation is lifted.
import { deriveId, signLicense } from './pro-core.js'

export const PRO_SUB_KIND = 'pro_sub'
export const PRO_SUB_MONTH_CENTS = 600
export const PRO_SUB_YEAR_CENTS = 6000
const PRO_SUB_AMOUNTS = new Set([PRO_SUB_MONTH_CENTS, PRO_SUB_YEAR_CENTS])
const LAPSED_STATUSES = new Set(['unpaid', 'canceled', 'incomplete_expired'])
const ACTIVE_STATUSES = new Set(['active', 'trialing'])
const CHECKOUT_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{6,200}$/
const CUSTOMER_ID = /^cus_[A-Za-z0-9]{6,200}$/

export function proSubKey(subscriptionId) {
  return `prosub/${subscriptionId}`
}

export function proSubCustomerKey(customerId) {
  return `prosub-cust/${customerId}`
}

// Payment Link ids for Pro monthly and yearly. Empty means the tier is off and nothing here runs.
export function proSubPaymentLinks(env = process.env) {
  return String(env.LEFTOFF_PRO_SUB_LINK_IDS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

async function read(store, key) {
  return store.get(key, { type: 'json', consistency: 'strong' })
}

function subscriptionIdOf(object) {
  if (!object) return null
  const direct = typeof object.subscription === 'string' ? object.subscription : object.subscription?.id
  const nested = object.parent?.subscription_details?.subscription
  const id = direct || (typeof nested === 'string' ? nested : null)
  return typeof id === 'string' && SUBSCRIPTION_ID.test(id) ? id : null
}

function intervalOf(session) {
  if (session?.metadata?.interval === 'year' || session?.amount_total === PRO_SUB_YEAR_CENTS) return 'year'
  return 'month'
}

export function isProSubCheckout(event, env = process.env) {
  if (!CHECKOUT_EVENTS.has(event?.type)) return false
  const session = event.data?.object
  if (session?.mode !== 'subscription') return false
  if (session.metadata?.kind === 'team') return false
  return proSubPaymentLinks(env).includes(session.payment_link)
}

export async function isProSubscriptionEvent(store, event) {
  const type = event?.type
  if (!type) return false
  if (type.startsWith('customer.subscription.')) {
    const id = event.data?.object?.id
    if (typeof id !== 'string' || !SUBSCRIPTION_ID.test(id)) return false
    return Boolean(await read(store, proSubKey(id)))
  }
  if (type === 'invoice.payment_failed') {
    const id = subscriptionIdOf(event.data?.object)
    return Boolean(id && (await read(store, proSubKey(id))))
  }
  return false
}

export async function revokeLicense(store, licenseId, { reason, event, subscription = null, now = Date.now() }) {
  const key = `revoked/${licenseId}`
  if (await read(store, key)) return false
  await store.setJSON(key, {
    licenseId,
    subscription,
    reason,
    eventId: typeof event?.id === 'string' ? event.id : null,
    revokedAt: new Date(now).toISOString(),
  })
  return true
}

async function liftLapse(store, licenseId) {
  const key = `revoked/${licenseId}`
  const existing = await read(store, key)
  if (existing?.reason !== 'subscription_lapsed') return false
  if (typeof store.delete === 'function') await store.delete(key)
  else await store.setJSON(key, null)
  return true
}

// checkout.session.completed for a Pro monthly or yearly Payment Link.
export async function fulfillProSubscription(store, session, { licenseSecret, now = Date.now() }) {
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
    return { response: json({ received: true, ignored: 'unpaid' }) }
  }
  if (session.payment_status === 'paid' && !PRO_SUB_AMOUNTS.has(session.amount_total)) {
    return { response: json({ received: true, ignored: 'amount' }) }
  }
  const subscriptionId = subscriptionIdOf(session)
  if (!subscriptionId) return { response: json({ received: true, ignored: 'subscription' }) }

  const recordKey = `license/${session.id}`
  const existing = await read(store, recordKey).catch(() => null)
  if (existing?.key) return { response: json({ received: true, issued: false, duplicate: true }), record: existing, recordKey, duplicate: true }

  // Derived from the subscription, so a retried or duplicate event mints the same license.
  const licenseId = deriveId(licenseSecret, `license:sub:${subscriptionId}`)
  const key = signLicense({
    id: licenseId,
    plan: 'pro',
    iat: Number.isFinite(session.created) ? session.created : Math.floor(now / 1000),
    src: 'stripe-sub',
  }, licenseSecret)
  const customer = typeof session.customer === 'string' && CUSTOMER_ID.test(session.customer) ? session.customer : null

  // Indexes first, so a failed record write is simply retried by Stripe.
  await store.setJSON(proSubKey(subscriptionId), { licenseId, sessionId: session.id, customer })
  if (customer) {
    const prior = (await read(store, proSubCustomerKey(customer)).catch(() => null)) || {}
    const ids = new Set(Array.isArray(prior.licenseIds) ? prior.licenseIds : [])
    ids.add(licenseId)
    await store.setJSON(proSubCustomerKey(customer), { licenseIds: [...ids] })
  }
  const record = {
    key,
    licenseId,
    sessionId: session.id,
    kind: PRO_SUB_KIND,
    interval: intervalOf(session),
    subscription: subscriptionId,
    paymentIntent: null,
    customer,
    email: session.customer_details?.email || session.customer_email || null,
    amountTotal: Number.isFinite(session.amount_total) ? session.amount_total : null,
    createdAt: new Date(now).toISOString(),
  }
  await store.setJSON(recordKey, record)
  return { response: json({ received: true, issued: true, plan: 'pro', kind: PRO_SUB_KIND }), record, recordKey }
}

// customer.subscription.* and invoice.payment_failed for a known Pro subscription.
export async function handleProSubscriptionEvent(store, event, { now = Date.now() } = {}) {
  const type = event.type
  const object = event.data?.object
  if (type === 'invoice.payment_failed') {
    // Stripe retries the card. The key keeps working until the subscription lapses or is canceled.
    return json({ received: true, plan: 'pro', status: 'past_due' })
  }
  const index = await read(store, proSubKey(object.id))
  if (!index?.licenseId) return json({ received: true, ignored: 'unknown_subscription' })
  if (type === 'customer.subscription.deleted') {
    const revoked = await revokeLicense(store, index.licenseId, { reason: 'subscription_canceled', event, subscription: object.id, now })
    return json({ received: true, plan: 'pro', revoked, reason: 'subscription_canceled' })
  }
  if (type === 'customer.subscription.updated') {
    if (LAPSED_STATUSES.has(object.status)) {
      const reason = object.status === 'canceled' ? 'subscription_canceled' : 'subscription_lapsed'
      const revoked = await revokeLicense(store, index.licenseId, { reason, event, subscription: object.id, now })
      return json({ received: true, plan: 'pro', revoked, reason })
    }
    if (ACTIVE_STATUSES.has(object.status)) {
      const restored = await liftLapse(store, index.licenseId)
      return json({ received: true, plan: 'pro', status: object.status, restored })
    }
    return json({ received: true, plan: 'pro', status: object.status || 'unknown' })
  }
  return json({ received: true, plan: 'pro', ignored: type })
}

// A full refund or a dispute on a subscription charge. Charges on subscriptions carry the customer,
// and the payment_intent index only covers one-time Founding payments.
export async function revokeProSubscriptionsForCustomer(store, customerId, { reason, event, now = Date.now() }) {
  if (typeof customerId !== 'string' || !CUSTOMER_ID.test(customerId)) return []
  const entry = await read(store, proSubCustomerKey(customerId))
  const ids = Array.isArray(entry?.licenseIds) ? entry.licenseIds : []
  const revoked = []
  for (const licenseId of ids) {
    if (await revokeLicense(store, licenseId, { reason, event, now })) revoked.push(licenseId)
  }
  return revoked
}
