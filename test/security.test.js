import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { handleStripeWebhook, revokedKey } from '../src/lib/stripe-license.js'
import { signLicense, verifyLicense } from '../src/lib/pro-core.js'
import { readSlots } from '../src/lib/founding-cap.js'
import { provisionTeamCheckout } from '../src/lib/team-core.js'
import { joinInvite, makeInvite } from '../test-support/team.js'
import { handleTeamHttp } from '../src/lib/team-http.js'
import { handleSync } from '../netlify/functions/sync.js'
import issueLicense from '../netlify/functions/issue-license.js'

const SECRET = 'security-test-secret'
const WEBHOOK = ['whsec', 'security'].join('_')
const NOW = Date.UTC(2026, 11, 4, 18, 0, 0)
const LINK = 'plink_1UiyiS0y1cLVuPKMtbgxfnaf'

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { await Promise.resolve(); map.set(key, structuredClone(value)) },
    async get(key) { await Promise.resolve(); return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function sign(body, t = Math.floor(NOW / 1000)) {
  return `t=${t},v1=${createHmac('sha256', WEBHOOK).update(`${t}.${body}`).digest('hex')}`
}

function foundingEvent(id) {
  return JSON.stringify({
    id: `evt_${id}`,
    type: 'checkout.session.completed',
    livemode: true,
    data: { object: { id, object: 'checkout.session', mode: 'payment', payment_link: LINK, payment_status: 'paid', payment_intent: `pi_${id.slice(-10)}`, amount_total: 4900, created: 1796400000 } },
  })
}

function post(body, signature) {
  return new Request('https://leftoffai.com/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': signature }, body })
}

const deps = (store, env = {}) => ({ store, webhookSecret: WEBHOOK, licenseSecret: SECRET, now: NOW, env: { FOUNDING_CAP: '1', ...env }, log: () => {} })

test('webhook rejects unsigned, wrongly signed and replayed (stale) deliveries', async () => {
  const body = foundingEvent('cs_live_sec0000000001')
  const store = memoryStore()
  assert.equal((await handleStripeWebhook(post(body, ''), deps(store))).status, 400)
  assert.equal((await handleStripeWebhook(post(body, 't=1,v1=00'), deps(store))).status, 400)
  const stale = sign(body, Math.floor(NOW / 1000) - 3600)
  assert.equal((await handleStripeWebhook(post(body, stale), deps(store))).status, 400)
  assert.equal(store.dump().size, 0)
})

test('two deliveries of the same event racing each other mint one license in one slot', async () => {
  const store = memoryStore()
  const body = foundingEvent('cs_live_sec0000000002')
  await Promise.all([
    handleStripeWebhook(post(body, sign(body)), deps(store)),
    handleStripeWebhook(post(body, sign(body)), deps(store)),
    handleStripeWebhook(post(body, sign(body)), deps(store)),
  ])
  const slots = (await readSlots(store)).filter(Boolean)
  assert.equal(slots.length, 1)
  const record = store.dump().get('license/cs_live_sec0000000002')
  assert.equal(record.licenseId, slots[0].licenseId)
  assert.equal(verifyLicense(record.key, SECRET).id, record.licenseId)
  // A later retry returns the identical key.
  await handleStripeWebhook(post(body, sign(body)), deps(store))
  assert.equal(store.dump().get('license/cs_live_sec0000000002').key, record.key)
})

test('the dev issuer is dark on deploy previews and branch deploys even when enabled', async () => {
  const previous = { keys: process.env.LEFTOFF_DEV_KEYS, secret: process.env.LEFTOFF_LICENSE_SECRET }
  try {
    process.env.LEFTOFF_DEV_KEYS = '1'
    process.env.LEFTOFF_LICENSE_SECRET = SECRET
    for (const host of ['security-review--leftoff-ai.netlify.app', 'deploy-preview-3--leftoff-ai.netlify.app', 'abc123--leftoff-ai.netlify.app']) {
      const res = await issueLicense(new Request(`https://${host}/api/dev/license`, { method: 'POST' }))
      assert.equal(res.status, 404, host)
    }
  } finally {
    if (previous.keys === undefined) delete process.env.LEFTOFF_DEV_KEYS
    else process.env.LEFTOFF_DEV_KEYS = previous.keys
    if (previous.secret === undefined) delete process.env.LEFTOFF_LICENSE_SECRET
    else process.env.LEFTOFF_LICENSE_SECRET = previous.secret
  }
})

async function teamWithMember(store) {
  const created = await provisionTeamCheckout(store, {
    id: 'cs_live_secteam000000001', mode: 'subscription', customer: 'cus_team1', subscription: 'sub_team1', created: 1796400000,
    metadata: { kind: 'team', seats: '3', interval: 'month' }, customer_details: { email: 'admin@example.com' },
  }, { secret: SECRET, now: NOW })
  const admin = verifyLicense(created.key, SECRET)
  const invite = await makeInvite(store, admin, { now: NOW })
  const joined = await joinInvite(store, invite, { secret: SECRET, now: NOW })
  return { adminKey: created.key, memberKey: joined.key, teamId: created.teamId }
}

const TEAM_ENV = { TEAM_ENABLED: '1', STRIPE_SECRET_KEY: ['sk', 'test', 'x'].join('_'), STRIPE_PRICE_TEAM_MONTH: 'price_m', STRIPE_PRICE_TEAM_YEAR: 'price_y' }

function teamReq(op, key, { method = 'POST', body } = {}) {
  return new Request(`https://leftoffai.com/api/team?op=${op}`, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  })
}

test('team keys are the same when a team webhook is delivered twice', async () => {
  const store = memoryStore()
  const a = await teamWithMember(store)
  const again = await provisionTeamCheckout(store, { id: 'cs_live_secteam000000001', mode: 'subscription', metadata: { kind: 'team', seats: '3' } }, { secret: SECRET, now: NOW + 5000 })
  assert.equal(again.key, a.adminKey)
  assert.equal(again.created, false)
})

test('only the team admin can open the billing portal; members and strangers cannot', async () => {
  const store = memoryStore()
  const { adminKey, memberKey } = await teamWithMember(store)
  const fetchImpl = async () => new Response(JSON.stringify({ url: 'https://billing.stripe.com/p/session/test_1' }), { status: 200 })
  const run = (key) => handleTeamHttp(teamReq('portal', key), { store, secret: SECRET, env: TEAM_ENV, fetchImpl, now: NOW, rate: { limit: 1000 } })
  assert.equal((await run(memberKey)).status, 403)
  assert.equal((await run('')).status, 401)
  assert.equal((await run(signLicense({ id: 'x', plan: 'team', teamId: 'nope', role: 'admin' }, 'wrong-secret'))).status, 401)
  const ok = await run(adminKey)
  assert.equal(ok.status, 200)
  assert.match((await ok.json()).url, /^https:\/\/billing\.stripe\.com\//)
})

test('a refunded Founding key cannot claim a free Team year', async () => {
  const store = memoryStore()
  const founding = signLicense({ id: '11111111-1111-4111-8111-111111111111', plan: 'pro', iat: 1, src: 'stripe' }, SECRET)
  const run = () => handleTeamHttp(teamReq('claim', founding), { store, secret: SECRET, env: TEAM_ENV, now: NOW, rate: { limit: 1000 } })
  await store.setJSON(revokedKey('11111111-1111-4111-8111-111111111111'), { reason: 'refunded' })
  assert.equal((await run()).status, 403)
  assert.equal([...store.dump().keys()].some((key) => key.startsWith('team/')), false)
})

test('team endpoints validate input and do not echo internals', async () => {
  const store = memoryStore()
  const { adminKey } = await teamWithMember(store)
  const base = { store, secret: SECRET, env: TEAM_ENV, now: NOW, rate: { limit: 1000 } }
  const join = (body) => handleTeamHttp(teamReq('join', null, { body }), base)
  assert.equal((await join({ inviteId: '../team-claim/abc', proof: 'x' })).status, 404)
  assert.equal((await join({ inviteId: { $ne: 1 }, proof: { $ne: 1 } })).status, 404)
  assert.equal((await join({ inviteId: 'abcdefghijklmnop', proof: 'x', email: 'not an email' })).status, 400)
  const unknown = await join({ inviteId: 'abcdefghijklmnop', proof: 'x' })
  assert.deepEqual(await unknown.json(), { error: 'invite_not_found' })
  // An old-style code has no secret and gets a clear "ask for a new invite".
  {
    const old = await (await join({ code: 'abcdefghijkl' })).json()
    assert.equal(old.code, 'invite_old_format')
    assert.match(old.error, /npx leftoff-ai@latest team join/)
  }
  const invite = await handleTeamHttp(teamReq('invite', adminKey, { body: { email: 'x'.repeat(300) + '@example.com' } }), base)
  assert.equal(invite.status, 400)
  const boom = { ...base, store: { ...store, get: async () => { throw new Error('blobs token abc123 exploded') } } }
  const failed = await handleTeamHttp(teamReq('invite', adminKey, { body: {} }), boom)
  assert.ok(!(await failed.text()).includes('abc123'))
})

test('checkout only ever returns a Stripe address', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ url: 'https://evil.example/pay' }), { status: 200 })
  const res = await handleTeamHttp(teamReq('checkout', null, { body: { seats: 2 } }), { store: memoryStore(), secret: SECRET, env: TEAM_ENV, fetchImpl, now: NOW, rate: { limit: 1000 } })
  assert.equal(res.status, 502)
})

test('sync caps files per request and rejects duplicates', async () => {
  const key = signLicense({ id: '22222222-2222-4222-8222-222222222222', plan: 'pro', iat: 1 }, SECRET)
  const store = memoryStore()
  const file = (name) => ({ name, ciphertext: 'AAAA', iv: 'AAAA', tag: 'AAAA', updatedAt: new Date(NOW).toISOString() })
  const put = (files) => handleSync(new Request(`https://leftoffai.com/api/sync?project=${'a'.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, { method: 'PUT', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ files }) }), { store, licenseStore: memoryStore(), secret: SECRET })
  assert.equal((await put(Array.from({ length: 50 }, () => file('NEXT.md')))).status, 400)
  assert.equal((await put([file('NEXT.md'), file('NEXT.md')])).status, 400)
  assert.equal((await put([{ ...file('NEXT.md'), iv: 'A'.repeat(500) }])).status, 400)
  assert.equal((await put([file('NEXT.md'), file('BRIEF.md')])).status, 200)
  // Another license cannot read it.
  const other = signLicense({ id: '33333333-3333-4333-8333-333333333333', plan: 'pro', iat: 1 }, SECRET)
  const res = await handleSync(new Request(`https://leftoffai.com/api/sync?project=${'a'.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, { headers: { authorization: `Bearer ${other}` } }), { store, licenseStore: memoryStore(), secret: SECRET })
  assert.deepEqual((await res.json()).files, [])
})

test('team and pro license keys do not carry an encryption seed', async () => {
  const { parseClientKey } = await import('../src/lib/pro-core.js')
  const store = memoryStore()
  const { adminKey, memberKey } = await teamWithMember(store)
  for (const key of [adminKey, memberKey, signLicense({ id: 'p', plan: 'pro' }, SECRET)]) {
    assert.equal(key.split('.').length, 2)
    assert.equal(parseClientKey(key).enc, null)
  }
})

test('team checkout passes sanitized attribution as Stripe metadata and client_reference_id, price untouched', async () => {
  let sent = null
  const fetchImpl = async (_url, init) => {
    sent = new URLSearchParams(String(init.body))
    return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_attr' }), { status: 200 })
  }
  const attribution = { utm_source: 'X', utm_medium: 'social post!', utm_campaign: 'launch<script>', referrer: 'news.ycombinator.com', landing: 'guides_x', extra: 'ignored' }
  const res = await handleTeamHttp(teamReq('checkout', null, { body: { seats: 2, interval: 'year', attribution } }), { store: memoryStore(), secret: SECRET, env: TEAM_ENV, fetchImpl, now: NOW, rate: { limit: 1000 } })
  assert.equal(res.status, 200)
  assert.equal(sent.get('metadata[utm_source]'), 'x')
  assert.equal(sent.get('metadata[utm_medium]'), 'social-post')
  assert.equal(sent.get('metadata[utm_campaign]'), 'launch-script')
  assert.equal(sent.get('metadata[extra]'), null)
  assert.match(sent.get('client_reference_id'), /^[A-Za-z0-9_-]{1,200}$/)
  assert.equal(sent.get('line_items[0][price]'), TEAM_ENV.STRIPE_PRICE_TEAM_YEAR)
  assert.equal(sent.get('line_items[0][quantity]'), '2')
})
