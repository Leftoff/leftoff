import assert from 'node:assert/strict'
import test from 'node:test'
import { handleProKey, licenseRecordKey } from '../src/lib/stripe-license.js'
import { handleTeamHttp } from '../src/lib/team-http.js'
import { handleSpots, resetSpotsCache } from '../netlify/functions/spots.js'
import {
  checkRateLimit,
  clientIp,
  enforceRateLimit,
  hashIp,
  rateLimitKey,
  retryAfterSeconds,
} from '../src/lib/rate-limit.js'

const SESSION = 'cs_live_abcdefghijklmnopqrstuvwxyz'
const TEAM_SESSION = 'cs_live_teamkey000000000001'
const NOW = Date.UTC(2026, 11, 4, 20, 0, 0)

function memoryStore() {
  const map = new Map()
  let n = 0
  return {
    async get(key) { return map.has(key) ? structuredClone(map.get(key).value) : null },
    async getWithMetadata(key) {
      if (!map.has(key)) return null
      const row = map.get(key)
      return { data: structuredClone(row.value), etag: row.etag, metadata: {} }
    },
    async setJSON(key, value, opts = {}) {
      const existing = map.get(key)
      if (opts.onlyIfNew && existing) return { modified: false }
      if (opts.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false }
      const etag = `etag-${++n}`
      map.set(key, { value: structuredClone(value), etag })
      return { modified: true, etag }
    },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function req(url, { method = 'GET', ip = '203.0.113.10', headers = {} } = {}) {
  return new Request(url, {
    method,
    headers: {
      'x-nf-client-connection-ip': ip,
      ...headers,
    },
  })
}

test('IPs are hashed and windows reset on the minute', () => {
  assert.equal(clientIp(req('https://leftoffai.com/api/pro/key')), '203.0.113.10')
  assert.equal(clientIp(req('https://leftoffai.com/api/pro/key'), '198.51.100.7'), '198.51.100.7')
  assert.equal(clientIp(req('https://leftoffai.com/api/pro/key'), { ip: '198.51.100.8' }), '198.51.100.8')
  // X-Forwarded-For is not trusted, even when it is the only IP header.
  assert.equal(clientIp(new Request('https://leftoffai.com/api/pro/key', {
    headers: { 'x-forwarded-for': '198.51.100.9, 10.0.0.1' },
  })), 'unknown')
  assert.equal(clientIp(new Request('https://leftoffai.com/api/pro/key', {
    headers: {
      'x-nf-client-connection-ip': '203.0.113.10',
      'x-forwarded-for': '198.51.100.9, 10.0.0.1',
    },
  })), '203.0.113.10')
  // A spoofed X-Forwarded-For cannot override context.ip.
  assert.equal(clientIp(new Request('https://leftoffai.com/api/pro/key', {
    headers: { 'x-forwarded-for': '198.51.100.9' },
  }), '203.0.113.10'), '203.0.113.10')
  assert.notEqual(hashIp('203.0.113.10'), '203.0.113.10')
  assert.equal(hashIp('203.0.113.10').length, 32)
  assert.match(rateLimitKey('203.0.113.10', 'pro-key', NOW), /^ratelimit\/pro-key\/[0-9a-f]{32}\/\d+$/)
  assert.equal(retryAfterSeconds(NOW), 60)
  assert.equal(retryAfterSeconds(NOW + 45_000), 15)
})

test('the fixed-window counter allows 10 and then 429s with Retry-After', async () => {
  const store = memoryStore()
  for (let i = 0; i < 10; i += 1) {
    const result = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW + i * 100, limit: 10 })
    assert.equal(result.ok, true)
  }
  const blocked = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW + 1_000, limit: 10 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.retryAfter, 59)
  const response = await enforceRateLimit(req('https://leftoffai.com/api/pro/key'), store, {
    bucket: 'pro-key',
    now: NOW + 1_000,
    limit: 10,
  })
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), '59')
  assert.deepEqual(await response.json(), { error: 'rate_limit' })

  const otherIp = await checkRateLimit(store, { ip: '198.51.100.9', bucket: 'pro-key', now: NOW, limit: 10 })
  assert.equal(otherIp.ok, true)
  const nextWindow = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW + 60_000, limit: 10 })
  assert.equal(nextWindow.ok, true)
})

test('the limiter fails open if the store cannot write', async () => {
  const brokenWrite = {
    async get() { return { count: 2 } },
    async setJSON() { throw new Error('blobs down') },
  }
  const result = await checkRateLimit(brokenWrite, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
  assert.equal(result.ok, true)
  assert.equal(result.skipped, true)
})

test('a missing blob is treated as zero, not a skip', async () => {
  const store = {
    map: new Map(),
    n: 0,
    async get(key) {
      return this.map.has(key) ? this.map.get(key).value : null
    },
    async getWithMetadata(key) {
      if (!this.map.has(key)) return null
      const row = this.map.get(key)
      return { data: row.value, etag: row.etag, metadata: {} }
    },
    async setJSON(key, value, opts = {}) {
      const existing = this.map.get(key)
      if (opts.onlyIfNew && existing) return { modified: false }
      if (opts.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false }
      const etag = `etag-${++this.n}`
      this.map.set(key, { value, etag })
      return { modified: true, etag }
    },
  }
  for (let i = 0; i < 10; i += 1) {
    const result = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
    assert.equal(result.ok, true)
    assert.equal(result.skipped, undefined)
  }
  const blocked = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
  assert.equal(blocked.ok, false)
})

test('a failed blob read fails open and does not reset the counter', async () => {
  const store = memoryStore()
  for (let i = 0; i < 4; i += 1) {
    const result = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
    assert.equal(result.ok, true)
    assert.equal(result.count, i + 1)
  }
  const broken = {
    async getWithMetadata() { throw new Error('blobs down') },
    async setJSON() { throw new Error('should not write after a failed read') },
  }
  const skipped = await checkRateLimit(broken, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
  assert.equal(skipped.ok, true)
  assert.equal(skipped.skipped, true)
  const resumed = await checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.count, 5)
})

test('compare-and-swap retries keep a consistent count under concurrent increments', async () => {
  const inner = memoryStore()
  let inflight = 0
  const store = {
    async getWithMetadata(key) {
      const entry = await inner.getWithMetadata(key)
      // Yield so overlapping increments both see the same snapshot.
      await new Promise((resolve) => setTimeout(resolve, 5))
      return entry
    },
    async setJSON(key, value, opts) {
      inflight += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      const result = await inner.setJSON(key, value, opts)
      inflight -= 1
      return result
    },
  }
  const results = await Promise.all(Array.from({ length: 12 }, () => (
    checkRateLimit(store, { ip: '203.0.113.10', bucket: 'pro-key', now: NOW, limit: 10 })
  )))
  const allowed = results.filter((result) => result.ok && !result.skipped)
  const blocked = results.filter((result) => !result.ok)
  assert.equal(allowed.length, 10)
  assert.equal(blocked.length, 2)
  const stored = await inner.get(rateLimitKey('203.0.113.10', 'pro-key', NOW))
  assert.equal(stored.count, 12)
})

test('GET /api/pro/key rate-limits before looking up a session, and still serves a ready key', async () => {
  const store = memoryStore()
  await store.setJSON(licenseRecordKey(SESSION), { key: 'lk_test_ready', licenseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' })
  const url = `https://leftoffai.com/api/pro/key?session_id=${SESSION}`
  for (let i = 0; i < 10; i += 1) {
    const response = await handleProKey(req(url), { store, now: NOW })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ready', key: 'lk_test_ready' })
  }
  const limited = await handleProKey(req(url), { store, now: NOW + 500 })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '60')
  const junk = await handleProKey(req('https://leftoffai.com/api/pro/key'), { store, now: NOW + 500 })
  assert.equal(junk.status, 429)
  const later = await handleProKey(req(url), { store, now: NOW + 60_000 })
  assert.equal(later.status, 200)
  const head = await handleProKey(req('https://leftoffai.com/api/pro/key', { method: 'HEAD' }), { store, now: NOW + 60_000 })
  assert.equal(head.status, 400)
})

test('GET /api/team?op=key rejects junk session ids and rate-limits', async () => {
  const store = memoryStore()
  const env = { TEAM_ENABLED: '1', TEAM_LIVE: '1' }
  for (const bad of ['', 'abc', 'cs_live_', `${TEAM_SESSION}/x`]) {
    const response = await handleTeamHttp(
      req(`https://leftoffai.com/api/team?op=key&session_id=${encodeURIComponent(bad)}`),
      { store, env, now: NOW, rate: { limit: 100 } },
    )
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'session_id' })
  }
  await store.setJSON(`team-session/${TEAM_SESSION}`, { key: 'lk_team_ready', teamId: 'team_1' })
  const ready = await handleTeamHttp(
    req(`https://leftoffai.com/api/team?op=key&session_id=${TEAM_SESSION}`),
    { store, env, now: NOW, rate: { limit: 100 } },
  )
  assert.equal(ready.status, 200)
  assert.deepEqual(await ready.json(), { status: 'ready', key: 'lk_team_ready', teamId: 'team_1' })

  const tight = memoryStore()
  for (let i = 0; i < 10; i += 1) {
    const response = await handleTeamHttp(
      req(`https://leftoffai.com/api/team?op=key&session_id=${TEAM_SESSION}`),
      { store: tight, env, now: NOW },
    )
    assert.equal(response.status, 202)
  }
  const limited = await handleTeamHttp(
    req(`https://leftoffai.com/api/team?op=key&session_id=${TEAM_SESSION}`),
    { store: tight, env, now: NOW + 200 },
  )
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '60')
})

test('GET /api/pro/spots has a light per-IP limit', async () => {
  resetSpotsCache()
  const store = memoryStore()
  const url = 'https://leftoffai.com/api/pro/spots'
  for (let i = 0; i < 10; i += 1) {
    const response = await handleSpots(req(url), { store, env: {}, now: NOW + i })
    assert.equal(response.status, 200)
  }
  const limited = await handleSpots(req(url), { store, env: {}, now: NOW + 20 })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '60')
  resetSpotsCache()
})
