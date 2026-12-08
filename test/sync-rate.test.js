import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { maybeAutoSync, readSyncBackoff, runProCommand } from '../src/hook/pro.js'
import { issueDevLicense, parseClientKey } from '../src/lib/pro-core.js'
import { SYNC_LIMITS, describeWait } from '../src/lib/sync-rate.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const SECRET = 'sync-rate-secret'
const PROJECT = '11111111-2222-4333-8444-555555555555'
const NOW = Date.UTC(2026, 11, 8, 15, 0, 10)

function memoryStore() {
  const map = new Map()
  let n = 0
  return {
    map,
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
      map.set(key, { value: structuredClone(value), etag: `e${++n}` })
      return { modified: true }
    },
    async delete(key) { map.delete(key) },
  }
}

function credential() {
  return parseClientKey(issueDevLicense(SECRET)).credential
}

function call(stores, { token = credential(), ip = '203.0.113.5', now = NOW, limits } = {}) {
  return handleSync(new Request(`https://leftoffai.com/api/sync?project=${PROJECT}`, {
    headers: { authorization: `Bearer ${token}`, 'x-nf-client-connection-ip': ip },
  }), { store: stores.sync, licenseStore: stores.licenses, secret: SECRET, now, rateLimits: limits })
}

function stores() {
  return { sync: memoryStore(), licenses: memoryStore() }
}

test('the default limits sit far above heavy legitimate use', () => {
  // Rapid saves on 3 machines on one license: 3 machines x 12 pushes a minute x 2 requests.
  assert.ok(SYNC_LIMITS.licensePerMinute >= 3 * 12 * 2)
  // A 30-person team behind one office IP, each pushing every 10 seconds.
  assert.ok(SYNC_LIMITS.ipPerMinute >= 30 * 6 * 2)
  assert.ok(SYNC_LIMITS.ipPerMinute >= 4 * SYNC_LIMITS.licensePerMinute)
  // 8 hours of a push (2 requests) every 15 seconds.
  assert.ok(SYNC_LIMITS.licensePerDay >= 8 * 60 * 4 * 2)
})

test('a burst of rapid saves on several machines is not limited', async () => {
  const s = stores()
  const token = credential()
  // 3 machines push at the same moment, 12 times in one minute each: 72 requests in one window.
  for (let i = 0; i < 72; i += 1) {
    const res = await call(s, { token, ip: `198.51.100.${(i % 3) + 1}`, now: NOW + i * 100 })
    assert.equal(res.status, 200, `request ${i}`)
  }
})

test('a team behind one office IP is not limited by the IP cap', async () => {
  const s = stores()
  const tokens = Array.from({ length: 30 }, () => credential())
  for (let round = 0; round < 12; round += 1) {
    for (const token of tokens) {
      const res = await call(s, { token, ip: '203.0.113.200', now: NOW + round * 1000 })
      assert.equal(res.status, 200)
    }
  }
})

test('a busy but normal hour of sync never sees a 429', async () => {
  const s = stores()
  const token = credential()
  // One request every 20 seconds for an hour: a pull at each session start and a push on each change.
  for (let i = 0; i < 180; i += 1) {
    const res = await call(s, { token, now: NOW + i * 20_000 })
    assert.equal(res.status, 200, `request ${i}`)
  }
})

test('a looping license gets 429 with a plain-English message and Retry-After', async () => {
  const s = stores()
  const token = credential()
  const limits = { ...SYNC_LIMITS, licensePerMinute: 5 }
  for (let i = 0; i < 5; i += 1) assert.equal((await call(s, { token, limits })).status, 200)
  const limited = await call(s, { token, limits })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '50')
  const body = await limited.json()
  assert.equal(body.error, 'rate_limit')
  assert.equal(body.retryAfter, 50)
  assert.match(body.message, /Too many sync requests from this license in the last minute/)
  assert.match(body.message, /Sync will work again in 50 seconds\./)
  // Another license on another network is not affected.
  assert.equal((await call(s, { limits, ip: '198.51.100.9' })).status, 200)
  // The next minute is allowed again.
  assert.equal((await call(s, { token, limits, now: NOW + 60_000 })).status, 200)
})

test('the daily license cap stops a slow loop and says when to retry', async () => {
  const s = stores()
  const token = credential()
  const limits = { ...SYNC_LIMITS, licensePerDay: 3 }
  for (let i = 0; i < 3; i += 1) assert.equal((await call(s, { token, limits, now: NOW + i * 61_000 })).status, 200)
  const limited = await call(s, { token, limits, now: NOW + 4 * 61_000 })
  assert.equal(limited.status, 429)
  const body = await limited.json()
  assert.match(body.message, /today/)
  assert.match(body.message, /about 9 hours/)
  assert.ok(Number(limited.headers.get('retry-after')) > 8 * 3600)
})

test('the per-IP limit applies before the license is checked', async () => {
  const s = stores()
  const limits = { ...SYNC_LIMITS, ipPerMinute: 3 }
  for (let i = 0; i < 3; i += 1) assert.equal((await call(s, { token: 'bogus', limits })).status, 401)
  const limited = await call(s, { token: 'bogus', limits })
  assert.equal(limited.status, 429)
  assert.match((await limited.json()).message, /from this network/)
  // No sync data was read or written for the rejected calls.
  assert.equal(s.sync.map.size, 0)
})

test('the counters store hashed ids, never a raw IP or license id', async () => {
  const s = stores()
  await call(s, { ip: '203.0.113.77' })
  const keys = [...s.licenses.map.keys()].join('\n')
  assert.doesNotMatch(keys, /203\.0\.113\.77/)
  assert.doesNotMatch(keys, /license:/)
  assert.match(keys, /ratelimit\/sync-ip\//)
  assert.match(keys, /ratelimit\/sync-license-min\//)
  assert.match(keys, /ratelimit\/sync-license-day\//)
})

test('describeWait reads naturally', () => {
  assert.equal(describeWait(1), '1 second')
  assert.equal(describeWait(42), '42 seconds')
  assert.equal(describeWait(600), '10 minutes')
  assert.equal(describeWait(5 * 3600), 'about 5 hours')
})

function rateLimitedFetch({ status = 429, headers = { 'retry-after': '30', 'content-type': 'application/json' }, body } = {}) {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method })
    const text = body === undefined
      ? JSON.stringify({ error: 'rate_limit', message: 'Too many sync requests from this license in the last minute. Your notes are safe on your machine. Sync will work again in 30 seconds.', retryAfter: 30 })
      : body
    return new Response(text, { status, headers })
  }
  return { fetchImpl, calls }
}

async function loggedInProject() {
  const dir = tempDir()
  await run(dir, ['init'])
  fs.mkdirSync(path.join(dir, '.handoff', 'state'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.handoff', 'state', 'license.json'), `${JSON.stringify({ key: issueDevLicense(SECRET) })}\n`)
  return dir
}

test('with retries used up, the CLI turns a 429 into a friendly note, backs off, and never throws', async () => {
  const dir = await loggedInProject()
  try {
    const { fetchImpl, calls } = rateLimitedFetch()
    const warnings = []
    const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn: (m) => warnings.push(m), retryBudgetMs: 0 }
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'pull'] }, io), 1)
    assert.equal(calls.length, 1)
    assert.match(warnings[0], /Sync will work again in 30 seconds/)
    assert.doesNotMatch(warnings.join('\n'), /at .*\.js:\d+/)
    const backoff = readSyncBackoff(dir)
    assert.ok(backoff && backoff.remaining > 25 && backoff.remaining <= 30)

    // While backing off, no request is sent at all.
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'push'] }, io), 1)
    assert.equal(calls.length, 1)
    assert.match(warnings[1], /Sync is paused for \d+ seconds/)
    assert.match(warnings[1], /notes are safe/)

    // Automatic sync from hooks stays quiet and sends nothing during the backoff.
    await maybeAutoSync(dir, 'session-start', { session_id: 's1' }, { fetchImpl, endpoint: 'https://sync.test/api/sync' })
    assert.equal(calls.length, 1)
  } finally {
    remove(dir)
  }
})

test('a bare 429 with no body or Retry-After still backs off for a minute', async () => {
  const dir = await loggedInProject()
  try {
    const { fetchImpl } = rateLimitedFetch({ headers: {}, body: '' })
    const warnings = []
    const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn: (m) => warnings.push(m), retryBudgetMs: 0 }
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'pull'] }, io), 1)
    assert.match(warnings[0], /Leftoff sync is busy right now\. Your notes are safe on this machine\. Sync will try again in 60 seconds\./)
    assert.ok(readSyncBackoff(dir).remaining > 55)
  } finally {
    remove(dir)
  }
})

test('sync resumes and clears the backoff once it has passed', async () => {
  const dir = await loggedInProject()
  try {
    const stateFile = path.join(dir, '.handoff', 'state', 'sync-backoff.json')
    fs.writeFileSync(stateFile, `${JSON.stringify({ until: Date.now() - 1000, strikes: 1 })}\n`)
    const s = stores()
    const fetchImpl = async (url, options) => handleSync(new Request(url, options), { store: s.sync, licenseStore: s.licenses, secret: SECRET })
    const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn() {} }
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'pull'] }, io), 0)
    assert.equal(fs.existsSync(stateFile), false)
  } finally {
    remove(dir)
  }
})

test('init stamps the package version into the copied MCP server', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const copied = fs.readFileSync(path.join(dir, '.handoff', 'hooks', 'mcp.mjs'), 'utf8')
    const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
    assert.match(copied, new RegExp(`const BUNDLED_VERSION = '${version.replaceAll('.', '\\.')}'`))
    assert.doesNotMatch(copied, /version: '0\.8\.0'/)
  } finally {
    remove(dir)
  }
})

test('a typed sync command waits out a 429 quietly and then succeeds', async () => {
  const dir = await loggedInProject()
  try {
    const s = stores()
    let calls = 0
    const fetchImpl = async (url, options) => {
      calls += 1
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'rate_limit', message: 'busy', retryAfter: 7 }), {
          status: 429,
          headers: { 'retry-after': '7', 'content-type': 'application/json' },
        })
      }
      return handleSync(new Request(url, options), { store: s.sync, licenseStore: s.licenses, secret: SECRET })
    }
    const slept = []
    const warnings = []
    const io = {
      fetchImpl,
      endpoint: 'https://sync.test/api/sync',
      log() {},
      warn: (m) => warnings.push(m),
      sleep: async (ms) => { slept.push(ms) },
    }
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'pull'] }, io), 0)
    assert.equal(warnings.length, 0)
    assert.equal(slept.length, 1)
    assert.ok(slept[0] >= 7000 && slept[0] < 8000)
    assert.equal(readSyncBackoff(dir), null)
  } finally {
    remove(dir)
  }
})

test('a typed sync command gives up quietly retrying after three 429s and says so once', async () => {
  const dir = await loggedInProject()
  try {
    const { fetchImpl, calls } = rateLimitedFetch({ headers: { 'retry-after': '2', 'content-type': 'application/json' } })
    const slept = []
    const warnings = []
    const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn: (m) => warnings.push(m), sleep: async (ms) => { slept.push(ms) } }
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'pull'] }, io), 1)
    assert.equal(calls.length, 4)
    assert.equal(slept.length, 3)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /notes are safe/)
  } finally {
    remove(dir)
  }
})

test('sync responses say how many requests are left', async () => {
  const s = stores()
  const res = await call(s, {})
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-ratelimit-limit'), String(SYNC_LIMITS.licensePerMinute))
  assert.equal(res.headers.get('x-ratelimit-remaining'), String(SYNC_LIMITS.licensePerMinute - 1))
  const bad = await call(s, { token: 'bogus' })
  assert.equal(bad.status, 401)
  assert.equal(bad.headers.get('x-ratelimit-limit'), String(SYNC_LIMITS.ipPerMinute))
})
