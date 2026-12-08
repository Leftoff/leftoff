import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { handleStripeWebhook } from '../src/lib/stripe-license.js'
import { signLicense, verifyLicense } from '../src/lib/pro-core.js'
import { claimFoundingSlot, readSlots, releaseFoundingSlot, summarizeSpots } from '../src/lib/founding-cap.js'
import { acceptInvite, claimFoundingTeam, createInvite, evaluateTeamAccess, handleTeamStripeEvent, provisionTeamCheckout } from '../src/lib/team-core.js'
import { handleTeamHttp } from '../src/lib/team-http.js'
import { handleSpots, resetSpotsCache } from '../netlify/functions/spots.js'
import { handleSync } from '../netlify/functions/sync.js'
import { runTeamCommand } from '../src/hook/team.js'

const SECRET = 'team-test-secret'
const WEBHOOK = ['whsec', 'team'].join('_')
const NOW = Date.UTC(2026, 11, 4, 18, 0, 0)
const LINK = 'plink_1UiyiS0y1cLVuPKMtbgxfnaf'

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function sign(body, t = Math.floor(NOW / 1000)) {
  const v1 = createHmac('sha256', WEBHOOK).update(`${t}.${body}`).digest('hex')
  return `t=${t},v1=${v1}`
}

function foundingEvent(id) {
  return JSON.stringify({
    id: `evt_${id}`,
    type: 'checkout.session.completed',
    livemode: true,
    data: {
      object: {
        id,
        object: 'checkout.session',
        mode: 'payment',
        payment_link: LINK,
        payment_status: 'paid',
        payment_intent: `pi_${id.slice(-8)}`,
        amount_total: 4900,
        livemode: true,
      },
    },
  })
}

test('a refund frees a Founding Member spot and the 101st key is refused', async () => {
  const store = memoryStore()
  const logs = []
  const env = { FOUNDING_CAP: '1', FOUNDING_SOLD_OFFSET: '0' }
  const first = foundingEvent('cs_live_spot000000000001')
  const minted = await handleStripeWebhook(new Request('https://leftoffai.com/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': sign(first) },
    body: first,
  }), { store, webhookSecret: WEBHOOK, licenseSecret: SECRET, now: NOW, env, log: (line) => logs.push(line) })
  assert.equal((await minted.json()).issued, true)
  assert.equal((await readSlots(store)).filter(Boolean).length, 1)

  const licenseId = store.dump().get('license/cs_live_spot000000000001').licenseId
  await releaseFoundingSlot(store, licenseId)
  assert.equal((await readSlots(store)).filter(Boolean).length, 0)

  for (let i = 0; i < 100; i += 1) {
    const claim = await claimFoundingSlot(store, { licenseId: `id-${i}`, sessionId: `cs_live_fill${i}xxxx`, offset: 0 })
    assert.equal(claim.ok, true)
  }
  const overflow = foundingEvent('cs_live_spot000000000101')
  const refused = await handleStripeWebhook(new Request('https://leftoffai.com/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': sign(overflow) },
    body: overflow,
  }), { store, webhookSecret: WEBHOOK, licenseSecret: SECRET, now: NOW, env, log: (line) => logs.push(line) })
  assert.equal((await refused.json()).reason, 'founding_cap')
  assert.match(logs.at(-1), /REFUND_REQUIRED/)
  assert.equal(store.dump().has('license/cs_live_spot000000000101'), false)
  assert.deepEqual(summarizeSpots(100, { enabled: true }), { enabled: true, sold: 100, limit: 100, remaining: 0, closed: true })
})

test('spots stay quiet until the cap flag is on', async () => {
  resetSpotsCache()
  const quiet = await handleSpots(new Request('https://leftoffai.com/api/pro/spots'), { store: memoryStore(), env: {}, now: NOW })
  assert.deepEqual(await quiet.json(), { enabled: false, sold: null, limit: 100, remaining: null, closed: false })
  assert.match(quiet.headers.get('cache-control'), /max-age=30/)
})

test('a team shares one sync prefix and a failed payment revokes after the grace period', async () => {
  const store = memoryStore()
  const session = {
    id: 'cs_live_teamcheckout0001',
    mode: 'subscription',
    metadata: { kind: 'team', seats: '2', interval: 'month' },
    customer: 'cus_team',
    subscription: 'sub_team',
    customer_details: { email: 'lead@example.com' },
  }
  const created = await provisionTeamCheckout(store, session, { secret: SECRET, now: NOW })
  const admin = verifyLicense(created.key, SECRET)
  assert.equal(admin.plan, 'team')
  const invite = await createInvite(store, admin, { email: 'mate@example.com', now: NOW })
  const joined = await acceptInvite(store, invite.code, { secret: SECRET, now: NOW })
  const member = verifyLicense(joined.key, SECRET)
  const project = '66666666-6666-6666-6666-666666666666'
  const syncStore = memoryStore()
  const put = (credential) => handleSync(new Request(`https://leftoffai.com/api/sync?project=${project}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    body: JSON.stringify({ files: [{ name: 'NEXT.md', ciphertext: 'aa', iv: 'bb', tag: 'cc', updatedAt: new Date(NOW).toISOString() }] }),
  }), { store: syncStore, licenseStore: store, secret: SECRET })
  assert.equal((await put(created.key.split('.').slice(0, 2).join('.'))).status, 200)
  assert.equal((await put(joined.key.split('.').slice(0, 2).join('.'))).status, 200)
  assert.ok([...syncStore.dump().keys()].every((key) => key.startsWith(`team/${created.teamId}/`)))

  await handleTeamStripeEvent(store, {
    type: 'invoice.payment_failed',
    data: { object: { subscription: 'sub_team' } },
  }, { secret: SECRET, now: NOW })
  const during = evaluateTeamAccess(await store.get(`team/${created.teamId}`), member, NOW + 1000)
  assert.equal(during.ok, true)
  const expired = await store.get(`team/${created.teamId}`)
  expired.graceUntil = new Date(NOW - 1000).toISOString()
  await store.setJSON(`team/${created.teamId}`, expired)
  const after = evaluateTeamAccess(await store.get(`team/${created.teamId}`), member, NOW)
  assert.equal(after.ok, false)

  const late = await handleSync(new Request(`https://leftoffai.com/api/sync?project=${project}`, {
    headers: { authorization: `Bearer ${joined.key.split('.').slice(0, 2).join('.')}` },
  }), { store: syncStore, licenseStore: store, secret: SECRET })
  assert.equal(late.status, 403)
})

test('a Founding Member claims one team seat and live Stripe keys are refused', async () => {
  const store = memoryStore()
  const founding = signLicense({ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', plan: 'pro', iat: 1 }, SECRET)
  const license = verifyLicense(founding, SECRET)
  const claim = await claimFoundingTeam(store, license, { secret: SECRET, now: NOW })
  const again = await claimFoundingTeam(store, license, { secret: SECRET, now: NOW })
  assert.equal(again.teamId, claim.teamId)
  const blocked = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=checkout', {
    method: 'POST',
    body: JSON.stringify({ seats: 2, interval: 'year' }),
  }), {
    store,
    secret: SECRET,
    env: { TEAM_ENABLED: '1', STRIPE_SECRET_KEY: ['sk', 'live', 'nope'].join('_'), STRIPE_PRICE_TEAM_YEAR: 'price_year' },
    fetchImpl: async () => { throw new Error('should not call Stripe') },
    now: NOW,
  })
  assert.equal(blocked.status, 400)
  const restricted = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=checkout', {
    method: 'POST',
    body: JSON.stringify({ seats: 1, interval: 'month' }),
  }), {
    store,
    secret: SECRET,
    env: { TEAM_ENABLED: '1', TEAM_LIVE: '1', STRIPE_SECRET_KEY: ['rk', 'live', 'restricted'].join('_'), STRIPE_PRICE_TEAM_MONTH: 'price_month' },
    fetchImpl: async () => ({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_test_x' }) }),
    now: NOW,
  })
  assert.equal(restricted.status, 200)
  const restrictedTest = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=checkout', {
    method: 'POST',
    body: JSON.stringify({ seats: 1, interval: 'month' }),
  }), {
    store,
    secret: SECRET,
    env: { TEAM_ENABLED: '1', STRIPE_SECRET_KEY: ['rk', 'test', 'restricted'].join('_'), STRIPE_PRICE_TEAM_MONTH: 'price_month' },
    fetchImpl: async () => ({ ok: true, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_test_y' }) }),
    now: NOW,
  })
  assert.equal(restrictedTest.status, 200)
  const off = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=config'), { store, secret: SECRET, env: {}, now: NOW })
  assert.deepEqual(await off.json(), { enabled: false, live: false })
  const live = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=config'), { store, secret: SECRET, env: { TEAM_LIVE: '1' }, now: NOW })
  assert.equal((await live.json()).live, true)
})

test('team join stores the member key on this machine', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'leftoff-team-'))
  const store = memoryStore()
  const session = { id: 'cs_live_teamcheckout0002', mode: 'subscription', metadata: { kind: 'team', seats: '2', interval: 'year' }, subscription: 'sub_2' }
  const created = await provisionTeamCheckout(store, session, { secret: SECRET, now: NOW })
  const admin = verifyLicense(created.key, SECRET)
  const invite = await createInvite(store, admin, { now: NOW })
  try {
    const logs = []
    const code = await runTeamCommand(root, { _: ['team', 'join', invite.code] }, {
      log: (message) => logs.push(message),
      warn() {},
      fetchImpl: async (url, options) => handleTeamHttp(new Request(url, options), { store, secret: SECRET, env: { TEAM_ENABLED: '1' }, now: NOW }),
    })
    assert.equal(code, 0)
    const saved = JSON.parse((await import('node:fs')).readFileSync(path.join(root, '.handoff', 'state', 'license.json'), 'utf8'))
    assert.equal(verifyLicense(saved.key, SECRET).role, 'member')
    // Joining does not yet bring the project key: the output says the recovery code is still needed.
    assert.doesNotMatch(logs.join('\n'), /now syncs the shared project notes/)
    assert.match(logs.join('\n'), /sync key show/)
    assert.ok(logs.some((line) => line.includes(`login ${saved.key} --recovery <recovery-code>`)))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('seat cap stops another invite', async () => {
  const store = memoryStore()
  const created = await provisionTeamCheckout(store, {
    id: 'cs_live_teamcheckout0003',
    mode: 'subscription',
    metadata: { kind: 'team', seats: '1', interval: 'month' },
    subscription: 'sub_3',
  }, { secret: SECRET, now: NOW })
  const admin = verifyLicense(created.key, SECRET)
  await assert.rejects(() => createInvite(store, admin, { now: NOW }), /seat_cap/)
})
