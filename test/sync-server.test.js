import assert from 'node:assert/strict'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { issueDevLicense } from '../src/lib/pro-core.js'

const SECRET = 'sync-server-test-secret'
const PROJECT = '11111111-2222-4333-8444-555555555555'
const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)

function memoryStore() {
  const map = new Map()
  return {
    map,
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
  }
}

function call(store, token, method, body, project = PROJECT) {
  return handleSync(new Request(`https://example.test/api/sync?project=${project}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { store, secret: SECRET })
}

const sealed = (name, updatedAt = '2026-01-01T00:00:00.000Z') => ({ name, ciphertext: 'AAAA', iv: 'AAAA', tag: 'AAAA', updatedAt })

test('the server stores a key fingerprint and rejects writes made with another key', async () => {
  const store = memoryStore()
  const token = issueDevLicense(SECRET)
  assert.equal((await call(store, token, 'PUT', { files: [sealed('NEXT.md')], keyFingerprint: FP_A })).status, 200)
  const got = await (await call(store, token, 'GET')).json()
  assert.equal(got.keyFingerprint, FP_A)
  assert.equal(got.files.length, 1)
  const other = await call(store, token, 'PUT', { files: [sealed('NEXT.md', '2027-01-01T00:00:00.000Z')], keyFingerprint: FP_B })
  assert.equal(other.status, 409)
  assert.equal((await other.json()).error, 'key_mismatch')
  assert.equal((await (await call(store, token, 'GET')).json()).keyFingerprint, FP_A)
})

test('a write with no fingerprint is rejected once the project has one', async () => {
  const store = memoryStore()
  const token = issueDevLicense(SECRET)
  await call(store, token, 'PUT', { files: [sealed('NEXT.md')], keyFingerprint: FP_A })
  const legacy = await call(store, token, 'PUT', { files: [sealed('NEXT.md', '2027-01-01T00:00:00.000Z')] })
  assert.equal(legacy.status, 409)
  // An older client still works on a project that never had a fingerprint.
  const fresh = memoryStore()
  assert.equal((await call(fresh, token, 'PUT', { files: [sealed('NEXT.md')] })).status, 200)
  assert.equal((await (await call(fresh, token, 'GET')).json()).keyFingerprint, null)
})

test('DELETE clears the files and the fingerprint, and then a new key can write', async () => {
  const store = memoryStore()
  const token = issueDevLicense(SECRET)
  await call(store, token, 'PUT', { files: [sealed('NEXT.md'), sealed('BRIEF.md')], keyFingerprint: FP_A })
  const removed = await call(store, token, 'DELETE')
  assert.equal(removed.status, 200)
  const got = await (await call(store, token, 'GET')).json()
  assert.deepEqual(got, { files: [], keyFingerprint: null })
  assert.equal((await call(store, token, 'PUT', { files: [sealed('NEXT.md')], keyFingerprint: FP_B })).status, 200)
})

test('DELETE only touches the caller\'s own license and project', async () => {
  const store = memoryStore()
  const mine = issueDevLicense(SECRET)
  const theirs = issueDevLicense(SECRET)
  await call(store, mine, 'PUT', { files: [sealed('NEXT.md')], keyFingerprint: FP_A })
  await call(store, theirs, 'PUT', { files: [sealed('NEXT.md')], keyFingerprint: FP_B })
  await call(store, mine, 'DELETE')
  assert.equal((await (await call(store, theirs, 'GET')).json()).keyFingerprint, FP_B)
  assert.equal((await call(store, 'bad.token', 'DELETE')).status, 401)
  assert.equal((await call(store, mine, 'DELETE', undefined, 'not-a-project')).status, 400)
})

test('a malformed fingerprint is rejected', async () => {
  const store = memoryStore()
  const token = issueDevLicense(SECRET)
  assert.equal((await call(store, token, 'PUT', { files: [], keyFingerprint: 'nope' })).status, 400)
})
