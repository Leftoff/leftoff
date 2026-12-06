// LEFTOFF_MANAGED. Client-only sync key. The server never sees these bytes.
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const KEY_MISMATCH_MESSAGE = "Your synced notes are encrypted with a key this machine doesn't have. Run `leftoff sync key show` on another machine, or `leftoff sync key reset` to start fresh from this machine's notes."

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function syncKeyPath(root) {
  return path.join(root, '.handoff', 'state', 'sync-key.json')
}

export function generateSyncSecret() {
  return randomBytes(32)
}

function encodeBase32(buffer) {
  let value = 0
  let bits = 0
  let out = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

function decodeBase32(text) {
  let value = 0
  let bits = 0
  const out = []
  for (const char of text) {
    const index = ALPHABET.indexOf(char)
    if (index < 0) return null
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((value >>> bits) & 255)
    }
  }
  return Buffer.from(out)
}

export function formatRecoveryCode(secret) {
  const body = encodeBase32(secret)
  const check = encodeBase32(createHash('sha256').update(secret).digest().subarray(0, 2)).slice(0, 4)
  return `${body}${check}`.match(/.{1,4}/g).join('-')
}

export function parseRecoveryCode(code) {
  const text = String(code || '').toUpperCase().replace(/[\s-]/g, '')
  if (!/^[A-Z2-7]+$/.test(text) || text.length < 8) return null
  const check = text.slice(-4)
  const body = text.slice(0, -4)
  const secret = decodeBase32(body)
  if (!secret || secret.length < 32) return null
  const key = secret.subarray(0, 32)
  const expected = encodeBase32(createHash('sha256').update(key).digest().subarray(0, 2)).slice(0, 4)
  if (expected !== check) return null
  return key
}

export function keyFingerprint(secret) {
  const ikm = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'base64url')
  const material = Buffer.from(hkdfSync('sha256', ikm, Buffer.from('leftoff-pro'), 'fingerprint-v1', 32))
  return createHash('sha256').update(material).digest('hex')
}

export function secretBase64(secret) {
  return (Buffer.isBuffer(secret) ? secret : Buffer.from(secret)).toString('base64url')
}

export function loadSyncKey(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(syncKeyPath(root), 'utf8'))
    if (!parsed?.secret || typeof parsed.secret !== 'string') return null
    const bytes = Buffer.from(parsed.secret, 'base64url')
    if (bytes.length !== 32) return null
    return { secret: parsed.secret, bytes, source: parsed.source || 'generated' }
  } catch {
    return null
  }
}

export function saveSyncKey(root, secret, source = 'generated') {
  const file = syncKeyPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = `${JSON.stringify({
    v: 1,
    secret: secretBase64(secret),
    source,
    createdAt: new Date().toISOString(),
  }, null, 2)}\n`
  fs.writeFileSync(file, body, { mode: 0o600 })
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    // Windows may ignore the mode. The file is still only the local secret.
  }
}

export function keyMismatch(message = KEY_MISMATCH_MESSAGE) {
  const error = new Error(message)
  error.code = 'KEY_MISMATCH'
  return error
}
