import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'
import { handleStripeWebhook } from '../src/lib/stripe-license.js'
import { foundingWelcomeEmail, sendResendEmail, teamWelcomeEmail } from '../src/lib/email.js'

const SECRET = 'welcome-test-secret'
const WEBHOOK = ['whsec', 'welcome'].join('_')
const NOW = Date.UTC(2026, 11, 4, 18, 0, 0)
const LINK = 'plink_1UiyiS0y1cLVuPKMtbgxfnaf'
const ENV = { RESEND_API_KEY: 're_test_not_a_real_key', FOUNDING_CAP: '100', TEAM_ENABLED: '1', TEAM_SITE_ORIGIN: 'https://leftoffai.com' }

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function sign(body) {
  const t = Math.floor(NOW / 1000)
  return `t=${t},v1=${createHmac('sha256', WEBHOOK).update(`${t}.${body}`).digest('hex')}`
}

function founding(id, email = 'buyer@resend.dev') {
  return JSON.stringify({
    id: `evt_${id}`,
    type: 'checkout.session.completed',
    livemode: true,
    data: { object: {
      id, object: 'checkout.session', mode: 'payment', payment_link: LINK, payment_status: 'paid',
      payment_intent: `pi_${id.slice(-8)}`, amount_total: 4900, livemode: true,
      customer_details: email ? { email } : undefined,
    } },
  })
}

function teamCheckout(id, sub, email = 'lead@resend.dev') {
  return JSON.stringify({
    id: `evt_${id}`,
    type: 'checkout.session.completed',
    livemode: true,
    data: { object: {
      id, object: 'checkout.session', mode: 'subscription', livemode: true, customer: 'cus_team', subscription: sub,
      metadata: { kind: 'team', seats: '3', interval: 'year' },
      customer_details: { email },
    } },
  })
}

function subscriptionCreated(sub) {
  return JSON.stringify({
    id: `evt_created_${sub}`,
    type: 'customer.subscription.created',
    livemode: true,
    data: { object: { id: sub, status: 'active', items: { data: [{ quantity: 3 }] } } },
  })
}

function mailer(behavior = 'ok') {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    if (behavior === 'throw') throw new Error('network down')
    if (behavior === 'fail') return new Response(JSON.stringify({ message: 'nope' }), { status: 500 })
    return new Response(JSON.stringify({ id: `em_${calls.length}` }), { status: 200 })
  }
  return { calls, fetchImpl }
}

async function deliver(body, { store, env = ENV, fetchImpl, logs = [] }) {
  return handleStripeWebhook(new Request('https://leftoffai.com/api/stripe/webhook', {
    method: 'POST', headers: { 'stripe-signature': sign(body) }, body,
  }), { store, webhookSecret: WEBHOOK, licenseSecret: SECRET, now: NOW, env, fetchImpl, log: (line) => logs.push(line) })
}

test('a new Founding Member gets one welcome email after the license is written', async () => {
  const store = memoryStore()
  const { calls, fetchImpl } = mailer()
  const response = await deliver(founding('cs_live_welcome00000001'), { store, fetchImpl })
  assert.deepEqual(await response.json(), { received: true, issued: true })
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.url, 'https://api.resend.com/emails')
  assert.equal(call.init.headers['idempotency-key'], 'welcome-email/cs_live_welcome00000001')
  assert.match(call.init.headers.authorization, /^Bearer re_/)
  assert.equal(call.body.from, 'Leftoff <hello@leftoffai.com>')
  assert.equal(call.body.reply_to, 'support@leftoffai.com')
  assert.deepEqual(call.body.to, ['buyer@resend.dev'])
  const record = store.dump().get('license/cs_live_welcome00000001')
  assert.ok(call.body.text.includes(record.key))
  assert.ok(call.body.html.includes(record.key))
  assert.equal(record.welcomeEmailId, 'em_1')

  // A Stripe replay does not mail again.
  const replay = await deliver(founding('cs_live_welcome00000001'), { store, fetchImpl })
  assert.equal((await replay.json()).duplicate, true)
  assert.equal(calls.length, 1)
})

test('a failed send never fails the webhook, and a replay retries it with the same idempotency key', async () => {
  for (const behavior of ['fail', 'throw']) {
    const store = memoryStore()
    const logs = []
    const bad = mailer(behavior)
    const response = await deliver(founding('cs_live_welcome00000002'), { store, fetchImpl: bad.fetchImpl, logs })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { received: true, issued: true })
    const record = store.dump().get('license/cs_live_welcome00000002')
    assert.ok(record.key)
    assert.equal(record.welcomeEmailId, undefined)
    assert.ok(logs.some((line) => line.startsWith('EMAIL_SEND_FAILED')))
    assert.ok(logs.every((line) => !line.includes(record.key) && !line.includes('re_test')))

    const good = mailer('ok')
    const replay = await deliver(founding('cs_live_welcome00000002'), { store, fetchImpl: good.fetchImpl })
    assert.equal((await replay.json()).duplicate, true)
    assert.equal(good.calls.length, 1)
    assert.equal(good.calls[0].init.headers['idempotency-key'], 'welcome-email/cs_live_welcome00000002')
    assert.equal(store.dump().get('license/cs_live_welcome00000002').welcomeEmailId, 'em_1')
  }
})

test('no send without a key, without an email, or for a revoked license', async () => {
  const none = mailer()
  const noKey = await deliver(founding('cs_live_welcome00000003'), { store: memoryStore(), env: { ...ENV, RESEND_API_KEY: undefined }, fetchImpl: none.fetchImpl })
  assert.equal(noKey.status, 200)
  const noEmail = await deliver(founding('cs_live_welcome00000004', null), { store: memoryStore(), fetchImpl: none.fetchImpl })
  assert.equal(noEmail.status, 200)
  assert.equal(none.calls.length, 0)

  const store = memoryStore()
  await deliver(founding('cs_live_welcome00000005'), { store, env: { ...ENV, RESEND_API_KEY: undefined }, fetchImpl: none.fetchImpl })
  const record = store.dump().get('license/cs_live_welcome00000005')
  await store.setJSON(`revoked/${record.licenseId}`, { at: 'x' })
  await deliver(founding('cs_live_welcome00000005'), { store, fetchImpl: none.fetchImpl })
  assert.equal(none.calls.length, 0)
})

test('a new Team subscription gets one short welcome, whichever event arrives first', async () => {
  const store = memoryStore()
  const { calls, fetchImpl } = mailer()
  const first = await deliver(teamCheckout('cs_live_teamwelcome0001', 'sub_w1'), { store, fetchImpl })
  assert.equal((await first.json()).created, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers['idempotency-key'], 'team-welcome/sub_w1')
  assert.deepEqual(calls[0].body.to, ['lead@resend.dev'])
  assert.match(calls[0].body.text, /3 seats, billed yearly/)
  assert.match(calls[0].body.text, /team\/welcome\?session_id=cs_live_teamwelcome0001/)

  await deliver(subscriptionCreated('sub_w1'), { store, fetchImpl })
  await deliver(teamCheckout('cs_live_teamwelcome0001', 'sub_w1'), { store, fetchImpl })
  assert.equal(calls.length, 1)

  // Subscription event after provisioning with no marker yet still sends once.
  const other = memoryStore()
  const quiet = mailer()
  await deliver(teamCheckout('cs_live_teamwelcome0002', 'sub_w2'), { store: other, env: { ...ENV, RESEND_API_KEY: undefined }, fetchImpl: quiet.fetchImpl })
  assert.equal(quiet.calls.length, 0)
  await deliver(subscriptionCreated('sub_w2'), { store: other, fetchImpl: quiet.fetchImpl })
  await deliver(subscriptionCreated('sub_w2'), { store: other, fetchImpl: quiet.fetchImpl })
  assert.equal(quiet.calls.length, 1)
  assert.equal(quiet.calls[0].init.headers['idempotency-key'], 'team-welcome/sub_w2')
})

test('a failed Team welcome does not fail the webhook', async () => {
  const store = memoryStore()
  const bad = mailer('throw')
  const response = await deliver(teamCheckout('cs_live_teamwelcome0003', 'sub_w3'), { store, fetchImpl: bad.fetchImpl })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).created, true)
})

test('sendResendEmail reports failures without throwing', async () => {
  const quiet = () => {}
  assert.deepEqual(await sendResendEmail({ apiKey: '', to: 'a@resend.dev', subject: 's', log: quiet }), { ok: false, reason: 'unconfigured' })
  const result = await sendResendEmail({ apiKey: 're_x', to: 'a@resend.dev', subject: 's', fetchImpl: async () => { throw new Error('x') }, log: quiet })
  assert.equal(result.ok, false)
})

test('welcome copy is signed by the team, makes only true claims, and never names a person', () => {
  const fixtures = [
    foundingWelcomeEmail({ key: 'payload.signature.secret' }),
    teamWelcomeEmail({ seats: 2, interval: 'month', welcomeUrl: 'https://leftoffai.com/team/welcome?session_id=cs_live_x' }),
    teamWelcomeEmail({ seats: 1, interval: 'year' }),
  ]
  for (const mail of fixtures) {
    for (const body of [mail.text, mail.html, mail.subject]) {
      const names = body.match(/\b[A-Z][a-z]+(?:[ -][A-Z][a-z]+)+\b/g) || []
      const allowed = new Set(['Times New Roman', 'The Leftoff', 'Your Leftoff Pro', 'Your Leftoff Team', 'Leftoff Founding Member', 'Leftoff Team', 'Founding Member', 'Privacy Policy'])
      assert.deepEqual(names.filter((name) => !allowed.has(name)), [])
      assert.doesNotMatch(body, /only you can|zero.knowledge/i)
    }
    for (const body of [mail.text, mail.html]) {
      assert.match(body, /The Leftoff team/)
      assert.match(body, /14 days/)
      assert.match(body, /full refund|refunded in full/)
      assert.match(body, /key only you hold/)
      assert.match(body, /can't read them/)
      assert.doesNotMatch(body, /could technically decrypt/)
      assert.match(body, /leftoffai\.com\/privacy/)
      assert.doesNotMatch(body, /(^|[^A-Za-z])(I|I'll|I'd|I've|my)([^A-Za-z]|$)/)
    }
  }
  const [pro, team] = fixtures
  assert.ok(pro.text.includes('payload.signature.secret'))
  assert.match(pro.text, /npx leftoff-ai login <your-key>/)
  assert.match(team.text, /team status/)
  assert.match(team.text, /team invite/)
  assert.match(team.text, /team portal/)
  assert.equal(pro.subject, 'Your Leftoff Pro key, and how to turn on sync')
})

test('the CLI hint is never wired into hooks or the installed script', () => {
  for (const file of ['src/hook/project-cli.js', 'src/hook/leftoff-hook.js', 'src/hook/engine.js', 'src/hook/pro.js', 'src/hook/team.js']) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /tips\.js|tips\.mjs|takeTip|takeHint|TIP_TEXT/, file)
  }
})

test('team portal prints the Stripe billing portal link for a team key', async () => {
  const { runTeamCommand } = await import('../src/hook/team.js')
  const { saveLicense } = await import('../src/hook/pro.js')
  const { signLicense } = await import('../src/lib/pro-core.js')
  const { remove, tempDir } = await import('../test-support/helpers.js')
  const dir = tempDir()
  try {
    const logs = []
    const warns = []
    const io = { log: (m) => logs.push(m), warn: (m) => warns.push(m) }
    assert.equal(await runTeamCommand(dir, { _: ['team', 'portal'] }, io), 1)
    saveLicense(dir, signLicense({ id: 'a1', plan: 'team', teamId: 't1' }, 'portal-secret'))
    const seen = []
    const fetchImpl = async (url, init) => {
      seen.push({ url, auth: init.headers.authorization })
      return new Response(JSON.stringify({ url: 'https://billing.stripe.com/p/session/test_abc' }), { status: 200 })
    }
    assert.equal(await runTeamCommand(dir, { _: ['team', 'portal'] }, { ...io, fetchImpl }), 0)
    assert.equal(seen[0].url, 'https://leftoffai.com/api/team?op=portal')
    assert.match(seen[0].auth, /^Bearer /)
    assert.ok(logs.includes('https://billing.stripe.com/p/session/test_abc'))
  } finally {
    remove(dir)
  }
})
