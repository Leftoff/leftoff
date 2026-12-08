import { getStore } from '@netlify/blobs'
import { MAX_CIPHERTEXT, SYNC_FILES, verifyLicense } from '../../src/lib/pro-core.js'
import { isLicenseRevoked } from '../../src/lib/stripe-license.js'
import { assertTeamAccess, syncScopeForLicense } from '../../src/lib/team-core.js'
import { capUpdatedAt, effectiveTimeMs, saveSnapshot } from '../../src/lib/sync-history.js'
import { limitSyncIp, limitSyncLicense } from '../../src/lib/sync-rate.js'

export const config = {
  path: '/api/sync',
  // Native Netlify rule: blocks a flood at the edge before the function runs, so it costs no compute.
  // Same number as the app's per-IP cap. The app limiter gives the friendly 429 and the per-license caps.
  rateLimit: { windowLimit: 600, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function isProjectId(value) {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)
}

const FINGERPRINT_RE = /^[a-f0-9]{64}$/

async function readJson(store, key) {
  try {
    return await store.get(key, { type: 'json', consistency: 'strong' })
  } catch {
    return null
  }
}

async function removeKey(store, key) {
  if (typeof store.delete === 'function') {
    await store.delete(key)
    return
  }
  if (typeof store.setJSON === 'function') await store.setJSON(key, null)
}

// Adds x-ratelimit-* headers for the tightest limit this request was counted against.
export async function handleSync(req, opts = {}) {
  const counted = []
  const response = await handleSyncCore(req, { ...opts, onRate: (result) => { if (result && !result.skipped) counted.push(result) } })
  if (!counted.length || response.status === 429) return response
  const tightest = counted.reduce((a, b) => ((b.remaining ?? 0) < (a.remaining ?? 0) ? b : a))
  const headers = new Headers(response.headers)
  headers.set('x-ratelimit-limit', String(tightest.limit))
  headers.set('x-ratelimit-remaining', String(Math.max(0, tightest.remaining ?? 0)))
  return new Response(response.body, { status: response.status, headers })
}

async function handleSyncCore(req, { store, secret, licenseStore, rateStore, ip, rateLimits, onRate, now = Date.now() } = {}) {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') return json({ error: 'method' }, 405)
  const licenseSecret = secret ?? process.env.LEFTOFF_LICENSE_SECRET
  if (!licenseSecret) return json({ error: 'server_unconfigured' }, 500)
  // Rate limits run before any sync work. The counters live in the licenses store.
  const limiter = rateStore === undefined ? licenseStore : rateStore
  const ipLimited = await limitSyncIp(req, limiter, { ip, now, limits: rateLimits, onResult: onRate })
  if (ipLimited) return ipLimited
  const header = req.headers.get('authorization') || ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const license = verifyLicense(token, licenseSecret)
  if (!license) return json({ error: 'unauthorized' }, 401)
  const licenseLimited = await limitSyncLicense(limiter, license.id, { now, limits: rateLimits, onResult: onRate })
  if (licenseLimited) return licenseLimited

  // Refunded or disputed licenses are cut off. Strongly consistent, and fail closed.
  if (licenseStore) {
    try {
      if (await isLicenseRevoked(licenseStore, license.id)) return json({ error: 'license_revoked' }, 403)
      if (license.plan === 'team') {
        const access = await assertTeamAccess(licenseStore, license, Date.now())
        if (!access.ok) return json({ error: access.error }, 403)
      }
    } catch {
      return json({ error: 'revocation_check_failed' }, 503)
    }
  } else if (license.plan === 'team') {
    return json({ error: 'team_unconfigured' }, 503)
  }

  const projectId = new URL(req.url).searchParams.get('project')
  if (!isProjectId(projectId)) return json({ error: 'project' }, 400)
  const prefix = `${syncScopeForLicense(license)}/${projectId}/`
  const fingerprintKey = `${prefix}fingerprint`

  const scope = syncScopeForLicense(license)

  // Reads the live copy (files + fingerprint) by known keys, never via store.list.
  async function readLive() {
    const files = []
    for (const name of SYNC_FILES) {
      let data = null
      try {
        data = await store.get(`${prefix}${name}`, { type: 'json', consistency: 'strong' })
      } catch {
        data = null
      }
      if (data?.name) files.push(data)
    }
    const meta = await readJson(store, fingerprintKey)
    const keyFingerprint = typeof meta?.fingerprint === 'string' ? meta.fingerprint : null
    return { files, keyFingerprint }
  }

  // Copies the live state to history before a delete or overwrite. Returns false if history
  // could not be saved; the caller then refuses the destructive change.
  async function snapshotLive(live, reason) {
    if (!live.files.length && !live.keyFingerprint) return true
    try {
      await saveSnapshot(store, {
        scope,
        projectId,
        files: live.files,
        keyFingerprint: live.keyFingerprint,
        reason,
        nowMs: now,
      })
      return true
    } catch {
      return false
    }
  }

  if (req.method === 'DELETE') {
    const live = await readLive()
    if (!(await snapshotLive(live, 'delete'))) return json({ error: 'history_unavailable' }, 503)
    for (const name of SYNC_FILES) await removeKey(store, `${prefix}${name}`)
    await removeKey(store, fingerprintKey)
    return json({ removed: [...SYNC_FILES] })
  }

  if (req.method === 'GET') {
    // Read known files by key. store.list({ prefix }) can return an empty
    // set in the production function runtime even after a successful PUT.
    const { files, keyFingerprint } = await readLive()
    return json({ files, keyFingerprint })
  }

  let body
  try {
    body = await req.json()
  } catch {
    return json({ error: 'json' }, 400)
  }
  const incoming = typeof body?.keyFingerprint === 'string' ? body.keyFingerprint : ''
  if (incoming && !FINGERPRINT_RE.test(incoming)) return json({ error: 'fingerprint' }, 400)
  const meta = await readJson(store, fingerprintKey)
  const storedFingerprint = typeof meta?.fingerprint === 'string' ? meta.fingerprint : ''
  // Once a project has a key fingerprint, every write must prove which key it used. A write with
  // no fingerprint (an older client) would put ciphertext under another key into the project.
  // body.reset is ignored: no shipped client sends it, and it let a stolen license swap the
  // project's key fingerprint and overwrite the synced copy.
  if (storedFingerprint && incoming !== storedFingerprint) {
    return json({ error: 'key_mismatch' }, 409)
  }

  const files = Array.isArray(body?.files) ? body.files : []
  // At most one entry per synced file. This keeps one request from fanning out into many writes.
  if (files.length > SYNC_FILES.length) return json({ error: 'too_many_files' }, 400)
  const seen = new Set()
  // Validate every file before writing anything, so a bad file later in the request cannot leave
  // a partial write, and so history can be saved once before the first overwrite.
  for (const file of files) {
    if (!SYNC_FILES.includes(file?.name)) return json({ error: 'file' }, 400)
    if (seen.has(file.name)) return json({ error: 'duplicate_file', name: file.name }, 400)
    seen.add(file.name)
    if (typeof file.ciphertext !== 'string' || typeof file.iv !== 'string' || typeof file.tag !== 'string') {
      return json({ error: 'ciphertext', name: file.name }, 400)
    }
    if (file.iv.length > 64 || file.tag.length > 64) return json({ error: 'ciphertext', name: file.name }, 400)
    if (file.ciphertext.length > MAX_CIPHERTEXT) return json({ error: 'too_large', name: file.name }, 413)
    if (typeof file.updatedAt !== 'string' || file.updatedAt.length > 40) return json({ error: 'updatedAt', name: file.name }, 400)
    const updatedAt = Date.parse(file.updatedAt)
    if (!Number.isFinite(updatedAt)) return json({ error: 'updatedAt', name: file.name }, 400)
  }

  const plan = []
  const kept = []
  for (const file of files) {
    const updatedAt = capUpdatedAt(file.updatedAt, now)
    let existing = null
    try {
      existing = await store.get(`${prefix}${file.name}`, { type: 'json', consistency: 'strong' })
    } catch {
      existing = null
    }
    const incomingMs = effectiveTimeMs(updatedAt, now)
    if (existing?.name && effectiveTimeMs(existing.updatedAt, now) > incomingMs) {
      kept.push(file.name)
      continue
    }
    plan.push({ file, existing: existing?.name ? existing : null, updatedAt })
  }

  // Save the live copy to history once if this write replaces an existing file's contents.
  const replaces = plan.some(({ file, existing }) => existing
    && (existing.ciphertext !== file.ciphertext || existing.iv !== file.iv || existing.tag !== file.tag))
  if (replaces) {
    const live = await readLive()
    if (!(await snapshotLive(live, 'overwrite'))) return json({ error: 'history_unavailable' }, 503)
  }

  const stored = []
  for (const { file, updatedAt } of plan) {
    await store.setJSON(`${prefix}${file.name}`, {
      name: file.name,
      ciphertext: file.ciphertext,
      iv: file.iv,
      tag: file.tag,
      updatedAt,
    })
    stored.push(file.name)
  }
  if (incoming && (!storedFingerprint || storedFingerprint === incoming)) {
    await store.setJSON(fingerprintKey, { fingerprint: incoming })
  }
  return json({ stored, kept })
}

export default async function sync(req, context) {
  return handleSync(req, {
    store: getStore({ name: 'leftoff-sync', consistency: 'strong' }),
    licenseStore: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    secret: process.env.LEFTOFF_LICENSE_SECRET,
    ip: context?.ip,
  })
}
