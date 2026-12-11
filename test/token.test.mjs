// Run: node --test test/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signConfirmToken, verifyConfirmToken } from '../netlify/lib/newsletter-token.js'

const SECRET = 'test-secret-0123456789-0123456789-abcdef'
const OTHER = 'other-secret-0123456789-0123456789-abcdef'
const NOW = Date.UTC(2026, 11, 10, 23, 0, 0)

test('sign then verify returns the email', () => {
  const t = signConfirmToken('dev@example.com', SECRET, { now: NOW })
  const v = verifyConfirmToken(t, SECRET, { now: NOW + 1000 })
  assert.equal(v.ok, true)
  assert.equal(v.email, 'dev@example.com')
})

test('token is URL safe', () => {
  const t = signConfirmToken('dev+tag@example.com', SECRET, { now: NOW })
  assert.match(t, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  assert.equal(encodeURIComponent(t), t)
})

test('expires after the TTL (48h default)', () => {
  const t = signConfirmToken('dev@example.com', SECRET, { now: NOW })
  const before = verifyConfirmToken(t, SECRET, { now: NOW + 48 * 3600 * 1000 - 1000 })
  const after = verifyConfirmToken(t, SECRET, { now: NOW + 48 * 3600 * 1000 + 1000 })
  assert.equal(before.ok, true)
  assert.equal(after.ok, false)
  assert.equal(after.reason, 'expired')
})

test('rejects a token signed with another secret', () => {
  const t = signConfirmToken('dev@example.com', SECRET, { now: NOW })
  const v = verifyConfirmToken(t, OTHER, { now: NOW })
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'bad_signature')
})

test('rejects a tampered email', () => {
  const t = signConfirmToken('victim@example.com', SECRET, { now: NOW })
  const [p, s] = t.split('.')
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
  payload.e = 'attacker@example.com'
  const forged = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${s}`
  const v = verifyConfirmToken(forged, SECRET, { now: NOW })
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'bad_signature')
})

test('rejects a tampered expiry', () => {
  const t = signConfirmToken('dev@example.com', SECRET, { now: NOW, ttlSeconds: 60 })
  const [p, s] = t.split('.')
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
  payload.exp += 10 * 365 * 24 * 3600
  const forged = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${s}`
  assert.equal(verifyConfirmToken(forged, SECRET, { now: NOW }).reason, 'bad_signature')
})

test('rejects malformed tokens', () => {
  for (const bad of ['', 'abc', 'a.b.c', '.', 'a.', '.b', '!!!.???', null, 42]) {
    const v = verifyConfirmToken(bad, SECRET, { now: NOW })
    assert.equal(v.ok, false, String(bad))
  }
})

test('refuses a short or missing secret', () => {
  assert.throws(() => signConfirmToken('dev@example.com', 'short'))
  assert.throws(() => verifyConfirmToken('a.b', undefined))
})
