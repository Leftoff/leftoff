// Fixed-window per-IP limiter backed by a store (Netlify Blobs in production).
// Complements platform rate limits, which count asynchronously and can take up
// to 10 seconds to enforce. Those platform rules may also be applied per edge
// node, so they are a backup, not the source of truth. The x-ratelimit-*
// headers on responses come from this module, not from the native rule.
//
// Blobs is last-write-wins. A plain read-increment-write can overwrite a
// higher count with 1 after a stale or failed read, so increments use
// If-Match / If-None-Match (onlyIfMatch / onlyIfNew) and retry.
// A missing blob is counted as zero. A read or write failure fails open, so
// a Blobs outage cannot block a thank-you page or spots read.
import { createHash } from 'node:crypto'

export const DEFAULT_LIMIT = 10
export const DEFAULT_WINDOW_MS = 60_000
const PEPPER = 'leftoff-rate-v1'
const MAX_CAS_ATTEMPTS = 12
const PRECONDITION_FAILED = 412

export function clientIp(req, trustedIp = '') {
  // Prefer Netlify's trusted client IP from the function context (context.ip),
  // then the x-nf-client-connection-ip header Netlify sets. Do not use
  // X-Forwarded-For: the first hop is spoofable and can change between
  // hops or edges, which splits the limiter's counters.
  if (typeof trustedIp === 'string' && trustedIp.trim()) return trustedIp.trim()
  if (trustedIp && typeof trustedIp === 'object' && typeof trustedIp.ip === 'string' && trustedIp.ip.trim()) {
    return trustedIp.ip.trim()
  }
  const headers = req?.headers
  if (!headers?.get) return 'unknown'
  const direct = headers.get('x-nf-client-connection-ip') || ''
  if (direct.trim()) return direct.trim()
  return 'unknown'
}

export function hashIp(ip) {
  return createHash('sha256').update(`${PEPPER}:${ip}`).digest('hex').slice(0, 32)
}

export function windowId(now, windowMs = DEFAULT_WINDOW_MS) {
  return Math.floor(now / windowMs)
}

export function rateLimitKey(ip, bucket, now, windowMs = DEFAULT_WINDOW_MS) {
  return `ratelimit/${bucket}/${hashIp(ip)}/${windowId(now, windowMs)}`
}

export function retryAfterSeconds(now, windowMs = DEFAULT_WINDOW_MS) {
  const reset = (windowId(now, windowMs) + 1) * windowMs
  return Math.max(1, Math.ceil((reset - now) / 1000))
}

export function rateLimitedResponse(retryAfter, { limit = DEFAULT_LIMIT } = {}) {
  const seconds = Math.max(1, Number(retryAfter) || 1)
  return new Response(JSON.stringify({ error: 'rate_limit' }), {
    status: 429,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'retry-after': String(seconds),
      'x-ratelimit-limit': String(limit),
      'x-ratelimit-remaining': '0',
    },
  })
}

export function attachRateHeaders(response, result) {
  if (!response || !result || result.skipped) return response
  const headers = new Headers(response.headers)
  headers.set('x-ratelimit-limit', String(result.limit ?? DEFAULT_LIMIT))
  headers.set('x-ratelimit-remaining', String(Math.max(0, result.remaining ?? 0)))
  return new Response(response.body, { status: response.status, headers })
}

async function readRateEntry(store, key) {
  if (typeof store.getWithMetadata === 'function') {
    const entry = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' })
    return entry || null
  }
  const data = await store.get(key, { type: 'json', consistency: 'strong' })
  return data == null ? null : { data, etag: undefined }
}

async function writeRateEntry(store, key, value, previous) {
  const onlyIfNew = !previous
  const etag = previous?.etag

  // Production Netlify Blobs (including @netlify/blobs 8.x) honors If-Match /
  // If-None-Match on the edge API. The 8.x setJSON helper ignores those
  // options, so use the client when it is available.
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
    const status = res.status
    if (status === PRECONDITION_FAILED) return { written: false, mode: 'client', status }
    if (status === 200 || status === 201 || status === 204) return { written: true, mode: 'client', status }
    throw new Error(`rate-limit write failed: ${status}`)
  }

  const opts = onlyIfNew ? { onlyIfNew: true } : (etag ? { onlyIfMatch: etag } : {})
  const result = await store.setJSON(key, value, opts)
  if (result && result.modified === false) return { written: false, mode: 'setjson' }
  return { written: true, mode: 'setjson' }
}

function casBackoffMs(attempt) {
  return 8 + attempt * 12
}

export async function checkRateLimit(store, {
  ip,
  bucket,
  now = Date.now(),
  limit = DEFAULT_LIMIT,
  windowMs = DEFAULT_WINDOW_MS,
} = {}) {
  if (!store) return { ok: true, skipped: true, limit }
  const key = rateLimitKey(ip || 'unknown', bucket, now, windowMs)
  let lastCount = 0
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    let entry = null
    try {
      entry = await readRateEntry(store, key)
    } catch {
      // A read failure must not reset the counter to 1. Fail open.
      return { ok: true, skipped: true, limit }
    }
    const count = (Number(entry?.data?.count) || 0) + 1
    lastCount = Math.max(lastCount, count - 1)
    try {
      const write = await writeRateEntry(store, key, { count, at: now }, entry)
      if (!write.written) {
        await new Promise((resolve) => setTimeout(resolve, casBackoffMs(attempt)))
        continue
      }
      if (count > limit) {
        return { ok: false, count, limit, remaining: 0, retryAfter: retryAfterSeconds(now, windowMs) }
      }
      return { ok: true, count, limit, remaining: limit - count }
    } catch {
      return { ok: true, skipped: true, limit }
    }
  }
  // Heavy contention on one counter means many requests at once. If the count we last saw is
  // already at the limit, refuse; otherwise let the request through uncounted.
  if (lastCount >= limit) {
    return { ok: false, count: lastCount + 1, limit, remaining: 0, retryAfter: retryAfterSeconds(now, windowMs) }
  }
  return { ok: true, skipped: true, limit }
}

export async function withRateLimit(req, store, opts, handler) {
  const { bucket, now = Date.now(), limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW_MS, ip } = opts || {}
  if (!bucket) return handler()
  const result = await checkRateLimit(store, {
    ip: clientIp(req, ip),
    bucket,
    now,
    limit,
    windowMs,
  })
  if (!result.ok) return rateLimitedResponse(result.retryAfter, { limit: result.limit })
  const response = await handler()
  return attachRateHeaders(response, result)
}

export async function enforceRateLimit(req, store, opts = {}) {
  const result = await checkRateLimit(store, {
    ip: clientIp(req, opts.ip),
    bucket: opts.bucket,
    now: opts.now,
    limit: opts.limit,
    windowMs: opts.windowMs,
  })
  if (result.ok) return null
  return rateLimitedResponse(result.retryAfter, { limit: result.limit })
}
