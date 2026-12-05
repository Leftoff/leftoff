import { getStore } from '@netlify/blobs'
import { withRateLimit } from '../../src/lib/rate-limit.js'
import {
  foundingCapEnabled,
  foundingForceClosed,
  foundingOffset,
  readSlots,
  summarizeSpots,
} from '../../src/lib/founding-cap.js'

export const config = { path: '/api/pro/spots' }

let cache = { at: 0, body: null, key: '' }

export async function handleSpots(req, { store, env = process.env, now = Date.now(), rate, ip } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return Response.json({ error: 'method' }, { status: 405, headers: { 'cache-control': 'no-store' } })
  }
  return withRateLimit(req, store, { bucket: 'spots', now, ip, ...rate }, async () => {
  const enabled = foundingCapEnabled(env)
  const cacheKey = `${enabled}:${foundingForceClosed(env)}:${foundingOffset(env)}`
  if (cache.body && cache.key === cacheKey && now - cache.at < 15_000) {
    return Response.json(cache.body, { headers: { 'cache-control': 'public, max-age=30' } })
  }
  if (!enabled) {
    const body = summarizeSpots(0, { enabled: false })
    return Response.json(body, { headers: { 'cache-control': 'public, max-age=30' } })
  }
  const slots = store ? await readSlots(store) : []
  const body = summarizeSpots(slots.filter(Boolean).length, {
    enabled: true,
    closedFlag: foundingForceClosed(env),
    offset: foundingOffset(env),
  })
  cache = { at: now, body, key: cacheKey }
  return Response.json(body, { headers: { 'cache-control': 'public, max-age=30' } })
  })
}

export function resetSpotsCache() {
  cache = { at: 0, body: null, key: '' }
}

export default async function spots(req, context) {
  return handleSpots(req, {
    store: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    ip: context?.ip,
  })
}
