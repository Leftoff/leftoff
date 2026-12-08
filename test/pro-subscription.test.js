import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { handleProKey, handleStripeWebhook } from '../src/lib/stripe-license.js'
import { parseClientKey, verifyLicense } from '../src/lib/pro-core.js'
import { proSubWelcomeEmail } from '../src/lib/email.js'

const WEBHOOK_SECRET = ['whsec', 'prosub_test'].join('_')
const LICENSE_SECRET = 'prosub-license-secret'
const MONTH_LINK = 'plink_promonth000000000001'
const YEAR_LINK = 'plink_proyear0000000000001'
const SESSION = 'cs_live_promonthly0000000000000001'
const SUB = 'sub_promonthly000001'
const CUS = 'cus_promonthly000001'
const PROJECT = '11111111-2222-4333-8444-555555555555'
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
const ENV = { LEFTOFF_PRO_SUB_LINK_IDS: `${MONTH_LINK},${YEAR_LINK}`, FOUNDING_CAP: '1', TEAM_ENABLED: '1' }

function memoryStore() {
  const map = new Map()
  return {
    map,
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
  }
}

function sign(body) {
  const t = Math.floor(NOW / 1000)
  return `t=${t},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')}`
}

let eventCount = 0
function deliver(store, type, object, env = ENV) {
  eventCount += 1
  const body = JSON.stringify({ id: `evt_${eventCount}`, type, livemode: true, data: { object } })
  return handleStripeWebhook(new Request('https://leftoffai.com/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': sign(body) },
    body,
  }), { store, webhookSecret: WEBHOOK_SECRET, licenseSecret: LICENSE_SECRET, now: NOW, env, log() {} })
}

function checkout(overrides = {}) {
  return {
    id: SESSION,
    object: 'checkout.session',
    mode: 'subscription',
    payment_link: MONTH_LINK,
    payment_status: 'paid',
    amount_total: 600,
    subscription: SUB,
    customer: CUS,
    customer_details: { email: 'buyer@example.test' },
    ...overrides,
  }
}

async function keyFor(store, session = SESSION) {
  const res = await handleProKey(new Request(`https://leftoffai.com/api/pro/key?session_id=${session}`), { store, now: NOW })
  return { status: res.status, body: await res.json() }
}

async function syncWith(stores, key) {
  const credential = parseClientKey(key).credential
  return handleSync(new Request(`https://leftoffai.com/api/sync?project=${PROJECT}`, {
    headers: { authorization: `Bearer ${credential}` },
  }), { store: stores.sync, licenseStore: stores.licenses, secret: LICENSE_SECRET, rateStore: null })
}

test('buy monthly, key works for sync, cancel, key is revoked', async () => {
  const stores = { sync: memoryStore(), licenses: memoryStore() }
  const bought = await deliver(stores.licenses, 'checkout.session.completed', checkout())
  assert.deepEqual(await bought.json(), { received: true, issued: true, plan: 'pro', kind: 'pro_sub' })

  const shown = await keyFor(stores.licenses)
  assert.equal(shown.status, 200)
  const payload = verifyLicense(parseClientKey(shown.body.key).credential, LICENSE_SECRET) || verifyLicense(shown.body.key, LICENSE_SECRET)
  assert.equal(payload.plan, 'pro')
  assert.equal(payload.src, 'stripe-sub')
  assert.equal((await syncWith(stores, shown.body.key)).status, 200)

  // A duplicate delivery does not mint a second key.
  const again = await deliver(stores.licenses, 'checkout.session.completed', checkout())
  assert.equal((await again.json()).duplicate, true)

  // The founding counter is untouched by a subscription.
  assert.equal([...stores.licenses.map.keys()].some((k) => k.startsWith('founding')), false)

  // A failed renewal keeps the key while Stripe retries.
  const failed = await deliver(stores.licenses, 'invoice.payment_failed', { id: 'in_1', subscription: SUB })
  assert.equal((await failed.json()).status, 'past_due')
  assert.equal((await syncWith(stores, shown.body.key)).status, 200)

  const canceled = await deliver(stores.licenses, 'customer.subscription.deleted', { id: SUB, object: 'subscription', status: 'canceled', customer: CUS })
  assert.equal((await canceled.json()).revoked, true)
  const blocked = await syncWith(stores, shown.body.key)
  assert.equal(blocked.status, 403)
  assert.equal((await blocked.json()).error, 'license_revoked')
  assert.equal((await keyFor(stores.licenses)).status, 403)
})

test('an unpaid lapse revokes the key and paying again restores it', async () => {
  const stores = { sync: memoryStore(), licenses: memoryStore() }
  await deliver(stores.licenses, 'checkout.session.completed', checkout())
  const { body } = await keyFor(stores.licenses)
  await deliver(stores.licenses, 'customer.subscription.updated', { id: SUB, status: 'past_due' })
  assert.equal((await syncWith(stores, body.key)).status, 200)
  const lapsed = await deliver(stores.licenses, 'customer.subscription.updated', { id: SUB, status: 'unpaid' })
  assert.equal((await lapsed.json()).reason, 'subscription_lapsed')
  assert.equal((await syncWith(stores, body.key)).status, 403)
  const back = await deliver(stores.licenses, 'customer.subscription.updated', { id: SUB, status: 'active' })
  assert.equal((await back.json()).restored, true)
  assert.equal((await syncWith(stores, body.key)).status, 200)
})

test('a canceled subscription is not restored by a later active event', async () => {
  const stores = { sync: memoryStore(), licenses: memoryStore() }
  await deliver(stores.licenses, 'checkout.session.completed', checkout())
  const { body } = await keyFor(stores.licenses)
  await deliver(stores.licenses, 'customer.subscription.deleted', { id: SUB, status: 'canceled' })
  await deliver(stores.licenses, 'customer.subscription.updated', { id: SUB, status: 'active' })
  assert.equal((await syncWith(stores, body.key)).status, 403)
})

test('a full refund of a subscription charge revokes the key', async () => {
  const stores = { sync: memoryStore(), licenses: memoryStore() }
  await deliver(stores.licenses, 'checkout.session.completed', checkout({ payment_link: YEAR_LINK, amount_total: 6000 }))
  const { body } = await keyFor(stores.licenses)
  const partial = await deliver(stores.licenses, 'charge.refunded', { id: 'ch_1', amount: 6000, amount_refunded: 1000, refunded: false, customer: CUS, payment_intent: 'pi_sub_unknown01' })
  assert.equal((await partial.json()).ignored, 'partial_refund')
  assert.equal((await syncWith(stores, body.key)).status, 200)
  const refund = await deliver(stores.licenses, 'charge.refunded', { id: 'ch_1', amount: 6000, amount_refunded: 6000, refunded: true, customer: CUS, payment_intent: 'pi_sub_unknown01' })
  const result = await refund.json()
  assert.equal(result.revoked, true)
  assert.equal(result.plan, 'pro')
  assert.equal((await syncWith(stores, body.key)).status, 403)
})

test('wrong amount, unpaid, unknown link, or a Team checkout never mint a Pro subscription key', async () => {
  const store = memoryStore()
  assert.equal((await (await deliver(store, 'checkout.session.completed', checkout({ amount_total: 100 }))).json()).ignored, 'amount')
  assert.equal((await (await deliver(store, 'checkout.session.completed', checkout({ payment_status: 'unpaid' }))).json()).ignored, 'unpaid')
  const other = await (await deliver(store, 'checkout.session.completed', checkout({ payment_link: 'plink_other0000000000001' }))).json()
  assert.notEqual(other.issued, true)
  const team = await (await deliver(store, 'checkout.session.completed', checkout({ metadata: { kind: 'team', seats: '2', interval: 'month' } }))).json()
  assert.notEqual(team.kind, 'pro_sub')
  // With no Pro subscription links configured, the tier is off.
  const off = await (await deliver(memoryStore(), 'checkout.session.completed', checkout(), { TEAM_ENABLED: '1' })).json()
  assert.notEqual(off.issued, true)
})

test('subscription events for Team subscriptions still go to Team', async () => {
  const store = memoryStore()
  const res = await (await deliver(store, 'customer.subscription.deleted', { id: 'sub_teamonly00000001', status: 'canceled' })).json()
  assert.equal(res.ignored, 'unknown_subscription')
  assert.equal(res.plan, undefined)
})

test('the Pro subscription welcome email is signed by the team and states the real price', () => {
  const month = proSubWelcomeEmail({ key: 'KEY', interval: 'month' })
  const year = proSubWelcomeEmail({ key: 'KEY', interval: 'year' })
  assert.match(month.text, /billed monthly at \$6/)
  assert.match(year.text, /billed yearly at \$60/)
  assert.match(month.text, /Thanks,\nThe Leftoff team/)
  assert.match(month.html, /support@leftoffai\.com/)
})

// ---- Stripe test-mode allowance ----
const TEST_WEBHOOK_SECRET = ['whsec', 'only_for_tests'].join('_')
const TEST_LICENSE_SECRET = 'test-mode-license-secret'
const TEST_ENV = { ...ENV, STRIPE_TEST_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET, LEFTOFF_TEST_LICENSE_SECRET: TEST_LICENSE_SECRET, RESEND_API_KEY: 're_should_never_be_used' }

function signWith(secret, body) {
  const t = Math.floor(NOW / 1000)
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

function deliverTest(store, type, object, { env = TEST_ENV, secret = TEST_WEBHOOK_SECRET, livemode = false, webhook = WEBHOOK_SECRET, license = LICENSE_SECRET, fetchImpl } = {}) {
  eventCount += 1
  const body = JSON.stringify({ id: `evt_t${eventCount}`, type, livemode, data: { object } })
  return handleStripeWebhook(new Request('https://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': signWith(secret, body) },
    body,
  }), { store, webhookSecret: webhook, licenseSecret: license, now: NOW, env, log() {}, fetchImpl })
}

const testSession = () => checkout({ id: 'cs_test_promonthly000000000000001', subscription: 'sub_testmonthly000001', customer: 'cus_testmonthly000001' })

test('test-mode events mint a key only when the test secrets are configured, signed with the test license secret', async () => {
  const store = memoryStore()
  const mails = []
  const bought = await deliverTest(store, 'checkout.session.completed', testSession(), { fetchImpl: async (...a) => { mails.push(a); return new Response('{}') } })
  assert.equal((await bought.json()).issued, true)
  assert.equal(mails.length, 0, 'no email is sent for a test event')
  const res = await handleProKey(new Request('https://localhost/api/pro/key?session_id=cs_test_promonthly000000000000001'), { store, now: NOW })
  const key = (await res.json()).key
  assert.ok(verifyLicense(parseClientKey(key).credential, TEST_LICENSE_SECRET) || verifyLicense(key, TEST_LICENSE_SECRET))
  // That key means nothing to a server that uses the real license secret.
  assert.equal(verifyLicense(parseClientKey(key).credential, LICENSE_SECRET), null)
  // Cancel revokes it, through the same webhook.
  const canceled = await deliverTest(store, 'customer.subscription.deleted', { id: 'sub_testmonthly000001', status: 'canceled' })
  assert.equal((await canceled.json()).revoked, true)
})

test('test-mode events are refused when the allowance is not fully configured', async () => {
  const noLicense = { ...ENV, STRIPE_TEST_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET }
  const noWebhook = { ...ENV, LEFTOFF_TEST_LICENSE_SECRET: TEST_LICENSE_SECRET }
  const sameLicense = { ...TEST_ENV, LEFTOFF_LICENSE_SECRET: TEST_LICENSE_SECRET }
  const sameWebhook = { ...TEST_ENV, STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET }
  const production = { ...TEST_ENV, CONTEXT: 'production' }
  for (const env of [noLicense, noWebhook, sameLicense, sameWebhook, production, ENV]) {
    const store = memoryStore()
    const res = await deliverTest(store, 'checkout.session.completed', testSession(), { env })
    assert.equal(res.status, 400)
    assert.equal(store.map.size, 0)
  }
})

test('a test event signed with the live webhook secret, or a live event signed with the test secret, never mints', async () => {
  const store = memoryStore()
  const wrongLive = await deliverTest(store, 'checkout.session.completed', testSession(), { secret: WEBHOOK_SECRET })
  assert.equal((await wrongLive.json()).ignored, 'livemode')
  const wrongTest = await deliverTest(store, 'checkout.session.completed', testSession(), { livemode: true })
  assert.equal((await wrongTest.json()).ignored, 'livemode')
  assert.equal(store.map.size, 0)
})

test('test events never earn a Founding key or touch the Founding ledger', async () => {
  const store = memoryStore()
  const res = await deliverTest(store, 'checkout.session.completed', {
    id: 'cs_test_founding000000000000001', object: 'checkout.session', mode: 'payment', payment_link: 'plink_1UiyiS0y1cLVuPKMtbgxfnaf',
    payment_status: 'paid', amount_total: 4900, payment_intent: 'pi_testfounding0001',
  }, { env: { ...TEST_ENV, LEFTOFF_PAYMENT_LINK_IDS: 'plink_1UiyiS0y1cLVuPKMtbgxfnaf', FOUNDING_CAP: '1' } })
  assert.equal((await res.json()).ignored, 'test_payment')
  assert.equal(store.map.size, 0)
})
