import { getStore } from '@netlify/blobs'
import { MAX_CIPHERTEXT, SYNC_FILES, verifyLicense } from '../../src/lib/pro-core.js'
import { isLicenseRevoked } from '../../src/lib/stripe-license.js'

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

export async function handleSync(req, { store, secret, licenseStore } = {}) {
  if (req.method !== 'GET' && req.method !== 'PUT') return json({ error: 'method' }, 405)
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
    } catch {
      return json({ error: 'revocation_check_failed' }, 503)
    }
  }

  const projectId = new URL(req.url).searchParams.get('project')
  if (!isProjectId(projectId)) return json({ error: 'project' }, 400)
  const prefix = `${license.id}/${projectId}/`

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
    return json({ files })
  }

  let body
  try {
    body = await req.json()
  } catch {
    return json({ error: 'json' }, 400)
  }
  const stored = []
  const kept = []
  for (const file of body?.files || []) {
    if (!SYNC_FILES.includes(file?.name)) return json({ error: 'file', name: file?.name }, 400)
    if (typeof file.ciphertext !== 'string' || typeof file.iv !== 'string' || typeof file.tag !== 'string') {
      return json({ error: 'ciphertext', name: file.name }, 400)
    }
    if (file.ciphertext.length > MAX_CIPHERTEXT) return json({ error: 'too_large', name: file.name }, 413)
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
  return json({ stored, kept })
}

export default async function sync(req) {
  return handleSync(req, {
    store: getStore({ name: 'leftoff-sync', consistency: 'strong' }),
    licenseStore: getStore({ name: 'leftoff-licenses', consistency: 'strong' }),
    secret: process.env.LEFTOFF_LICENSE_SECRET,
  })
}
