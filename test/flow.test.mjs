// End-to-end flow tests with a fake Resend API and an in-memory blob store.
// No network calls. Run: node --test test/token.test.mjs test/flow.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleSubscribe } from '../netlify/functions/newsletter-subscribe.js'
import { handleConfirm } from '../netlify/functions/newsletter-confirm.js'

const SEGMENT = 'seg-handoff-123'
const ENV = {
  RESEND_API_KEY: 're_test',
  NEWSLETTER_SIGNING_SECRET: 'test-secret-0123456789-0123456789-abcdef',
  RESEND_SEGMENT_ID: SEGMENT,
  SITE_URL: 'https://leftoffai.com',
}

function memoryStore() {
  const m = new Map()
  return {
    m,
    async get(k) { return m.has(k) ? structuredClone(m.get(k)) : null },
    async setJSON(k, v) { m.set(k, structuredClone(v)) },
  }
}

// Minimal fake of the Resend REST API.
function fakeResend() {
  const contacts = new Map() // email -> { id, unsubscribed, segments:Set }
  const sent = []
  let n = 0
  const resp = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url)
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    if (u.pathname === '/emails' && method === 'POST') {
      sent.push(body)
      return resp(200, { id: `email-${++n}` })
    }
    const m = u.pathname.match(/^\/contacts(?:\/([^/]+))?(?:\/segments(?:\/([^/]+))?)?$/)
    if (u.pathname === '/contacts' && method === 'POST') {
      const email = body.email
      if (contacts.has(email)) return resp(422, { message: 'exists' })
      contacts.set(email, { id: `c-${++n}`, email, unsubscribed: !!body.unsubscribed, segments: new Set() })
      return resp(201, { object: 'contact', id: contacts.get(email).id })
    }
    if (m && m[1]) {
      const key = decodeURIComponent(m[1])
      const c = contacts.get(key) || [...contacts.values()].find((x) => x.id === key)
      const isSegList = u.pathname.includes('/segments')
      if (!c) return resp(404, { message: 'not found' })
      if (isSegList && m[2] && method === 'POST') {
        c.segments.add(decodeURIComponent(m[2]))
        return resp(200, { id: m[2] })
      }
      if (isSegList && method === 'GET') {
        return resp(200, { object: 'list', data: [...c.segments].map((id) => ({ id, name: 'x' })) })
      }
      if (!isSegList && method === 'GET') {
        return resp(200, { object: 'contact', id: c.id, email: c.email, unsubscribed: c.unsubscribed })
      }
      if (!isSegList && method === 'PATCH') {
        if (typeof body.unsubscribed === 'boolean') c.unsubscribed = body.unsubscribed
        return resp(200, { object: 'contact', id: c.id })
      }
    }
    return resp(400, { message: `unhandled ${method} ${u.pathname}` })
  }
  return { contacts, sent, fetchImpl }
}

function post(path, fields, headers = {}) {
  return new Request(`https://leftoffai.com${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  })
}

function tokenFromEmail(mail) {
  const m = mail.text.match(/token=([A-Za-z0-9_.-]+)/)
  return decodeURIComponent(m[1])
}

test('new signup: pending contact, confirmation email, check-email redirect', async () => {
  const r = fakeResend()
  const store = memoryStore()
  const res = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'Dev@Example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl, context: { ip: '1.1.1.1' } })
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), 'https://leftoffai.com/newsletter/check-email/')
  const c = r.contacts.get('dev@example.com')
  assert.ok(c, 'contact created')
  assert.equal(c.unsubscribed, true, 'new contact is pending (unsubscribed)')
  assert.equal(c.segments.size, 0, 'not in segment before confirming')
  assert.equal(r.sent.length, 1)
  assert.equal(r.sent[0].from, 'The Handoff by Leftoff <support@leftoffai.com>')
  assert.match(r.sent[0].text, /\/api\/newsletter\/confirm\?token=/)
  assert.match(r.sent[0].text, /\{\{POSTAL_ADDRESS\}\}/)
})

test('honeypot hit: fake success, nothing created or sent', async () => {
  const r = fakeResend()
  const res = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'bot@example.com', consent: 'yes', 'bot-field': 'spam' }), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.equal(res.headers.get('location'), 'https://leftoffai.com/newsletter/check-email/')
  assert.equal(r.contacts.size, 0)
  assert.equal(r.sent.length, 0)
})

test('invalid email and missing consent are rejected', async () => {
  const r = fakeResend()
  const bad = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'not-an-email', consent: 'yes' }), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.match(bad.headers.get('location'), /#error-invalid$/)
  const noc = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'a@example.com' }), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.match(noc.headers.get('location'), /#error-consent$/)
  assert.equal(r.sent.length, 0)
})

test('repeat submit within cooldown sends only one confirmation', async () => {
  const r = fakeResend()
  const store = memoryStore()
  const now = Date.now()
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'a@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl, now })
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'a@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl, now: now + 60_000 })
  assert.equal(r.sent.length, 1)
})

test('per-IP hourly limit', async () => {
  const r = fakeResend()
  const store = memoryStore()
  let last
  for (let i = 0; i < 6; i++) {
    last = await handleSubscribe(post('/api/newsletter/subscribe', { email: `u${i}@example.com`, consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl, context: { ip: '9.9.9.9' } })
  }
  assert.equal(last.status, 303)
  assert.match(last.headers.get('location'), /#error-rate$/)
  assert.equal(r.sent.length, 5)
})

test('confirm: GET shows button and changes nothing; POST subscribes and adds to segment', async () => {
  const r = fakeResend()
  const store = memoryStore()
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'dev@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl })
  const token = tokenFromEmail(r.sent[0])

  const g = await handleConfirm(new Request(`https://leftoffai.com/api/newsletter/confirm?token=${token}`), { env: ENV, store, fetchImpl: r.fetchImpl })
  assert.equal(g.status, 200)
  assert.match(await g.text(), /Confirm subscription/)
  assert.equal(r.contacts.get('dev@example.com').unsubscribed, true, 'GET must not confirm')
  assert.equal(r.contacts.get('dev@example.com').segments.size, 0)

  const p = await handleConfirm(post('/api/newsletter/confirm', { token }), { env: ENV, store, fetchImpl: r.fetchImpl })
  assert.equal(p.status, 303)
  assert.equal(p.headers.get('location'), 'https://leftoffai.com/newsletter/confirmed/')
  const c = r.contacts.get('dev@example.com')
  assert.equal(c.unsubscribed, false)
  assert.ok(c.segments.has(SEGMENT))
})

test('already-confirmed address gets no new confirmation email', async () => {
  const r = fakeResend()
  const store = memoryStore()
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'dev@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl })
  await handleConfirm(post('/api/newsletter/confirm', { token: tokenFromEmail(r.sent[0]) }), { env: ENV, store, fetchImpl: r.fetchImpl })
  const later = Date.now() + 60 * 60 * 1000
  const res = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'dev@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl, now: later })
  assert.equal(res.headers.get('location'), 'https://leftoffai.com/newsletter/check-email/')
  assert.equal(r.sent.length, 1)
})

test('confirmed, then globally unsubscribed: old link cannot resubscribe', async () => {
  const r = fakeResend()
  const store = memoryStore()
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'dev@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl })
  const token = tokenFromEmail(r.sent[0])
  await handleConfirm(post('/api/newsletter/confirm', { token }), { env: ENV, store, fetchImpl: r.fetchImpl })
  r.contacts.get('dev@example.com').unsubscribed = true // user clicked unsubscribe in a broadcast
  const p = await handleConfirm(post('/api/newsletter/confirm', { token }), { env: ENV, store, fetchImpl: r.fetchImpl })
  assert.match(p.headers.get('location'), /confirm-problem\/#unsubscribed$/)
  assert.equal(r.contacts.get('dev@example.com').unsubscribed, true)
})

test('existing globally-subscribed contact (not from newsletter) is left subscribed and added to segment on confirm', async () => {
  const r = fakeResend()
  r.contacts.set('old@example.com', { id: 'c-old', email: 'old@example.com', unsubscribed: false, segments: new Set(['general']) })
  const store = memoryStore()
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'old@example.com', consent: 'yes' }), { env: ENV, store, fetchImpl: r.fetchImpl })
  assert.equal(r.contacts.get('old@example.com').unsubscribed, false, 'subscribe step never flips an existing contact')
  await handleConfirm(post('/api/newsletter/confirm', { token: tokenFromEmail(r.sent[0]) }), { env: ENV, store, fetchImpl: r.fetchImpl })
  assert.ok(r.contacts.get('old@example.com').segments.has(SEGMENT))
  assert.ok(r.contacts.get('old@example.com').segments.has('general'))
})

test('tampered or expired token goes to problem page', async () => {
  const r = fakeResend()
  const bad = await handleConfirm(new Request('https://leftoffai.com/api/newsletter/confirm?token=abc.def'), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.match(bad.headers.get('location'), /confirm-problem\/#invalid$/)
  await handleSubscribe(post('/api/newsletter/subscribe', { email: 'dev@example.com', consent: 'yes' }), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  const token = tokenFromEmail(r.sent[0])
  const exp = await handleConfirm(post('/api/newsletter/confirm', { token }), { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl, now: Date.now() + 49 * 3600 * 1000 })
  assert.match(exp.headers.get('location'), /confirm-problem\/#expired$/)
})

test('missing env: 503 unavailable, nothing sent', async () => {
  const r = fakeResend()
  const res = await handleSubscribe(post('/api/newsletter/subscribe', { email: 'a@example.com', consent: 'yes' }), { env: { ...ENV, RESEND_SEGMENT_ID: '' }, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.equal(res.status, 303)
  assert.match(res.headers.get('location'), /#error-unavailable$/)
  assert.equal(r.sent.length, 0)
  assert.equal(r.contacts.size, 0)
})

test('daily confirmation budget stops sends', async () => {
  const r = fakeResend()
  const store = memoryStore()
  const env = { ...ENV, NEWSLETTER_DAILY_EMAIL_BUDGET: '2' }
  const locs = []
  for (let i = 0; i < 3; i++) {
    const res = await handleSubscribe(post('/api/newsletter/subscribe', { email: `b${i}@example.com`, consent: 'yes' }), { env, store, fetchImpl: r.fetchImpl, context: { ip: `2.2.2.${i}` } })
    locs.push(res.headers.get('location'))
  }
  assert.equal(r.sent.length, 2)
  assert.match(locs[2], /#error-unavailable$/)
})

test('JSON clients get JSON instead of redirects', async () => {
  const r = fakeResend()
  const req = new Request('https://leftoffai.com/api/newsletter/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email: 'j@example.com', consent: 'yes' }),
  })
  const res = await handleSubscribe(req, { env: ENV, store: memoryStore(), fetchImpl: r.fetchImpl })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, outcome: 'check-email' })
})
