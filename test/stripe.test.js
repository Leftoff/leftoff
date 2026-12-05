import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { handleProKey, handleStripeWebhook, isLicenseRevoked, verifyStripeSignature } from '../src/lib/stripe-license.js'
import { verifyLicense } from '../src/lib/pro-core.js'

const WEBHOOK_SECRET = ['whsec', 'test_secret'].join('_')
const LICENSE_SECRET = 'license-test-secret'
const LINK = 'plink_1UiyiS0y1cLVuPKMtbgxfnaf'
const SESSION = 'cs_live_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6'
const NOW = Date.UTC(2026, 11, 4, 15, 0, 0)

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    dump() { return map },
  }
}

function sign(body, { secret = WEBHOOK_SECRET, t = Math.floor(NOW / 1000) } = {}) {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  return `t=${t},v1=${v1}`
}

function event(overrides = {}, type = 'checkout.session.completed') {
  return JSON.stringify({
    id: 'evt_1',
    type,
    livemode: true,
    data: {
      object: {
        id: SESSION,
        object: 'checkout.session',
        mode: 'payment',
        payment_link: LINK,
        payment_status: 'paid',
        payment_intent: 'pi_123',
        customer: 'cus_123',
        amount_total: 4900,
        customer_details: { email: 'buyer@example.com' },
        ...overrides,
      },
    },
  })
}

function webhookRequest(body, signature = sign(body), method = 'POST') {
  return new Request('https://leftoffai.com/api/stripe/webhook', {
    method,
    headers: { 'stripe-signature': signature, 'content-type': 'application/json' },
    body: method === 'POST' ? body : undefined,
  })
}

function deps(store = memoryStore()) {
  return { store, webhookSecret: WEBHOOK_SECRET, licenseSecret: LICENSE_SECRET, now: NOW }
}

test('signature check accepts the real HMAC and rejects everything else', () => {
  const body = event()
  assert.equal(verifyStripeSignature(body, sign(body), WEBHOOK_SECRET, { now: NOW }), true)
  assert.equal(verifyStripeSignature(body + ' ', sign(body), WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(verifyStripeSignature(body, sign(body, { secret: 'other' }), WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(verifyStripeSignature(body, sign(body, { t: Math.floor(NOW / 1000) - 3600 }), WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(verifyStripeSignature(body, '', WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(verifyStripeSignature(body, 'garbage', WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(verifyStripeSignature(body, sign(body), '', { now: NOW }), false)
  // Stripe may send several v1 values while a secret rolls. Any match passes.
  const good = sign(body)
  assert.equal(verifyStripeSignature(body, `${good},v1=deadbeef`, WEBHOOK_SECRET, { now: NOW }), true)
  assert.equal(verifyStripeSignature(body, `v1=deadbeef,${good}`, WEBHOOK_SECRET, { now: NOW }), true)
})

test('a paid Founding Member session mints a valid key and the thanks page can fetch it', async () => {
  const store = memoryStore()
  const response = await handleStripeWebhook(webhookRequest(event()), deps(store))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { received: true, issued: true })

  const record = store.dump().get(`license/${SESSION}`)
  const license = verifyLicense(record.key, LICENSE_SECRET)
  assert.equal(license.plan, 'pro')
  assert.equal(license.id, record.licenseId)
  assert.equal(license.src, 'stripe')
  assert.equal(verifyLicense(record.key, 'wrong-secret'), null)
  assert.equal(record.email, 'buyer@example.com')

  const found = await handleProKey(new Request(`https://leftoffai.com/api/pro/key?session_id=${SESSION}`), { store })
  assert.equal(found.status, 200)
  assert.equal(found.headers.get('cache-control'), 'no-store')
  assert.equal((await found.json()).key, record.key)
})

test('webhook rejects bad signatures without issuing anything', async () => {
  const store = memoryStore()
  const body = event()
  const bad = await handleStripeWebhook(webhookRequest(body, sign(body, { secret: 'attacker' })), deps(store))
  assert.equal(bad.status, 400)
  const missing = await handleStripeWebhook(webhookRequest(body, ''), deps(store))
  assert.equal(missing.status, 400)
  const tampered = await handleStripeWebhook(webhookRequest(body.replace('4900', '1'), sign(body)), deps(store))
  assert.equal(tampered.status, 400)
  assert.equal(store.dump().size, 0)
})

test('retries are idempotent and never mint a second key', async () => {
  const store = memoryStore()
  await handleStripeWebhook(webhookRequest(event()), deps(store))
  const first = store.dump().get(`license/${SESSION}`).key
  const again = await handleStripeWebhook(webhookRequest(event()), deps(store))
  assert.deepEqual(await again.json(), { received: true, issued: false, duplicate: true })
  assert.equal(store.dump().get(`license/${SESSION}`).key, first)
  assert.equal(store.dump().size, 2)
})

test('only paid checkout sessions from the Founding Member link get a key', async () => {
  const cases = [
    [event({ payment_link: 'plink_other' }), 'payment_link'],
    [event({ payment_link: null }), 'payment_link'],
    [event({ payment_status: 'unpaid' }), 'unpaid'],
    [event({ mode: 'subscription' }), 'mode'],
    [event({ id: 'not-a-session' }), 'session'],
    [event({}, 'payment_intent.succeeded'), 'payment_intent.succeeded'],
  ]
  for (const [body, ignored] of cases) {
    const store = memoryStore()
    const response = await handleStripeWebhook(webhookRequest(body), deps(store))
    assert.equal(response.status, 200)
    assert.equal((await response.json()).ignored, ignored)
    assert.equal(store.dump().size, 0)
  }
})

test('test-mode events and underpaid checkouts do not mint a key', async () => {
  const cases = [
    [JSON.stringify({ ...JSON.parse(event()), livemode: false }), 'livemode'],
    [JSON.stringify({ ...JSON.parse(event({ id: 'cs_test_a1B2c3D4e5F6g7H8i9J0' })), livemode: false }), 'livemode'],
    [JSON.stringify({ ...JSON.parse(event()), livemode: undefined }), 'livemode'],
    [event({ amount_total: 100 }), 'amount'],
    [event({ amount_total: 0, payment_status: 'paid' }), 'amount'],
    [event({ amount_total: null }), 'amount'],
  ]
  for (const [body, ignored] of cases) {
    const store = memoryStore()
    const response = await handleStripeWebhook(webhookRequest(body), deps(store))
    assert.equal((await response.json()).ignored, ignored)
    assert.equal(store.dump().size, 0)
  }
})

test('100 percent promo codes and delayed payments still earn a key', async () => {
  const comp = memoryStore()
  await handleStripeWebhook(webhookRequest(event({ payment_status: 'no_payment_required', amount_total: 0 })), deps(comp))
  assert.equal(comp.dump().size, 2)

  const delayed = memoryStore()
  await handleStripeWebhook(webhookRequest(event({}, 'checkout.session.async_payment_succeeded')), deps(delayed))
  assert.equal(delayed.dump().size, 2)
})

test('LEFTOFF_PAYMENT_LINK_IDS style override replaces the default link', async () => {
  const store = memoryStore()
  const other = await handleStripeWebhook(webhookRequest(event({ payment_link: 'plink_new' })), { ...deps(store), paymentLinks: ['plink_new'] })
  assert.equal((await other.json()).issued, true)
  const old = await handleStripeWebhook(webhookRequest(event({ id: 'cs_live_zzzzzzzzzzzzzzzzzzzzzz' })), { ...deps(store), paymentLinks: ['plink_new'] })
  assert.equal((await old.json()).ignored, 'payment_link')
})

test('webhook fails closed when unconfigured and rejects other methods', async () => {
  const body = event()
  const noSecret = await handleStripeWebhook(webhookRequest(body), { ...deps(), webhookSecret: undefined })
  assert.equal(noSecret.status, 500)
  const noLicense = await handleStripeWebhook(webhookRequest(body), { ...deps(), licenseSecret: undefined })
  assert.equal(noLicense.status, 500)
  const get = await handleStripeWebhook(webhookRequest(body, undefined, 'GET'), deps())
  assert.equal(get.status, 405)
})

test('key endpoint: pending before the webhook, 400 for junk ids, 405 for POST', async () => {
  const store = memoryStore()
  const pending = await handleProKey(new Request(`https://leftoffai.com/api/pro/key?session_id=${SESSION}`), { store })
  assert.equal(pending.status, 202)
  assert.deepEqual(await pending.json(), { status: 'pending' })
  for (const bad of ['', 'abc', '../../etc', 'cs_live_', `${SESSION}/x`]) {
    const response = await handleProKey(new Request(`https://leftoffai.com/api/pro/key?session_id=${encodeURIComponent(bad)}`), { store })
    assert.equal(response.status, 400)
  }
  const post = await handleProKey(new Request(`https://leftoffai.com/api/pro/key?session_id=${SESSION}`, { method: 'POST' }), { store })
  assert.equal(post.status, 405)
})

test('a minted key works with the sync API', async () => {
  const { handleSync } = await import('../netlify/functions/sync.js')
  const store = memoryStore()
  await handleStripeWebhook(webhookRequest(event()), deps(store))
  const { key } = store.dump().get(`license/${SESSION}`)
  const credential = key.split('.').slice(0, 2).join('.')
  const syncStore = memoryStore()
  const project = '33333333-3333-3333-3333-333333333333'
  const response = await handleSync(new Request(`https://leftoffai.com/api/sync?project=${project}`, {
    headers: { authorization: `Bearer ${credential}` },
  }), { store: syncStore, secret: LICENSE_SECRET })
  assert.equal(response.status, 200)
})

// ---- revocation ----

const PI = 'pi_3Uiz1X0y1cLVuPKM1YGrnlvO'

function chargeEvent(overrides = {}, type = 'charge.refunded') {
  return JSON.stringify({
    id: 'evt_refund_1',
    livemode: true,
    type,
    data: {
      object: {
        id: 'ch_123',
        object: 'charge',
        amount: 4900,
        amount_refunded: 4900,
        refunded: true,
        payment_intent: PI,
        ...overrides,
      },
    },
  })
}

function disputeEvent(overrides = {}) {
  return JSON.stringify({
    id: 'evt_dispute_1',
    livemode: true,
    type: 'charge.dispute.created',
    data: { object: { id: 'dp_123', object: 'dispute', charge: 'ch_123', payment_intent: PI, ...overrides } },
  })
}

async function issued() {
  const store = memoryStore()
  await handleStripeWebhook(webhookRequest(event({ payment_intent: PI })), deps(store))
  const record = store.dump().get(`license/${SESSION}`)
  return { store, record }
}

test('issuing a license writes the payment_intent index', async () => {
  const { store, record } = await issued()
  assert.deepEqual(store.dump().get(`pi/${PI}`), { licenseId: record.licenseId, sessionId: SESSION })
  assert.equal(record.paymentIntent, PI)
})

test('a full refund revokes the license, and a replay is idempotent', async () => {
  const { store, record } = await issued()
  const first = await handleStripeWebhook(webhookRequest(chargeEvent()), deps(store))
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { received: true, revoked: true, reason: 'refunded' })
  const revoked = store.dump().get(`revoked/${record.licenseId}`)
  assert.equal(revoked.reason, 'refunded')
  assert.equal(revoked.paymentIntent, PI)
  assert.equal(revoked.chargeId, 'ch_123')
  assert.equal(await isLicenseRevoked(store, record.licenseId), true)

  const before = structuredClone(revoked)
  const again = await handleStripeWebhook(webhookRequest(chargeEvent()), { ...deps(store), now: NOW + 60_000 })
  assert.deepEqual(await again.json(), { received: true, revoked: false, duplicate: true })
  assert.deepEqual(store.dump().get(`revoked/${record.licenseId}`), before)
})

test('full refund is detected by amount even when the refunded flag is missing', async () => {
  const { store, record } = await issued()
  const response = await handleStripeWebhook(webhookRequest(chargeEvent({ refunded: false, amount_refunded: 4900 })), deps(store))
  assert.equal((await response.json()).revoked, true)
  assert.equal(await isLicenseRevoked(store, record.licenseId), true)
})

test('a partial refund keeps the license', async () => {
  const { store, record } = await issued()
  const response = await handleStripeWebhook(webhookRequest(chargeEvent({ refunded: false, amount_refunded: 1000 })), deps(store))
  assert.deepEqual(await response.json(), { received: true, ignored: 'partial_refund' })
  assert.equal(await isLicenseRevoked(store, record.licenseId), false)
  assert.equal(store.dump().has(`revoked/${record.licenseId}`), false)
})

test('a partial refund followed by the rest revokes on the final event', async () => {
  const { store, record } = await issued()
  await handleStripeWebhook(webhookRequest(chargeEvent({ refunded: false, amount_refunded: 1000 })), deps(store))
  assert.equal(await isLicenseRevoked(store, record.licenseId), false)
  await handleStripeWebhook(webhookRequest(chargeEvent()), deps(store))
  assert.equal(await isLicenseRevoked(store, record.licenseId), true)
})

test('a dispute revokes the license', async () => {
  const { store, record } = await issued()
  const response = await handleStripeWebhook(webhookRequest(disputeEvent()), deps(store))
  assert.deepEqual(await response.json(), { received: true, revoked: true, reason: 'disputed' })
  assert.equal(store.dump().get(`revoked/${record.licenseId}`).reason, 'disputed')
})

test('refund and dispute events need a valid signature', async () => {
  const { store, record } = await issued()
  for (const body of [chargeEvent(), disputeEvent()]) {
    const bad = await handleStripeWebhook(webhookRequest(body, sign(body, { secret: 'attacker' })), deps(store))
    assert.equal(bad.status, 400)
  }
  assert.equal(await isLicenseRevoked(store, record.licenseId), false)
})

test('refunds for unknown payment intents and other products are ignored safely', async () => {
  const { store, record } = await issued()
  const unknown = await handleStripeWebhook(webhookRequest(chargeEvent({ payment_intent: 'pi_somethingelse12345' })), deps(store))
  assert.deepEqual(await unknown.json(), { received: true, ignored: 'unknown_payment_intent' })
  const none = await handleStripeWebhook(webhookRequest(chargeEvent({ payment_intent: null })), deps(store))
  assert.equal((await none.json()).ignored, 'payment_intent')
  assert.equal(await isLicenseRevoked(store, record.licenseId), false)
})

test('a revoked key stays revoked if the checkout event is replayed', async () => {
  const { store, record } = await issued()
  await handleStripeWebhook(webhookRequest(chargeEvent()), deps(store))
  const replay = await handleStripeWebhook(webhookRequest(event({ payment_intent: PI })), deps(store))
  assert.equal((await replay.json()).duplicate, true)
  assert.equal(store.dump().get(`license/${SESSION}`).key, record.key)
  assert.equal(await isLicenseRevoked(store, record.licenseId), true)
})

test('a storage failure during revocation returns 500 so Stripe retries', async () => {
  const { store } = await issued()
  const broken = { ...store, get: async () => { throw new Error('blobs down') } }
  await assert.rejects(handleStripeWebhook(webhookRequest(chargeEvent()), deps(broken)), /blobs down/)
})

test('sync returns 403 license_revoked for a revoked license, and works before', async () => {
  const { handleSync } = await import('../netlify/functions/sync.js')
  const { store, record } = await issued()
  const credential = record.key.split('.').slice(0, 2).join('.')
  const syncStore = memoryStore()
  const project = '44444444-4444-4444-4444-444444444444'
  const syncReq = (method = 'GET', body) => new Request(`https://leftoffai.com/api/sync?project=${project}`, {
    method,
    headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    body,
  })
  const ctx = { store: syncStore, licenseStore: store, secret: LICENSE_SECRET }

  assert.equal((await handleSync(syncReq(), ctx)).status, 200)
  const put = JSON.stringify({ files: [{ name: 'NEXT.md', ciphertext: 'x', iv: 'y', tag: 'z', updatedAt: new Date(NOW).toISOString() }] })
  assert.equal((await handleSync(syncReq('PUT', put), ctx)).status, 200)

  await handleStripeWebhook(webhookRequest(chargeEvent()), deps(store))
  for (const request of [syncReq(), syncReq('PUT', put)]) {
    const response = await handleSync(request, ctx)
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'license_revoked' })
  }
  // Other licenses are unaffected.
  const otherKey = (await (async () => {
    const other = memoryStore()
    await handleStripeWebhook(webhookRequest(event({ id: 'cs_live_otherotherother0001', payment_intent: 'pi_other1234567' })), deps(other))
    return other.dump().get('license/cs_live_otherotherother0001').key
  })())
  const ok = await handleSync(new Request(`https://leftoffai.com/api/sync?project=${project}`, {
    headers: { authorization: `Bearer ${otherKey.split('.').slice(0, 2).join('.')}` },
  }), ctx)
  assert.equal(ok.status, 200)
})

test('sync fails closed when the revocation check cannot run', async () => {
  const { handleSync } = await import('../netlify/functions/sync.js')
  const { store, record } = await issued()
  const credential = record.key.split('.').slice(0, 2).join('.')
  const broken = { get: async () => { throw new Error('blobs down') } }
  const response = await handleSync(new Request('https://leftoffai.com/api/sync?project=55555555-5555-5555-5555-555555555555', {
    headers: { authorization: `Bearer ${credential}` },
  }), { store: memoryStore(), licenseStore: broken, secret: LICENSE_SECRET })
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'revocation_check_failed' })
})

test('key endpoint reports revoked and never returns the key', async () => {
  const { store, record } = await issued()
  const url = `https://leftoffai.com/api/pro/key?session_id=${SESSION}`
  assert.equal((await handleProKey(new Request(url), { store })).status, 200)
  await handleStripeWebhook(webhookRequest(disputeEvent()), deps(store))
  const response = await handleProKey(new Request(url), { store })
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.deepEqual(body, { status: 'revoked' })
  assert.equal(JSON.stringify(body).includes(record.key), false)
})

test('legacy licenses without a pi index are healed when the checkout event replays', async () => {
  const { store, record } = await issued()
  store.dump().delete(`pi/${PI}`)
  await handleStripeWebhook(webhookRequest(event({ payment_intent: PI })), deps(store))
  assert.equal(store.dump().get(`pi/${PI}`).licenseId, record.licenseId)
})
