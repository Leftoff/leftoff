import { getStore } from '@netlify/blobs'
import { MAX_CIPHERTEXT, SYNC_FILES, verifyLicense } from '../../src/lib/pro-core.js'
import { isLicenseRevoked } from '../../src/lib/stripe-license.js'
import { assertTeamAccess, syncScopeForLicense } from '../../src/lib/team-core.js'

export const config = { path: '/api/sync' }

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

export async function handleSync(req, { store, secret, licenseStore } = {}) {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') return json({ error: 'method' }, 405)
  const licenseSecret = secret ?? process.env.LEFTOFF_LICENSE_SECRET
  if (!licenseSecret) return json({ error: 'server_unconfigured' }, 500)
  const header = req.headers.get('authorization') || ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const license = verifyLicense(token, licenseSecret)
  if (!license) return json({ error: 'unauthorized' }, 401)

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

  if (req.method === 'DELETE') {
    for (const name of SYNC_FILES) await removeKey(store, `${prefix}${name}`)
    await removeKey(store, fingerprintKey)
    return json({ removed: [...SYNC_FILES] })
  }

  if (req.method === 'GET') {
    // Read known files by key. store.list({ prefix }) can return an empty
    // set in the production function runtime even after a successful PUT.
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
  if (storedFingerprint && body?.reset !== true && incoming !== storedFingerprint) {
    return json({ error: 'key_mismatch' }, 409)
  }

  const stored = []
  const kept = []
  const files = Array.isArray(body?.files) ? body.files : []
  // At most one entry per synced file. This keeps one request from fanning out into many writes.
  if (files.length > SYNC_FILES.length) return json({ error: 'too_many_files' }, 400)
  const seen = new Set()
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
    const key = `${prefix}${file.name}`
    let existing = null
    try {
      existing = await store.get(key, { type: 'json', consistency: 'strong' })
    } catch {
      existing = null
    }
    if (existing && Date.parse(existing.updatedAt) > updatedAt) {
      kept.push(file.name)
      continue
    }
    await store.setJSON(key, {
      name: file.name,
      ciphertext: file.ciphertext,
      iv: file.iv,
      tag: file.tag,
      updatedAt: file.updatedAt,
    })
    stored.push(file.name)
  }
  if (incoming && (body?.reset === true || !storedFingerprint || storedFingerprint === incoming)) {
    await store.setJSON(fingerprintKey, { fingerprint: incoming })
  }
  return json({ stored, kept })
}

export default async function sync(req) {
  return handleSync(req, {
    store: getStore({ name: 'leftoff-sync', consistency: 'strong' }),
    licenseStore: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    secret: process.env.LEFTOFF_LICENSE_SECRET,
  })
}
