// Founding Member spot ledger. One strongly consistent slot per seat.
// Revoked licenses release their slot, so a refund frees a spot.
export const FOUNDING_LIMIT = 100

export function slotKey(index) {
  return `founding/slot/${index}`
}

export function foundingCapEnabled(env = process.env) {
  return env.FOUNDING_CAP === '1'
}

export function foundingForceClosed(env = process.env) {
  return env.FOUNDING_CLOSED === '1'
}

export function foundingOffset(env = process.env) {
  const value = Number(env.FOUNDING_SOLD_OFFSET || 0)
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

export async function readSlots(store) {
  const slots = []
  for (let i = 1; i <= FOUNDING_LIMIT; i += 1) {
    let row = null
    try {
      row = await store.get(slotKey(i), { type: 'json', consistency: 'strong' })
    } catch {
      row = null
    }
    slots.push(row?.licenseId ? row : null)
  }
  return slots
}

export function summarizeSpots(filled, { closedFlag = false, offset = 0, enabled = true } = {}) {
  if (!enabled) return { enabled: false, sold: null, limit: FOUNDING_LIMIT, remaining: null, closed: false }
  const sold = Math.min(FOUNDING_LIMIT, filled + offset)
  const remaining = Math.max(0, FOUNDING_LIMIT - sold)
  return {
    enabled: true,
    sold,
    limit: FOUNDING_LIMIT,
    remaining,
    closed: closedFlag || remaining === 0,
  }
}

// Creates `key` only if it does not exist yet. Blobs honors If-None-Match on the edge API
// (the same call src/lib/rate-limit.js relies on). Returns true when this call created it,
// false when someone else already had, and null when the store cannot do conditional writes
// (tests, older clients), so the caller falls back to write-then-read-back.
async function createIfAbsent(store, key, value) {
  if (!(store?.client && typeof store.client.makeRequest === 'function' && store.name)) return null
  try {
    const res = await store.client.makeRequest({
      body: JSON.stringify(value),
      consistency: 'strong',
      headers: { 'content-type': 'application/json', 'if-none-match': '*' },
      key,
      method: 'put',
      storeName: store.name,
    })
    if (res.status === 412) return false
    if (res.status === 200 || res.status === 201 || res.status === 204) return true
    return null
  } catch {
    return null
  }
}

export async function claimFoundingSlot(store, { licenseId, sessionId, offset = 0 }) {
  const slots = await readSlots(store)
  // The same license asking twice (a retried webhook) keeps its slot instead of taking a second one.
  const owned = slots.findIndex((row) => row?.licenseId === licenseId)
  if (owned >= 0) return { ok: true, slot: owned + 1 }
  if (slots.filter(Boolean).length + offset >= FOUNDING_LIMIT) return { ok: false }
  for (let i = 1; i <= FOUNDING_LIMIT; i += 1) {
    if (slots[i - 1]?.licenseId) continue
    const key = slotKey(i)
    const created = await createIfAbsent(store, key, { licenseId, sessionId })
    if (created === true) return { ok: true, slot: i }
    if (created === false) {
      const winner = await store.get(key, { type: 'json', consistency: 'strong' })
      if (winner?.licenseId === licenseId) return { ok: true, slot: i }
      slots[i - 1] = winner?.licenseId ? winner : { licenseId: 'taken' }
      continue
    }
    await store.setJSON(key, { licenseId, sessionId })
    const winner = await store.get(key, { type: 'json', consistency: 'strong' })
    if (winner?.licenseId === licenseId) return { ok: true, slot: i }
    slots[i - 1] = winner?.licenseId ? winner : { licenseId: 'taken' }
  }
  return { ok: false }
}

export async function releaseFoundingSlot(store, licenseId) {
  if (!licenseId) return
  for (let i = 1; i <= FOUNDING_LIMIT; i += 1) {
    const key = slotKey(i)
    let row = null
    try {
      row = await store.get(key, { type: 'json', consistency: 'strong' })
    } catch {
      row = null
    }
    if (row?.licenseId === licenseId) await store.delete(key)
  }
}

export function logFoundingRefund(sessionId, reason, log = console.error) {
  log(`REFUND_REQUIRED session=${sessionId || 'unknown'} reason=${reason} no key issued`)
}
