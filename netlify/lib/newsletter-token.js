// Signed confirmation tokens for The Handoff double opt-in.
//
// Token = base64url(payload JSON) + "." + base64url(HMAC-SHA256(secret, payload part))
// payload = { v: 1, p: "handoff-confirm", e: <normalized email>, iat: <unix s>, exp: <unix s> }
//
// Stateless: nothing about pending signups is stored. The signature stops anyone
// from forging or editing a link, and exp limits how long a link works.
import { createHmac, timingSafeEqual } from 'node:crypto'

export const TOKEN_VERSION = 1
export const TOKEN_PURPOSE = 'handoff-confirm'
export const DEFAULT_TTL_SECONDS = 48 * 60 * 60
export const MIN_SECRET_LENGTH = 32
const MAX_TOKEN_LENGTH = 2048
const CLOCK_SKEW_SECONDS = 5 * 60

const b64url = (buf) => Buffer.from(buf).toString('base64url')

function sign(secret, payloadPart) {
  return createHmac('sha256', secret).update(payloadPart, 'utf8').digest()
}

export function assertSecret(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error('NEWSLETTER_SIGNING_SECRET missing or shorter than 32 characters')
  }
}

export function signConfirmToken(email, secret, { now = Date.now(), ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
  assertSecret(secret)
  const iat = Math.floor(now / 1000)
  const payload = { v: TOKEN_VERSION, p: TOKEN_PURPOSE, e: email, iat, exp: iat + ttlSeconds }
  const payloadPart = b64url(JSON.stringify(payload))
  const sigPart = b64url(sign(secret, payloadPart))
  return `${payloadPart}.${sigPart}`
}

// Returns { ok: true, email, iat, exp } or { ok: false, reason }.
// reason: "malformed" | "bad_signature" | "expired" | "wrong_purpose"
export function verifyConfirmToken(token, secret, { now = Date.now() } = {}) {
  assertSecret(secret)
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: 'malformed' }
  }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' }
  const [payloadPart, sigPart] = parts
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart) || !/^[A-Za-z0-9_-]+$/.test(sigPart)) {
    return { ok: false, reason: 'malformed' }
  }

  const expected = sign(secret, payloadPart)
  let given
  try {
    given = Buffer.from(sigPart, 'base64url')
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad_signature' }
  }

  let payload
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'malformed' }
  if (payload.v !== TOKEN_VERSION || payload.p !== TOKEN_PURPOSE) return { ok: false, reason: 'wrong_purpose' }
  if (typeof payload.e !== 'string' || !payload.e.includes('@')) return { ok: false, reason: 'malformed' }
  if (!Number.isInteger(payload.exp) || !Number.isInteger(payload.iat)) return { ok: false, reason: 'malformed' }

  const nowS = Math.floor(now / 1000)
  if (payload.iat > nowS + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'malformed' }
  if (nowS >= payload.exp) return { ok: false, reason: 'expired' }
  return { ok: true, email: payload.e, iat: payload.iat, exp: payload.exp }
}
