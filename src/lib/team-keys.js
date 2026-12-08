// LEFTOFF_MANAGED. Client-only key wrapping for Team invites and key rotation. No network.
// The server only ever stores the outputs of these functions: wrapped blobs, public keys and a
// one-way invite verifier. None of them can be turned back into a sync key without a secret that
// stays on a teammate's machine or inside the invite code.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const INVITE_PREFIX = 'lo1'
export const INVITE_ID_PATTERN = /^[A-Za-z0-9_-]{16}$/
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/

function hkdf(ikm, salt, info) {
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(salt), info, 32))
}

function seal(key, plaintext, aad) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()])
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  }
}

function open(key, blob, aad) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(String(blob?.iv || ''), 'base64url'))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(Buffer.from(String(blob?.tag || ''), 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(String(blob?.ciphertext || ''), 'base64url')), decipher.final()])
}

// ---------- Invite codes ----------

// lo1.<inviteId>.<secret>. The id finds the invite on the server. The secret never leaves the
// two machines: it derives the key that unwraps the project key, and a separate join proof.
export function createInviteSecret() {
  return {
    inviteId: randomBytes(12).toString('base64url'),
    secret: randomBytes(32).toString('base64url'),
  }
}

export function formatInviteCode({ inviteId, secret }) {
  return `${INVITE_PREFIX}.${inviteId}.${secret}`
}

// Accepts the bare code, the code with spaces around it, or a link that carries it after #.
export function parseInviteCode(input) {
  let text = String(input || '').trim()
  const hash = text.indexOf('#')
  if (hash >= 0) text = text.slice(hash + 1)
  const parts = text.split('.')
  if (parts.length !== 3 || parts[0] !== INVITE_PREFIX) return null
  if (!INVITE_ID_PATTERN.test(parts[1]) || !SECRET_PATTERN.test(parts[2])) return null
  return { inviteId: parts[1], secret: parts[2] }
}

function inviteMaterial({ inviteId, secret }) {
  const ikm = Buffer.from(secret, 'base64url')
  return {
    wrapKey: hkdf(ikm, `leftoff-invite:${inviteId}`, 'wrap-v1'),
    proof: hkdf(ikm, `leftoff-invite:${inviteId}`, 'join-proof-v1').toString('base64url'),
  }
}

// What the joiner sends to prove it holds the code. The server keeps only its hash.
export function inviteProof(invite) {
  return inviteMaterial(invite).proof
}

export function proofVerifier(proof) {
  return createHash('sha256').update(`leftoff-invite-proof:${proof}`).digest('hex')
}

function inviteAad(teamId, inviteId) {
  return `leftoff-invite-v1|${teamId}|${inviteId}`
}

export function wrapForInvite(invite, { teamId, projectId, syncKey }) {
  const body = JSON.stringify({ v: 1, projectId, syncKey: Buffer.from(syncKey).toString('base64url') })
  return seal(inviteMaterial(invite).wrapKey, body, inviteAad(teamId, invite.inviteId))
}

export function unwrapInvite(invite, { teamId, wrapped }) {
  try {
    const body = JSON.parse(open(inviteMaterial(invite).wrapKey, wrapped, inviteAad(teamId, invite.inviteId)).toString('utf8'))
    const syncKey = Buffer.from(String(body.syncKey || ''), 'base64url')
    if (body.v !== 1 || syncKey.length !== 32 || typeof body.projectId !== 'string') return null
    return { projectId: body.projectId, syncKey }
  } catch {
    return null
  }
}

// ---------- Member key pairs (for key rotation) ----------

export function memberKeyPath(root) {
  return path.join(root, '.handoff', 'state', 'member-key.json')
}

export function generateMemberKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
  }
}

export function loadMemberKeyPair(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(memberKeyPath(root), 'utf8'))
    if (typeof parsed?.publicKey !== 'string' || typeof parsed?.privateKey !== 'string') return null
    return { publicKey: parsed.publicKey, privateKey: parsed.privateKey }
  } catch {
    return null
  }
}

export function ensureMemberKeyPair(root) {
  const existing = loadMemberKeyPair(root)
  if (existing) return existing
  const pair = generateMemberKeyPair()
  const file = memberKeyPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ v: 1, ...pair, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 })
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    // Windows may ignore the mode.
  }
  return pair
}

export function isPublicKey(value) {
  if (typeof value !== 'string' || value.length > 120) return false
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'spki' })
    return key.asymmetricKeyType === 'x25519'
  } catch {
    return false
  }
}

function rotationAad(teamId, memberId, projectId) {
  return `leftoff-rotate-v1|${teamId}|${memberId}|${projectId}`
}

// Seal a new project key to one member's public key (ephemeral X25519 + HKDF + AES-256-GCM).
export function wrapForMember(memberPublicKey, { teamId, memberId, projectId, syncKey, fingerprint }) {
  const recipient = createPublicKey({ key: Buffer.from(memberPublicKey, 'base64url'), format: 'der', type: 'spki' })
  const ephemeral = generateKeyPairSync('x25519')
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient })
  const epk = ephemeral.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const key = hkdf(shared, `${epk}|${memberPublicKey}`, 'rotate-wrap-v1')
  const body = JSON.stringify({ v: 1, projectId, fingerprint, syncKey: Buffer.from(syncKey).toString('base64url') })
  return { epk, ...seal(key, body, rotationAad(teamId, memberId, projectId)) }
}

export function unwrapForMember(pair, { teamId, memberId, projectId, envelope }) {
  try {
    const privateKey = createPrivateKey({ key: Buffer.from(pair.privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
    const epk = createPublicKey({ key: Buffer.from(String(envelope.epk), 'base64url'), format: 'der', type: 'spki' })
    const shared = diffieHellman({ privateKey, publicKey: epk })
    const key = hkdf(shared, `${envelope.epk}|${pair.publicKey}`, 'rotate-wrap-v1')
    const body = JSON.parse(open(key, envelope, rotationAad(teamId, memberId, projectId)).toString('utf8'))
    const syncKey = Buffer.from(String(body.syncKey || ''), 'base64url')
    if (body.v !== 1 || syncKey.length !== 32 || body.projectId !== projectId) return null
    return { syncKey, fingerprint: body.fingerprint }
  } catch {
    return null
  }
}

// ---------- Durations ----------

export const DEFAULT_INVITE_DAYS = 7
export const MAX_INVITE_DAYS = 30

// "7d", "48h", "3" (days). Returns milliseconds, or null when the value is not usable.
export function parseDuration(value) {
  if (value == null || value === true || value === '') return DEFAULT_INVITE_DAYS * 86_400_000
  const match = /^(\d{1,4})\s*([dh]?)$/i.exec(String(value).trim())
  if (!match) return null
  const amount = Number(match[1])
  const ms = match[2].toLowerCase() === 'h' ? amount * 3_600_000 : amount * 86_400_000
  if (ms < 3_600_000 || ms > MAX_INVITE_DAYS * 86_400_000) return null
  return ms
}
