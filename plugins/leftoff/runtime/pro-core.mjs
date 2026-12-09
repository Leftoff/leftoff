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

// A license is payload.signature. The optional third part is an old encryption seed. New keys
// omit it. Sync encryption uses a key the client generates, never this value.
export function signLicense(payload, secret, { enc: fixedEnc } = {}) {
  if (!secret) throw new Error('LEFTOFF_LICENSE_SECRET is required')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = hmac(secret, body)
  if (fixedEnc) return `${body}.${sig}.${fixedEnc}`
  return `${body}.${sig}`
}

// Deterministic UUID-shaped id from the server secret and a label such as "license:cs_live_...".
export function deriveId(secret, label) {
  const h = createHmac('sha256', secret).update(`id:${label}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

// Kept so an old three-part key can be recognized. New licenses do not use it, and sync does not
// derive a file key from it.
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
  if ((parts.length !== 2 && parts.length !== 3) || parts.some((part) => !part)) {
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
  return { payload, credential: `${parts[0]}.${parts[1]}`, enc: parts[2] || null }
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

function splitDatedEntries(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const start = lines.findIndex((line) => /^## \d{4}-\d{2}-\d{2}\b/.test(line))
  if (start === -1) return { header: lines.join('\n'), entries: [] }
  const header = lines.slice(0, start).join('\n').trimEnd()
  const entries = []
  let current = []
  for (const line of lines.slice(start)) {
    if (/^## \d{4}-\d{2}-\d{2}\b/.test(line) && current.length) {
      entries.push(current.join('\n').trim())
      current = [line]
    } else {
      current.push(line)
    }
  }
  if (current.length) {
    const text = current.join('\n').trim()
    if (text.startsWith('## ')) entries.push(text)
  }
  return { header, entries }
}

function entryStamp(entry) {
  const match = String(entry).match(/^##\s+(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!match) return 0
  const stamp = Date.parse(`${match[1]}T${match[2] || '00'}:${match[3] || '00'}:00Z`)
  return Number.isFinite(stamp) ? stamp : 0
}

function joinMarkdown(header, entries) {
  const top = String(header || '').trim()
  if (!entries.length) return `${top}\n`
  return `${top}\n\n${entries.join('\n\n')}\n`
}

function mergeEntries(local, remote) {
  const left = splitDatedEntries(local)
  const right = splitDatedEntries(remote)
  if (!left.entries.length || !right.entries.length) return null
  const merged = new Map()
  for (const entry of [...right.entries, ...left.entries]) {
    const key = entry.split('\n')[0].trim()
    const prior = merged.get(key)
    if (!prior) merged.set(key, entry)
    else if (prior !== entry) return null
  }
  const entries = [...merged.values()].sort((a, b) => entryStamp(b) - entryStamp(a))
  return joinMarkdown(left.header || right.header, entries)
}

function sectionBody(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index === -1) return ''
  const body = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].startsWith('## ')) break
    body.push(lines[cursor])
  }
  return body.join('\n').trim()
}

function placeholder(body) {
  const lines = String(body || '').split('\n').map((line) => line.trim()).filter(Boolean)
  return lines.length === 0 || lines.every((line) => line === '- (nothing yet)' || line === '- (nothing)')
}

function mergeNext(local, remote) {
  const headings = ['## Now', '## Blocked', "## Don't redo"]
  const structured = headings.some((heading) => String(local).includes(heading) || String(remote).includes(heading))
  if (!structured) return null
  const chosen = []
  for (const heading of headings) {
    const left = sectionBody(local, heading)
    const right = sectionBody(remote, heading)
    if (left === right) chosen.push([heading, left])
    else if (placeholder(left)) chosen.push([heading, right])
    else if (placeholder(right)) chosen.push([heading, left])
    else return null
  }
  const header = String(local || '').split('\n').slice(0, 3).join('\n').trim() || '# Next'
  const blocks = chosen
    .filter(([, body]) => body)
    .map(([heading, body]) => `${heading}\n\n${body}`)
  return `${header}\n\n${blocks.join('\n\n')}\n`
}

export function mergeNotes(name, local, remote) {
  if (name === 'SESSIONS.md' || name === 'DECISIONS.md') return mergeEntries(local, remote)
  if (name === 'NEXT.md') return mergeNext(local, remote)
  return null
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
  const merges = []
  const skip = []
  for (const name of SYNC_FILES) {
    const local = localMap.get(name)
    const remote = remoteMap.get(name) || null
    const base = synced?.files?.[name] || null
    let kind = classify(name, local, remote, base, Boolean(local?.untouched))
    let merged = null
    if (kind === 'conflict-local-wins' || kind === 'conflict-remote-wins') {
      merged = mergeNotes(name, local?.content ?? '', remote?.content ?? '')
      if (merged != null) kind = 'merge'
    }
    if (kind === 'merge') {
      merges.push({
        name,
        content: merged,
        updatedAt: new Date().toISOString(),
        remoteContent: remote.content,
        remoteUpdatedAt: remote.updatedAt,
      })
    } else if (kind === 'pull' || kind === 'conflict-remote-wins') {
      if (kind === 'conflict-remote-wins') {
        conflicts.push({ name, content: local.content, updatedAt: local.updatedAt })
      }
      pull.push({ name, content: remote.content, updatedAt: remote.updatedAt })
    } else if (kind === 'push' || kind === 'conflict-local-wins') {
      if (kind === 'conflict-local-wins') {
        conflicts.push({ name, content: remote.content, updatedAt: remote.updatedAt })
      }
      push.push({ name, content: local.content, updatedAt: local.updatedAt })
    } else if (kind === 'in-sync') {
      skip.push({ name, reason: 'in-sync' })
    }
  }
  return { pull, push, conflicts, merges, skip }
}
