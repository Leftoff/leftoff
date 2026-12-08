// Rate limits for /api/sync.
//
// Normal use: a pull when a session starts (1 request) and a push when the notes change
// (a GET then a PUT, 2 requests). The Stop hook pushes at most once per 5 seconds per session.
// Heavy legitimate use, all of which stays under these numbers:
//   - one person saving as fast as the hook allows on 3 machines: 3 x 12 pushes x 2 = 72 a minute
//   - a 30-person Team behind one office IP, each saving every 10 seconds: about 360 a minute
//   - a full working day of rapid saves on several machines: well under 5,000 requests
// The per-minute caps are fixed windows, so a burst of up to the whole cap in a few seconds is fine.
// What they stop is a client stuck in a loop, or a flood, from draining the Netlify credit pool,
// which pauses the whole site if it runs out.
import { checkRateLimit, clientIp } from './rate-limit.js'

export const SYNC_LIMITS = Object.freeze({
  // Per client IP, checked before the license is read, so floods with bad keys are cut off too.
  // Set far above the per-license cap so a team in one office never shares a tight limit.
  ipPerMinute: 600,
  // Per license (one Pro buyer on all their machines, or one Team member).
  licensePerMinute: 120,
  licensePerDay: 5000,
})

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

export function describeWait(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 1))
  if (s < 90) return `${s} second${s === 1 ? '' : 's'}`
  const minutes = Math.ceil(s / 60)
  if (minutes < 90) return `${minutes} minutes`
  const hours = Math.ceil(minutes / 60)
  return `about ${hours} hour${hours === 1 ? '' : 's'}`
}

export function syncRateLimitedResponse(result, scope) {
  const retryAfter = Math.max(1, Number(result.retryAfter) || 60)
  const who = scope === 'ip' ? 'this network' : 'this license'
  const window = result.windowMs === DAY_MS ? 'today' : 'in the last minute'
  const message = `Too many sync requests from ${who} ${window}. Your notes are safe on your machine. Sync will work again in ${describeWait(retryAfter)}.`
  return new Response(JSON.stringify({ error: 'rate_limit', message, retryAfter }), {
    status: 429,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'retry-after': String(retryAfter),
      'x-ratelimit-limit': String(result.limit),
      'x-ratelimit-remaining': '0',
    },
  })
}

// Returns a 429 Response when the IP is over its limit, otherwise null.
export async function limitSyncIp(req, store, { ip, now = Date.now(), limits = SYNC_LIMITS, onResult } = {}) {
  if (!store) return null
  const result = await checkRateLimit(store, {
    ip: clientIp(req, ip),
    bucket: 'sync-ip',
    now,
    limit: limits.ipPerMinute,
    windowMs: MINUTE_MS,
  })
  if (typeof onResult === 'function') onResult(result)
  return result.ok ? null : syncRateLimitedResponse({ ...result, windowMs: MINUTE_MS }, 'ip')
}

// Returns a 429 Response when the license is over its minute or day limit, otherwise null.
// The license id is used as the counter key; it is hashed before it is stored.
export async function limitSyncLicense(store, licenseId, { now = Date.now(), limits = SYNC_LIMITS, onResult } = {}) {
  if (!store || !licenseId) return null
  const id = `license:${licenseId}`
  const [minute, day] = await Promise.all([
    checkRateLimit(store, { ip: id, bucket: 'sync-license-min', now, limit: limits.licensePerMinute, windowMs: MINUTE_MS }),
    checkRateLimit(store, { ip: id, bucket: 'sync-license-day', now, limit: limits.licensePerDay, windowMs: DAY_MS }),
  ])
  if (typeof onResult === 'function') onResult(minute)
  if (!day.ok) return syncRateLimitedResponse({ ...day, windowMs: DAY_MS }, 'license')
  if (!minute.ok) return syncRateLimitedResponse({ ...minute, windowMs: MINUTE_MS }, 'license')
  return null
}
