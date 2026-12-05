// LEFTOFF_MANAGED — license, encryption, and sync decisions. No network.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export const SYNC_FILES = ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md', 'NEXT.md']
export const CONFLICT_FILES = new Set(['NEXT.md', 'SESSIONS.md'])
export const DEFAULT_SYNC_URL = 'https://leftoffai.com/api/sync'
export const MAX_CIPHERTEXT = 200_000

export function hashContent(content) {
  return createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')
}

function hmac(secret, body) {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left))
  const b = Buffer.from(String(right))
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// `enc` is the per-key encryption seed. It is random unless the caller passes a fixed one.
// Webhook fulfillment passes a value derived from the Stripe session id, so two deliveries of
// the same event (a retry racing the first call) produce the same key instead of two different ones.
export function signLicense(payload, secret, { enc: fixedEnc } = {}) {
  if (!secret) throw new Error('LEFTOFF_LICENSE_SECRET is required')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = hmac(secret, body)
  const enc = fixedEnc || randomBytes(32).toString('base64url')
  return `${body}.${sig}.${enc}`
}

// Deterministic UUID-shaped id from the server secret and a label such as "license:cs_live_...".
export function deriveId(secret, label) {
  const h = createHmac('sha256', secret).update(`id:${label}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export function deriveEnc(secret, label) {
  return createHmac('sha256', secret).update(`enc:${label}`).digest('base64url')
}

export function issueDevLicense(secret, extra = {}) {
  return signLicense({
    id: extra.id || randomUUID(),
    plan: 'pro',
    iat: Math.floor(Date.now() / 1000),
  }, secret)
}

export function parseClientKey(token) {
  const parts = String(token || '').trim().split('.')
  if (parts.length !== 3 || parts.some((part) => !part)) {
    const error = new Error('That license key is not a Leftoff Pro key.')
    error.code = 'LICENSE'
    throw error
  }
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    const error = new Error('That license key is not a Leftoff Pro key.')
    error.code = 'LICENSE'
    throw error
  }
  if (!payload || (payload.plan !== 'pro' && payload.plan !== 'team') || typeof payload.id !== 'string' || !payload.id) {
    const error = new Error('That license key is not a Leftoff Pro key.')
    error.code = 'LICENSE'
    throw error
  }
  if (payload.plan === 'team' && (typeof payload.teamId !== 'string' || !payload.teamId)) {
    const error = new Error('That license key is not a Leftoff Pro key.')
    error.code = 'LICENSE'
    throw error
  }
  return { payload, credential: `${parts[0]}.${parts[1]}`, enc: parts[2] }
}

export function verifyLicense(token, secret) {
  if (!secret || !token) return null
  const parts = String(token).trim().split('.')
  if (parts.length < 2 || !parts[0] || !parts[1]) return null
  const expected = hmac(secret, parts[0])
  if (!safeEqual(parts[1], expected)) return null
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!payload || (payload.plan !== 'pro' && payload.plan !== 'team') || typeof payload.id !== 'string' || !payload.id) return null
  if (payload.plan === 'team' && (typeof payload.teamId !== 'string' || !payload.teamId)) return null
  if (payload.exp && Number(payload.exp) * 1000 < Date.now()) return null
  return payload
}

export function deriveKey(enc) {
  const ikm = Buffer.from(enc, 'base64url')
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from('leftoff-pro'), 'file-v1', 32))
}

export function encryptText(plaintext, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  }
}

export function decryptText(blob, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'))
  const plain = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'base64')),
    decipher.final(),
  ])
  return plain.toString('utf8')
}

function byName(files) {
  const map = new Map()
  for (const file of files || []) map.set(file.name, file)
  return map
}

function classify(name, local, remote, base, untouched) {
  if (!SYNC_FILES.includes(name)) return 'ignore'
  const localHash = hashContent(local?.content ?? '')
  const remoteHash = remote ? hashContent(remote.content ?? '') : null
  if (!remote && (untouched || localHash === hashContent(''))) return 'in-sync'
  if (!remote) return 'push'
  if (localHash === remoteHash) return 'in-sync'
  if (!base && untouched) return 'pull'
  const localDirty = base ? localHash !== base.hash : true
  const remoteDirty = base ? remoteHash !== base.hash : true
  if (localDirty && remoteDirty) {
    const localTime = Date.parse(local?.updatedAt || 0)
    const remoteTime = Date.parse(remote.updatedAt || 0)
    return localTime >= remoteTime ? 'conflict-local-wins' : 'conflict-remote-wins'
  }
  if (remoteDirty) return 'pull'
  if (localDirty) return 'push'
  return 'in-sync'
}

export function planSync({ localFiles, remoteFiles, synced }) {
  const localMap = byName(localFiles)
  const remoteMap = byName(remoteFiles)
  const pull = []
  const push = []
  const conflicts = []
  const skip = []
  for (const name of SYNC_FILES) {
    const local = localMap.get(name)
    const remote = remoteMap.get(name) || null
    const base = synced?.files?.[name] || null
    const kind = classify(name, local, remote, base, Boolean(local?.untouched))
    if (kind === 'pull' || kind === 'conflict-remote-wins') {
      if (kind === 'conflict-remote-wins' && CONFLICT_FILES.has(name)) {
        conflicts.push({ name, content: local.content, updatedAt: local.updatedAt })
      }
      pull.push({ name, content: remote.content, updatedAt: remote.updatedAt })
    } else if (kind === 'push' || kind === 'conflict-local-wins') {
      if (kind === 'conflict-local-wins' && CONFLICT_FILES.has(name)) {
        conflicts.push({ name, content: remote.content, updatedAt: remote.updatedAt })
      }
      push.push({ name, content: local.content, updatedAt: local.updatedAt })
    } else if (kind === 'in-sync') {
      skip.push({ name, reason: 'in-sync' })
    }
  }
  return { pull, push, conflicts, skip }
}
