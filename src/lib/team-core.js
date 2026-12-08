// Team subscriptions. Stripe calls stay in the HTTP layer so this file can run on signed events alone.
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { deriveId, signLicense } from './pro-core.js'
import { proofVerifier } from './team-keys.js'

export const GRACE_MS = 7 * 24 * 60 * 60 * 1000
export const COMP_MS = 365 * 24 * 60 * 60 * 1000
export const TEAM_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.payment_failed',
])

export function teamEnabled(env = process.env) {
  return env.TEAM_ENABLED === '1'
}

export function teamRecordKey(teamId) {
  return `team/${teamId}`
}

export function teamSubKey(subscriptionId) {
  return `team-sub/${subscriptionId}`
}

export function teamSessionKey(sessionId) {
  return `team-session/${sessionId}`
}

export function teamClaimKey(licenseId) {
  return `team-claim/${licenseId}`
}

export function assertStripeKey(secret, env = process.env) {
  if (!secret) {
    const error = new Error('STRIPE_SECRET_KEY is not set')
    error.code = 'STRIPE_MODE'
    throw error
  }
  const test = secret.startsWith('sk_test_') || secret.startsWith('rk_test_')
  const live = secret.startsWith('sk_live_') || secret.startsWith('rk_live_')
  if (env.TEAM_LIVE === '1' ? live : test) return
  const error = new Error('Refusing this Stripe key. Use sk_test_ or rk_test_ unless TEAM_LIVE=1, which accepts sk_live_ or rk_live_.')
  error.code = 'STRIPE_MODE'
  throw error
}

export function syncScopeForLicense(license) {
  if (license?.plan === 'team' && license.teamId) return `team/${license.teamId}`
  return license.id
}

export async function loadTeam(store, teamId) {
  if (!teamId) return null
  try {
    return (await store.get(teamRecordKey(teamId), { type: 'json', consistency: 'strong' })) || null
  } catch {
    return null
  }
}

export function accessError(code) {
  return { ok: false, error: code }
}

export function evaluateTeamAccess(team, license, now) {
  if (!team) return accessError('team_not_found')
  const member = (team.members || []).find((item) => item.id === license.id)
  if (!member) return accessError((team.removed || []).some((item) => item.id === license.id) ? 'member_removed' : 'not_a_member')
  if ((team.members || []).length > team.seats) return accessError('seat_cap')
  if (team.status === 'active') return { ok: true, team }
  if (team.status === 'comp' && Date.parse(team.compUntil) > now) return { ok: true, team }
  if (team.graceUntil && Date.parse(team.graceUntil) > now) return { ok: true, team }
  return accessError('team_inactive')
}

export async function assertTeamAccess(store, license, now = Date.now()) {
  return evaluateTeamAccess(await loadTeam(store, license.teamId), license, now)
}

// Team keys are licenses only. Members share notes by using the same client sync key, passed as a
// recovery code. The server secret cannot rebuild that key.
function adminKey(secret, teamId, adminId, now) {
  return signLicense({
    id: adminId,
    plan: 'team',
    teamId,
    role: 'admin',
    iat: Math.floor(now / 1000),
  }, secret)
}

function memberKey(secret, teamId, memberId, now) {
  return signLicense({
    id: memberId,
    plan: 'team',
    teamId,
    role: 'member',
    iat: Math.floor(now / 1000),
  }, secret)
}

async function saveTeam(store, team, subscriptionId) {
  await store.setJSON(teamRecordKey(team.id), team)
  if (subscriptionId) await store.setJSON(teamSubKey(subscriptionId), { teamId: team.id })
}

export async function provisionTeamCheckout(store, session, { secret, now = Date.now() }) {
  const existing = await store.get(teamSessionKey(session.id), { type: 'json', consistency: 'strong' }).catch(() => null)
  if (existing?.key) return { created: false, teamId: existing.teamId, key: existing.key }
  const seats = Math.max(1, Number(session.metadata?.seats) || 1)
  // Derived from the session id, so a retried webhook that races the first delivery builds the same team.
  const teamId = deriveId(secret, `team:${session.id}`)
  const adminId = deriveId(secret, `team-admin:${session.id}`)
  const issuedAt = Number.isFinite(session.created) ? session.created * 1000 : now
  const key = adminKey(secret, teamId, adminId, issuedAt)
  const team = {
    id: teamId,
    adminId,
    seats,
    interval: session.metadata?.interval === 'year' ? 'year' : 'month',
    status: 'active',
    compUntil: null,
    graceUntil: null,
    stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
    stripeSubscriptionId: typeof session.subscription === 'string' ? session.subscription : null,
    members: [{ id: adminId, email: session.customer_details?.email || session.customer_email || null, role: 'admin', joinedAt: new Date(now).toISOString() }],
    invites: [],
  }
  await saveTeam(store, team, team.stripeSubscriptionId)
  await store.setJSON(teamSessionKey(session.id), { teamId, key })
  return { created: true, teamId, key }
}

export async function teamIdForSubscription(store, subscriptionId) {
  const index = await store.get(teamSubKey(subscriptionId), { type: 'json', consistency: 'strong' }).catch(() => null)
  return index?.teamId || null
}

export async function handleTeamStripeEvent(store, event, { secret, now = Date.now() }) {
  const type = event?.type
  const object = event?.data?.object
  if ((type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') && object?.mode === 'subscription') {
    if (object.metadata?.kind !== 'team') return { received: true, ignored: 'mode' }
    const result = await provisionTeamCheckout(store, object, { secret, now })
    return { received: true, team: true, created: result.created, teamId: result.teamId }
  }
  if (type === 'invoice.payment_failed') {
    const teamId = await teamIdForSubscription(store, object?.subscription)
    if (!teamId) return { received: true, ignored: 'unknown_subscription' }
    const team = await loadTeam(store, teamId)
    team.status = 'past_due'
    if (!team.graceUntil) team.graceUntil = new Date(now + GRACE_MS).toISOString()
    await saveTeam(store, team, object.subscription)
    return { received: true, team: true, status: 'past_due' }
  }
  if (type === 'customer.subscription.deleted') {
    const teamId = await teamIdForSubscription(store, object?.id)
    if (!teamId) return { received: true, ignored: 'unknown_subscription' }
    const team = await loadTeam(store, teamId)
    team.status = 'canceled'
    team.graceUntil = new Date(now + GRACE_MS).toISOString()
    await saveTeam(store, team, object.id)
    return { received: true, team: true, status: 'canceled' }
  }
  if (type === 'customer.subscription.created' || type === 'customer.subscription.updated') {
    const teamId = await teamIdForSubscription(store, object?.id)
    if (!teamId) return { received: true, ignored: 'unknown_subscription' }
    const team = await loadTeam(store, teamId)
    const quantity = Number(object?.items?.data?.[0]?.quantity)
    if (Number.isFinite(quantity) && quantity >= 1) team.seats = quantity
    const status = object?.status
    if (status === 'active' || status === 'trialing') {
      team.status = 'active'
      team.graceUntil = null
    } else if (status === 'past_due' || status === 'unpaid') {
      team.status = 'past_due'
      if (!team.graceUntil) team.graceUntil = new Date(now + GRACE_MS).toISOString()
    } else if (status === 'canceled') {
      team.status = 'canceled'
      if (!team.graceUntil) team.graceUntil = new Date(now + GRACE_MS).toISOString()
    }
    await saveTeam(store, team, object.id)
    return { received: true, team: true, status: team.status, seats: team.seats }
  }
  return { received: true, ignored: type || 'unknown' }
}

export async function claimFoundingTeam(store, license, { secret, now = Date.now() }) {
  if (!license || license.plan !== 'pro' || license.teamId) {
    const error = new Error('A Founding Member key is required.')
    error.code = 'TEAM'
    throw error
  }
  const prior = await store.get(teamClaimKey(license.id), { type: 'json', consistency: 'strong' }).catch(() => null)
  if (prior?.teamId) {
    const team = await loadTeam(store, prior.teamId)
    const key = adminKeyFor(secret, team, now)
    return { created: false, teamId: prior.teamId, key }
  }
  const teamId = randomUUID()
  const adminId = randomUUID()
  const key = adminKey(secret, teamId, adminId, now)
  const team = {
    id: teamId,
    adminId,
    seats: 1,
    interval: null,
    status: 'comp',
    compUntil: new Date(now + COMP_MS).toISOString(),
    graceUntil: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    members: [{ id: adminId, email: null, role: 'admin', joinedAt: new Date(now).toISOString() }],
    invites: [],
    claimedFoundingId: license.id,
  }
  await saveTeam(store, team, null)
  await store.setJSON(teamClaimKey(license.id), { teamId })
  return { created: true, teamId, key }
}

function adminKeyFor(secret, team, now) {
  return adminKey(secret, team.id, team.adminId, now)
}

// ---------- Invites, members, removal, admin transfer, key rotation ----------
// The server never sees a sync key. An invite stores a blob the admin's client wrapped with a key
// derived from the invite code's secret, plus the hash of a join proof derived from the same
// secret. Rotation stores blobs sealed to each member's X25519 public key.

export const INVITE_DEFAULT_MS = 7 * 24 * 60 * 60 * 1000
export const INVITE_MAX_MS = 30 * 24 * 60 * 60 * 1000
export const INVITE_MIN_MS = 60 * 60 * 1000
const INVITE_ID_RE = /^[A-Za-z0-9_-]{16}$/
const VERIFIER_RE = /^[a-f0-9]{64}$/
const PROJECT_RE = /^[0-9a-f-]{36}$/i
const B64URL_RE = /^[A-Za-z0-9_-]*$/
const FINGERPRINT_RE = /^[a-f0-9]{64}$/

export function inviteRecordKey(inviteId) {
  return `team-invite/${inviteId}`
}

export function inviteUsedKey(inviteId) {
  return `team-invite-used/${inviteId}`
}

export function envelopeKey(teamId, projectId, memberId) {
  return `team-envelope/${teamId}/${projectId}/${memberId}`
}

function teamError(code, extra = {}) {
  const error = new Error(code)
  error.code = 'TEAM'
  error.detail = extra
  return error
}

export function isTeamAdmin(team, license) {
  // The team record is the source of truth, so an admin transfer takes effect without new keys.
  return Boolean(team && license && license.id === team.adminId)
}

function cleanBlob(blob, { maxCiphertext = 4096, epk = false } = {}) {
  if (!blob || typeof blob !== 'object') return null
  const { iv, tag, ciphertext } = blob
  for (const value of [iv, tag, ciphertext]) {
    if (typeof value !== 'string' || !B64URL_RE.test(value)) return null
  }
  if (iv.length > 32 || tag.length > 32 || !ciphertext.length || ciphertext.length > maxCiphertext) return null
  const out = { iv, tag, ciphertext }
  if (epk) {
    if (typeof blob.epk !== 'string' || !B64URL_RE.test(blob.epk) || blob.epk.length > 120) return null
    out.epk = blob.epk
  }
  return out
}

function cleanPublicKey(value) {
  if (value == null) return null
  if (typeof value !== 'string' || !B64URL_RE.test(value) || value.length < 40 || value.length > 120) return undefined
  return value
}

function isLive(invite, now) {
  return Date.parse(invite.expiresAt) > now
}

function pendingInvites(team, now) {
  return (team.invites || []).filter((item) => item.id && isLive(item, now))
}

async function readRecord(store, key) {
  try {
    return (await store.get(key, { type: 'json', consistency: 'strong' })) || null
  } catch {
    return null
  }
}

// Write a marker only if nothing is there yet, so two joins with one code cannot both win.
export async function writeIfNew(store, key, value) {
  if (store?.client && typeof store.client.makeRequest === 'function' && store.name) {
    const res = await store.client.makeRequest({
      body: JSON.stringify(value),
      consistency: 'strong',
      headers: { 'content-type': 'application/json', 'if-none-match': '*' },
      key,
      method: 'put',
      storeName: store.name,
    })
    if (res.status === 412) return false
    if (res.status === 200 || res.status === 201 || res.status === 204) return true
    throw new Error(`write failed: ${res.status}`)
  }
  const result = await store.setJSON(key, value, { onlyIfNew: true })
  return !(result && result.modified === false)
}

async function adminTeam(store, license, now) {
  const team = await loadTeam(store, license?.teamId)
  const access = evaluateTeamAccess(team, license, now)
  if (!access.ok) throw teamError(access.error)
  if (!isTeamAdmin(team, license)) throw teamError('admin_required')
  return team
}

function seatUse(team, now) {
  const used = (team.members || []).length
  const pending = pendingInvites(team, now).length
  return { seats: team.seats, used, pending }
}

export async function createInvite(store, license, {
  inviteId,
  verifier,
  wrapped,
  projectId,
  email = null,
  ttlMs = INVITE_DEFAULT_MS,
  publicKey = null,
  now = Date.now(),
} = {}) {
  const team = await adminTeam(store, license, now)
  if (!INVITE_ID_RE.test(String(inviteId || '')) || !VERIFIER_RE.test(String(verifier || ''))) throw teamError('invite_format')
  if (!PROJECT_RE.test(String(projectId || ''))) throw teamError('project')
  const blob = cleanBlob(wrapped)
  if (!blob) throw teamError('invite_format')
  const ttl = Number(ttlMs)
  if (!Number.isFinite(ttl) || ttl < INVITE_MIN_MS || ttl > INVITE_MAX_MS) throw teamError('invite_ttl')
  const key = cleanPublicKey(publicKey)
  if (key === undefined) throw teamError('public_key')
  team.invites = pendingInvites(team, now)
  const use = seatUse(team, now)
  if (use.used + use.pending >= team.seats) throw teamError('seat_cap', use)
  if (await readRecord(store, inviteRecordKey(inviteId))) throw teamError('invite_format')
  const createdAt = new Date(now).toISOString()
  const expiresAt = new Date(now + ttl).toISOString()
  await store.setJSON(inviteRecordKey(inviteId), {
    teamId: team.id,
    projectId,
    verifier,
    wrapped: blob,
    email: email || null,
    createdAt,
    expiresAt,
    status: 'pending',
  })
  team.invites.push({ id: inviteId, email: email || null, projectId, createdAt, expiresAt })
  if (key) {
    const admin = team.members.find((item) => item.id === team.adminId)
    if (admin && admin.publicKey !== key) admin.publicKey = key
  }
  await saveTeam(store, team, team.stripeSubscriptionId)
  return { inviteId, expiresAt, seats: team.seats, used: use.used, pending: use.pending + 1 }
}

function sameEmail(left, right) {
  return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase()
}

export function maskEmail(email) {
  const text = String(email || '')
  const at = text.indexOf('@')
  if (at < 1) return null
  return `${text[0]}***${text.slice(at)}`
}

function verifyProof(proof, verifier) {
  const left = Buffer.from(proofVerifier(proof))
  const right = Buffer.from(String(verifier || ''))
  return left.length === right.length && timingSafeEqual(left, right)
}

export async function acceptInvite(store, { inviteId, proof, email = null, publicKey = null } = {}, { secret, now = Date.now(), verify = verifyProof, check = false } = {}) {
  if (!INVITE_ID_RE.test(String(inviteId || '')) || typeof proof !== 'string' || proof.length > 100) throw teamError('invite_not_found')
  const record = await readRecord(store, inviteRecordKey(inviteId))
  if (!record || typeof verify !== 'function' || !verify(proof, record.verifier)) throw teamError('invite_not_found')
  if (record.status === 'used') throw teamError('invite_used')
  if (record.status === 'revoked') throw teamError('invite_revoked')
  if (!isLive(record, now)) throw teamError('invite_expired')
  if (record.email && !email) throw teamError('invite_email_required', { email: maskEmail(record.email) })
  if (record.email && !sameEmail(record.email, email)) throw teamError('invite_email', { email: maskEmail(record.email) })
  const key = cleanPublicKey(publicKey)
  if (key === undefined) throw teamError('public_key')
  const team = await loadTeam(store, record.teamId)
  if (!team) throw teamError('team_not_found')
  const adminAccess = evaluateTeamAccess(team, { id: team.adminId, teamId: team.id }, now)
  if (!adminAccess.ok && adminAccess.error === 'team_inactive') throw teamError('team_inactive')
  if ((team.members || []).length >= team.seats) throw teamError('seat_cap', seatUse(team, now))
  // A dry run lets the client confirm it is in the right project before it uses up the invite.
  if (check) return { ok: true, teamId: team.id, projectId: record.projectId }
  const memberId = randomUUID()
  if (!(await writeIfNew(store, inviteUsedKey(inviteId), { memberId, usedAt: new Date(now).toISOString() }))) {
    throw teamError('invite_used')
  }
  team.members.push({
    id: memberId,
    email: email || record.email || null,
    role: 'member',
    joinedAt: new Date(now).toISOString(),
    publicKey: key || null,
  })
  team.invites = (team.invites || []).filter((item) => item.id !== inviteId)
  await saveTeam(store, team, team.stripeSubscriptionId)
  const wrapped = record.wrapped
  await store.setJSON(inviteRecordKey(inviteId), {
    ...record,
    wrapped: null,
    status: 'used',
    usedAt: new Date(now).toISOString(),
    usedBy: memberId,
  })
  return {
    key: memberKey(secret, team.id, memberId, now),
    teamId: team.id,
    memberId,
    projectId: record.projectId,
    wrapped,
  }
}

export async function revokeInvite(store, license, inviteId, { now = Date.now() } = {}) {
  const team = await adminTeam(store, license, now)
  const record = INVITE_ID_RE.test(String(inviteId || '')) ? await readRecord(store, inviteRecordKey(inviteId)) : null
  if (!record || record.teamId !== team.id) throw teamError('invite_not_found')
  if (record.status === 'used') throw teamError('invite_used')
  await store.setJSON(inviteRecordKey(inviteId), { ...record, wrapped: null, status: 'revoked', revokedAt: new Date(now).toISOString() })
  team.invites = (team.invites || []).filter((item) => item.id !== inviteId)
  await saveTeam(store, team, team.stripeSubscriptionId)
  return { revoked: inviteId }
}

export function listTeam(team, license, now = Date.now()) {
  const admin = isTeamAdmin(team, license)
  return {
    teamId: team.id,
    you: license.id,
    youAreAdmin: admin,
    seats: team.seats,
    status: team.status,
    members: (team.members || []).map((item) => ({
      id: item.id,
      email: admin || item.id === license.id ? item.email || null : maskEmail(item.email),
      role: item.id === team.adminId ? 'admin' : 'member',
      joinedAt: item.joinedAt,
      canRotate: Boolean(item.publicKey),
      ...(admin ? { publicKey: item.publicKey || null } : {}),
    })),
    invites: admin
      ? pendingInvites(team, now).map((item) => ({ id: item.id, email: item.email || null, expiresAt: item.expiresAt }))
      : [],
  }
}

export async function membersFor(store, license, { now = Date.now() } = {}) {
  const team = await loadTeam(store, license?.teamId)
  const access = evaluateTeamAccess(team, license, now)
  if (!access.ok) throw teamError(access.error)
  return listTeam(team, license, now)
}

function findMember(team, target) {
  const text = String(target || '').trim().toLowerCase()
  if (!text) return { error: 'member_not_found' }
  const matches = (team.members || []).filter((item) => item.id.toLowerCase() === text
    || (text.length >= 6 && item.id.toLowerCase().startsWith(text))
    || (item.email && item.email.toLowerCase() === text))
  if (matches.length > 1) return { error: 'member_ambiguous' }
  if (!matches.length) return { error: 'member_not_found' }
  return { member: matches[0] }
}

export async function removeMember(store, license, target, { now = Date.now() } = {}) {
  const team = await adminTeam(store, license, now)
  const found = findMember(team, target)
  if (found.error) throw teamError(found.error)
  if (found.member.id === team.adminId) throw teamError('cannot_remove_admin')
  team.members = team.members.filter((item) => item.id !== found.member.id)
  team.removed = [...(team.removed || []), { id: found.member.id, email: found.member.email || null, removedAt: new Date(now).toISOString() }].slice(-200)
  await saveTeam(store, team, team.stripeSubscriptionId)
  for (const projectId of team.projects || []) {
    await store.delete(envelopeKey(team.id, projectId, found.member.id)).catch(() => {})
  }
  return { removed: { id: found.member.id, email: found.member.email || null }, seats: team.seats, used: team.members.length }
}

export async function transferAdmin(store, license, target, { now = Date.now() } = {}) {
  const team = await adminTeam(store, license, now)
  const found = findMember(team, target)
  if (found.error) throw teamError(found.error)
  if (found.member.id === team.adminId) throw teamError('already_admin')
  const previous = team.adminId
  team.adminId = found.member.id
  for (const item of team.members) item.role = item.id === team.adminId ? 'admin' : 'member'
  await saveTeam(store, team, team.stripeSubscriptionId)
  return { admin: { id: found.member.id, email: found.member.email || null }, previous }
}

export async function rotateKey(store, license, { projectId, fingerprint, envelopes, publicKey = null } = {}, { now = Date.now() } = {}) {
  const team = await adminTeam(store, license, now)
  if (!PROJECT_RE.test(String(projectId || ''))) throw teamError('project')
  if (!FINGERPRINT_RE.test(String(fingerprint || ''))) throw teamError('fingerprint')
  if (!envelopes || typeof envelopes !== 'object') throw teamError('envelopes')
  const key = cleanPublicKey(publicKey)
  if (key === undefined) throw teamError('public_key')
  const sealed = {}
  for (const [memberId, envelope] of Object.entries(envelopes)) {
    if (!team.members.some((item) => item.id === memberId)) throw teamError('member_not_found')
    const blob = cleanBlob(envelope, { epk: true })
    if (!blob) throw teamError('envelopes')
    sealed[memberId] = blob
  }
  const missing = team.members.filter((item) => item.id !== team.adminId && !sealed[item.id]).map((item) => item.id)
  const createdAt = new Date(now).toISOString()
  for (const item of team.members) {
    if (item.id === team.adminId) continue
    if (sealed[item.id]) await store.setJSON(envelopeKey(team.id, projectId, item.id), { fingerprint, envelope: sealed[item.id], createdAt })
    else await store.delete(envelopeKey(team.id, projectId, item.id)).catch(() => {})
  }
  // A pending invite carries the old key, so it would hand out a key that no longer opens the notes.
  const stale = pendingInvites(team, now).filter((item) => item.projectId === projectId)
  for (const item of stale) {
    const record = await readRecord(store, inviteRecordKey(item.id))
    if (record) await store.setJSON(inviteRecordKey(item.id), { ...record, wrapped: null, status: 'revoked', revokedAt: createdAt })
  }
  team.invites = (team.invites || []).filter((item) => !stale.some((gone) => gone.id === item.id))
  team.projects = [...new Set([...(team.projects || []), projectId])].slice(-100)
  if (key) {
    const admin = team.members.find((item) => item.id === team.adminId)
    if (admin) admin.publicKey = key
  }
  await saveTeam(store, team, team.stripeSubscriptionId)
  return { rotated: Object.keys(sealed).length, missing, revokedInvites: stale.length }
}

export async function envelopeFor(store, license, projectId, { now = Date.now() } = {}) {
  const team = await loadTeam(store, license?.teamId)
  const access = evaluateTeamAccess(team, license, now)
  if (!access.ok) throw teamError(access.error)
  if (!PROJECT_RE.test(String(projectId || ''))) throw teamError('project')
  const row = await readRecord(store, envelopeKey(team.id, projectId, license.id))
  if (!row?.envelope) throw teamError('no_envelope')
  return { teamId: team.id, memberId: license.id, projectId, fingerprint: row.fingerprint, envelope: row.envelope }
}

export async function registerPublicKey(store, license, publicKey, { now = Date.now() } = {}) {
  const team = await loadTeam(store, license?.teamId)
  const access = evaluateTeamAccess(team, license, now)
  if (!access.ok) throw teamError(access.error)
  const key = cleanPublicKey(publicKey)
  if (!key) throw teamError('public_key')
  const member = team.members.find((item) => item.id === license.id)
  if (member.publicKey === key) return { registered: false }
  member.publicKey = key
  await saveTeam(store, team, team.stripeSubscriptionId)
  return { registered: true }
}

export function publicTeam(team) {
  if (!team) return null
  return {
    id: team.id,
    seats: team.seats,
    used: (team.members || []).length,
    status: team.status,
    interval: team.interval,
    compUntil: team.compUntil,
    graceUntil: team.graceUntil,
  }
}
