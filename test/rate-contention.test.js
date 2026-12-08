import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRateLimit } from '../src/lib/rate-limit.js'

test('a counter that is already full refuses even when every write loses the race', async () => {
  const store = {
    async getWithMetadata() { return { data: { count: 50 }, etag: 'e1' } },
    async setJSON() { return { modified: false } },
  }
  const result = await checkRateLimit(store, { ip: '203.0.113.1', bucket: 't', limit: 50, now: Date.UTC(2026, 0, 1) })
  assert.equal(result.ok, false)
  assert.ok(result.retryAfter > 0)
})

test('a counter under its limit lets a request through when every write loses the race', async () => {
  const store = {
    async getWithMetadata() { return { data: { count: 3 }, etag: 'e1' } },
    async setJSON() { return { modified: false } },
  }
  const result = await checkRateLimit(store, { ip: '203.0.113.1', bucket: 't', limit: 50, now: Date.UTC(2026, 0, 1) })
  assert.equal(result.ok, true)
})
