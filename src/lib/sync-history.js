// Server-side version history for /api/sync. Snapshots are the encrypted blobs exactly as stored,
// so the server still cannot read them and nothing here helps rebuild a sync key.
//
// Layout (same Blobs store as the live copy, separate key prefix so live keys never collide;
// license ids and team ids are UUIDs):
//   sync-history/<scope>/<project>/index        explicit index record: { v: 1, snapshots: [...] }
//   sync-history/<scope>/<project>/snap/<id>    one snapshot: { v, id, savedAt, reason, keyFingerprint, files }
// The index is explicit because store.list({ prefix }) can return an empty set in production.
import { randomBytes } from 'node:crypto'

export const HISTORY_PREFIX = 'sync-history'
export const MAX_SNAPSHOTS = 10
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_FUTURE_MS = 24 * 60 * 60 * 1000
const MAX_INDEX_ATTEMPTS = 8

export function historyBase(scope, projectId) {
  return `${HISTORY_PREFIX}/${scope}/${projectId}`
}

export function historyIndexKey(scope, projectId) {
  return `${historyBase(scope, projectId)}/index`
}

export function historySnapshotKey(scope, projectId, id) {
  return `${historyBase(scope, projectId)}/snap/${id}`
}

// A client-sent updatedAt more than 24h ahead of server time is stored as server time, so a
// stolen license cannot pin junk in place with a far-future date.
export function capUpdatedAt(updatedAtIso, nowMs) {
  const t = Date.parse(updatedAtIso)
  if (Number.isFinite(t) && t > nowMs + MAX_FUTURE_MS) return new Date(nowMs).toISOString()
  return updatedAtIso
}

// For the "is the stored copy newer" check: a stored far-future timestamp (written before the cap
// existed) counts as server time, so the owner's normal push can replace it.
export function effectiveTimeMs(updatedAtIso, nowMs) {
  const t = Date.parse(updatedAtIso)
  if (!Number.isFinite(t)) return NaN
  return t > nowMs + MAX_FUTURE_MS ? nowMs : t
}

async function readJson(store, key) {
  try {
    return await store.get(key, { type: 'json', consistency: 'strong' })
  } catch {
    return null
  }
}

async function readWithEtag(store, key) {
  if (typeof store.getWithMetadata === 'function') {
    try {
      const entry = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' })
      return entry ? { data: entry.data ?? null, etag: entry.etag } : { data: null, etag: undefined }
    } catch {
      return { data: null, etag: undefined }
    }
  }
  return { data: await readJson(store, key), etag: undefined }
}

// Conditional write (If-Match / If-None-Match) where the store supports it, same approach as
// src/lib/rate-limit.js. Falls back to a plain write for in-memory test stores.
async function writeConditional(store, key, value, previous) {
  const onlyIfNew = !previous?.data
  const etag = previous?.etag
  if (store?.client && typeof store.client.makeRequest === 'function' && store.name) {
    const headers = { 'content-type': 'application/json' }
    if (onlyIfNew) headers['if-none-match'] = '*'
    else if (etag) headers['if-match'] = etag
    const res = await store.client.makeRequest({
      body: JSON.stringify(value),
      consistency: 'strong',
      headers,
      key,
      method: 'put',
      storeName: store.name,
    })
    if (res.status === 412) return false
    if (res.status === 200 || res.status === 201 || res.status === 204) return true
    throw new Error(`history index write failed: ${res.status}`)
  }
  const opts = onlyIfNew ? { onlyIfNew: true } : (etag ? { onlyIfMatch: etag } : {})
  const result = await store.setJSON(key, value, opts)
  return !(result && result.modified === false)
}

async function removeKey(store, key) {
  if (typeof store.delete === 'function') {
    await store.delete(key)
    return
  }
  if (typeof store.setJSON === 'function') await store.setJSON(key, null)
}

function snapshotId(nowMs) {
  return `${new Date(nowMs).toISOString().replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}`
}

function prune(entries, nowMs) {
  const valid = entries.filter((entry) => entry && typeof entry.id === 'string' && Number.isFinite(Date.parse(entry.savedAt)))
  const byNewest = [...valid].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
  const keep = []
  const drop = entries.filter((entry) => !valid.includes(entry))
  for (const entry of byNewest) {
    const age = nowMs - Date.parse(entry.savedAt)
    if (age <= RETENTION_MS && keep.length < MAX_SNAPSHOTS) keep.push(entry)
    else drop.push(entry)
  }
  return { keep, drop }
}

// Saves the current live state (files + fingerprint) as a snapshot, then prunes the index to the
// newest MAX_SNAPSHOTS within RETENTION_MS. Throws if the snapshot or index cannot be written, so
// the caller can refuse the destructive change rather than lose the only copy.
export async function saveSnapshot(store, { scope, projectId, files, keyFingerprint, reason, nowMs = Date.now() }) {
  const id = snapshotId(nowMs)
  const savedAt = new Date(nowMs).toISOString()
  await store.setJSON(historySnapshotKey(scope, projectId, id), {
    v: 1,
    id,
    savedAt,
    reason,
    keyFingerprint: keyFingerprint || null,
    files: files || [],
  })

  const indexKey = historyIndexKey(scope, projectId)
  const entry = { id, savedAt, reason, keyFingerprint: keyFingerprint || null }
  for (let attempt = 0; attempt < MAX_INDEX_ATTEMPTS; attempt += 1) {
    const previous = await readWithEtag(store, indexKey)
    const existing = Array.isArray(previous.data?.snapshots) ? previous.data.snapshots : []
    const { keep, drop } = prune([entry, ...existing.filter((item) => item?.id !== id)], nowMs)
    const written = await writeConditional(store, indexKey, { v: 1, snapshots: keep }, previous)
    if (!written) continue
    for (const old of drop) {
      if (old?.id && old.id !== id) {
        try {
          await removeKey(store, historySnapshotKey(scope, projectId, old.id))
        } catch {
          // An orphaned snapshot blob is harmless; the index no longer points at it.
        }
      }
    }
    return { id, savedAt, kept: keep.length }
  }
  throw new Error('history index write did not settle')
}

// Reads the index (for tests and a later restore command). Applies retention on read.
export async function readHistoryIndex(store, { scope, projectId, nowMs = Date.now() }) {
  const data = await readJson(store, historyIndexKey(scope, projectId))
  const entries = Array.isArray(data?.snapshots) ? data.snapshots : []
  return prune(entries, nowMs).keep
}

export async function readSnapshot(store, { scope, projectId, id }) {
  return readJson(store, historySnapshotKey(scope, projectId, id))
}
