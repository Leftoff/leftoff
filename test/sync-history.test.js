import assert from 'node:assert/strict'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { signLicense, verifyLicense } from '../src/lib/pro-core.js'
import {
  MAX_SNAPSHOTS,
  historyIndexKey,
  historySnapshotKey,
  readHistoryIndex,
  readSnapshot,
} from '../src/lib/sync-history.js'

const SECRET = 'sync-history-test-secret'
const PROJECT = '11111111-2222-4333-8444-555555555555'
const OTHER_PROJECT = '99999999-2222-4333-8444-555555555555'
const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 7, 22, 0, 0)

function memoryStore() {
  const map = new Map()
  return {
    map,
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
  }
}

function proLicense() {
  const token = signLicense({ id: crypto.randomUUID(), plan: 'pro', iat: 1 }, SECRET)
  return { token, scope: verifyLicense(token, SECRET).id }
}

function call(store, token, method, body, { project = PROJECT, now = NOW, licenseStore } = {}) {
  return handleSync(new Request(`https://example.test/api/sync?project=${project}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { store, secret: SECRET, now, licenseStore })
}

const iso = (ms) => new Date(ms).toISOString()
const sealed = (name, ciphertext = 'AAAA', updatedAt = iso(NOW - DAY)) => ({ name, ciphertext, iv: 'AAAA', tag: 'AAAA', updatedAt })

async function live(store, token, opts) {
  return (await call(store, token, 'GET', undefined, opts)).json()
}

async function history(store, scope, project = PROJECT, nowMs = NOW) {
  const index = await readHistoryIndex(store, { scope, projectId: project, nowMs })
  const snaps = []
  for (const entry of index) snaps.push(await readSnapshot(store, { scope, projectId: project, id: entry.id }))
  return snaps
}

test('DELETE moves the synced copy to history, and the live copy is cleared as before', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good-next'), sealed('BRIEF.md', 'good-brief')], keyFingerprint: FP_A })
  assert.equal((await history(store, scope)).length, 0)

  const removed = await call(store, token, 'DELETE')
  assert.equal(removed.status, 200)
  assert.deepEqual(await removed.json(), { removed: ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md', 'NEXT.md'] })
  assert.deepEqual(await live(store, token), { files: [], keyFingerprint: null })

  const snaps = await history(store, scope)
  assert.equal(snaps.length, 1)
  assert.equal(snaps[0].reason, 'delete')
  assert.equal(snaps[0].keyFingerprint, FP_A)
  assert.deepEqual(snaps[0].files.map((f) => [f.name, f.ciphertext]).sort(), [['BRIEF.md', 'good-brief'], ['NEXT.md', 'good-next']])
  // The explicit index record exists under the history prefix.
  assert.ok(store.map.get(historyIndexKey(scope, PROJECT))?.snapshots?.length === 1)
  assert.ok(store.map.has(historySnapshotKey(scope, PROJECT, snaps[0].id)))
})

test('DELETE on an empty project does not create a snapshot', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  assert.equal((await call(store, token, 'DELETE')).status, 200)
  assert.equal((await history(store, scope)).length, 0)
})

test('overwrite with junk under the same fingerprint keeps the good copy in history', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good')], keyFingerprint: FP_A })
  // Stolen license learned FP_A from GET and uploads junk with a newer timestamp.
  const junk = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'junk', iso(NOW))], keyFingerprint: FP_A })
  assert.equal(junk.status, 200)
  assert.deepEqual((await junk.json()).stored, ['NEXT.md'])
  assert.equal((await live(store, token)).files[0].ciphertext, 'junk')

  const snaps = await history(store, scope)
  assert.equal(snaps.length, 1)
  assert.equal(snaps[0].reason, 'overwrite')
  assert.equal(snaps[0].files[0].ciphertext, 'good')
  assert.equal(snaps[0].keyFingerprint, FP_A)
})

test('a push that adds a new file or repeats identical content does not snapshot', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good')], keyFingerprint: FP_A })
  await call(store, token, 'PUT', { files: [sealed('BRIEF.md', 'brief')], keyFingerprint: FP_A })
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good', iso(NOW))], keyFingerprint: FP_A })
  assert.equal((await history(store, scope)).length, 0)
})

test('PUT reset:true no longer swaps the fingerprint or overwrites the copy', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good')], keyFingerprint: FP_A })
  const swap = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'junk', iso(NOW))], keyFingerprint: FP_B, reset: true })
  assert.equal(swap.status, 409)
  assert.equal((await swap.json()).error, 'key_mismatch')
  const noFp = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'junk', iso(NOW))], reset: true })
  assert.equal(noFp.status, 409)
  const got = await live(store, token)
  assert.equal(got.keyFingerprint, FP_A)
  assert.equal(got.files[0].ciphertext, 'good')
  assert.equal((await history(store, scope)).length, 0)
})

test('a far-future updatedAt is stored as server time, so the owner can push over it', async () => {
  const store = memoryStore()
  const { token } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good')], keyFingerprint: FP_A })
  const pinned = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'junk', '2099-01-01T00:00:00.000Z')], keyFingerprint: FP_A })
  assert.equal(pinned.status, 200)
  let got = await live(store, token)
  assert.equal(got.files[0].ciphertext, 'junk')
  assert.equal(got.files[0].updatedAt, iso(NOW))

  // Within 24h ahead is left alone (clock skew).
  const skew = await call(store, token, 'PUT', { files: [sealed('BRIEF.md', 'b', iso(NOW + 2 * 60 * 60 * 1000))], keyFingerprint: FP_A })
  assert.equal(skew.status, 200)

  // Owner pushes with a normal timestamp afterwards and replaces the junk.
  const owner = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'owner', iso(NOW + 60_000))], keyFingerprint: FP_A }, { now: NOW + 60_000 })
  assert.deepEqual((await owner.json()).stored, ['NEXT.md'])
  got = await live(store, token)
  assert.equal(got.files.find((f) => f.name === 'NEXT.md').ciphertext, 'owner')
  assert.equal(got.files.find((f) => f.name === 'BRIEF.md').updatedAt, iso(NOW + 2 * 60 * 60 * 1000))
})

test('a stored far-future timestamp from before the cap does not block a normal push', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  // Simulate data pinned before this change shipped.
  await store.setJSON(`${scope}/${PROJECT}/NEXT.md`, { name: 'NEXT.md', ciphertext: 'junk', iv: 'AAAA', tag: 'AAAA', updatedAt: '2099-01-01T00:00:00.000Z' })
  await store.setJSON(`${scope}/${PROJECT}/fingerprint`, { fingerprint: FP_A })
  const owner = await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'owner', iso(NOW))], keyFingerprint: FP_A })
  assert.deepEqual((await owner.json()).stored, ['NEXT.md'])
  assert.equal((await live(store, token)).files[0].ciphertext, 'owner')
  const snaps = await history(store, scope)
  assert.equal(snaps.length, 1)
  assert.equal(snaps[0].files[0].ciphertext, 'junk')
})

test('history keeps the newest 10 snapshots', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'v0')], keyFingerprint: FP_A })
  for (let i = 1; i <= 14; i += 1) {
    const t = NOW + i * 60_000
    const res = await call(store, token, 'PUT', { files: [sealed('NEXT.md', `v${i}`, iso(t))], keyFingerprint: FP_A }, { now: t })
    assert.equal(res.status, 200)
  }
  const last = NOW + 14 * 60_000
  const snaps = await history(store, scope, PROJECT, last)
  assert.equal(snaps.length, MAX_SNAPSHOTS)
  // Newest first: the snapshot taken before v14 holds v13, and v0..v3 are gone.
  assert.equal(snaps[0].files[0].ciphertext, 'v13')
  assert.equal(snaps.at(-1).files[0].ciphertext, 'v4')
  const snapBlobs = [...store.map.keys()].filter((k) => k.includes('/snap/'))
  assert.equal(snapBlobs.length, MAX_SNAPSHOTS)
})

test('history drops snapshots older than 30 days', async () => {
  const store = memoryStore()
  const { token, scope } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'old')], keyFingerprint: FP_A })
  await call(store, token, 'DELETE')
  assert.equal((await history(store, scope)).length, 1)

  const later = NOW + 31 * DAY
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'new', iso(later))], keyFingerprint: FP_A }, { now: later })
  await call(store, token, 'DELETE', undefined, { now: later + 1000 })
  const snaps = await history(store, scope, PROJECT, later + 1000)
  assert.equal(snaps.length, 1)
  assert.equal(snaps[0].files[0].ciphertext, 'new')
  const snapBlobs = [...store.map.keys()].filter((k) => k.includes('/snap/'))
  assert.equal(snapBlobs.length, 1)

  // Read-time retention also hides an expired snapshot even without a new write.
  assert.equal((await history(store, scope, PROJECT, later + 31 * DAY)).length, 0)
})

test('history is scoped to the license and project', async () => {
  const store = memoryStore()
  const mine = proLicense()
  const theirs = proLicense()
  await call(store, mine.token, 'PUT', { files: [sealed('NEXT.md', 'mine')], keyFingerprint: FP_A })
  await call(store, theirs.token, 'PUT', { files: [sealed('NEXT.md', 'theirs')], keyFingerprint: FP_B })
  await call(store, mine.token, 'PUT', { files: [sealed('NEXT.md', 'mine-2', iso(NOW))], keyFingerprint: FP_A }, { project: OTHER_PROJECT })
  await call(store, mine.token, 'DELETE')

  assert.equal((await history(store, mine.scope)).length, 1)
  assert.equal((await history(store, mine.scope))[0].files[0].ciphertext, 'mine')
  assert.equal((await history(store, theirs.scope)).length, 0)
  assert.equal((await history(store, mine.scope, OTHER_PROJECT)).length, 0)
  // The other license's live copy is untouched, and GET never exposes history.
  const theirLive = await live(store, theirs.token)
  assert.equal(theirLive.files[0].ciphertext, 'theirs')
  assert.deepEqual(Object.keys(theirLive).sort(), ['files', 'keyFingerprint'])
})

test('team: a member delete is recoverable, and another team cannot reach that history', async () => {
  const store = memoryStore()
  const licenseStore = memoryStore()
  const teamA = 'team-aaaa'
  const teamB = 'team-bbbb'
  await licenseStore.setJSON(`team/${teamA}`, { id: teamA, status: 'active', seats: 3, members: [{ id: 'a-admin' }, { id: 'a-member' }] })
  await licenseStore.setJSON(`team/${teamB}`, { id: teamB, status: 'active', seats: 3, members: [{ id: 'b-admin' }] })
  const admin = signLicense({ id: 'a-admin', plan: 'team', teamId: teamA, role: 'admin', iat: 1 }, SECRET)
  const member = signLicense({ id: 'a-member', plan: 'team', teamId: teamA, role: 'member', iat: 1 }, SECRET)
  const otherTeam = signLicense({ id: 'b-admin', plan: 'team', teamId: teamB, role: 'admin', iat: 1 }, SECRET)
  const opts = { licenseStore }

  await call(store, admin, 'PUT', { files: [sealed('NEXT.md', 'team-good')], keyFingerprint: FP_A }, opts)
  assert.equal((await call(store, member, 'DELETE', undefined, opts)).status, 200)
  assert.deepEqual(await live(store, admin, opts), { files: [], keyFingerprint: null })

  const snaps = await history(store, `team/${teamA}`)
  assert.equal(snaps.length, 1)
  assert.equal(snaps[0].files[0].ciphertext, 'team-good')
  assert.equal((await history(store, `team/${teamB}`)).length, 0)
  assert.equal((await call(store, otherTeam, 'DELETE', undefined, opts)).status, 200)
  assert.equal((await history(store, `team/${teamA}`)).length, 1)
})

test('if history cannot be saved, DELETE and overwrite are refused and the live copy stays', async () => {
  const store = memoryStore()
  const { token } = proLicense()
  await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'good')], keyFingerprint: FP_A })
  const original = store.setJSON
  store.setJSON = async (key, value) => {
    if (key.startsWith('sync-history/')) throw new Error('blobs down')
    return original(key, value)
  }
  assert.equal((await call(store, token, 'DELETE')).status, 503)
  assert.equal((await call(store, token, 'PUT', { files: [sealed('NEXT.md', 'junk', iso(NOW))], keyFingerprint: FP_A })).status, 503)
  store.setJSON = original
  assert.equal((await live(store, token)).files[0].ciphertext, 'good')
})
