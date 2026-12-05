// Team subscriptions. Stripe calls stay in the HTTP layer so this file can run on signed events alone.
import { randomBytes, randomUUID } from 'node:crypto'
import { deriveEnc, deriveId, signLicense } from './pro-core.js'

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

function inviteCode() {
  return randomBytes(9).toString('base64url')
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
  if (!member) return accessError('not_a_member')
  if ((team.members || []).length > team.seats) return accessError('seat_cap')
  if (team.status === 'active') return { ok: true, team }
  if (team.status === 'comp' && Date.parse(team.compUntil) > now) return { ok: true, team }
  if (team.graceUntil && Date.parse(team.graceUntil) > now) return { ok: true, team }
  return accessError('team_inactive')
}

export async function assertTeamAccess(store, license, now = Date.now()) {
  return evaluateTeamAccess(await loadTeam(store, license.teamId), license, now)
}

// Every key of one team carries the same encryption seed. Sync encrypts with a key derived from the
// seed in the license key, so members only read each other's notes if their keys share it. The seed is
// derived from the server secret and the team id, so it needs no extra storage and is the same for the
// admin key, every member key, and any reissued key.
export function teamEncSeed(secret, teamId) {
  return deriveEnc(secret, `team-seed:${teamId}`)
}

function adminKey(secret, teamId, adminId, now) {
  return signLicense({
    id: adminId,
    plan: 'team',
    teamId,
    role: 'admin',
    iat: Math.floor(now / 1000),
  }, secret, { enc: teamEncSeed(secret, teamId) })
}

function memberKey(secret, teamId, memberId, now) {
  return signLicense({
    id: memberId,
    plan: 'team',
    teamId,
    role: 'member',
    iat: Math.floor(now / 1000),
  }, secret, { enc: teamEncSeed(secret, teamId) })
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

export async function createInvite(store, license, { email = null, now = Date.now() } = {}) {
  const team = await loadTeam(store, license.teamId)
  const access = evaluateTeamAccess(team, license, now)
  if (!access.ok) {
    const error = new Error(access.error)
    error.code = 'TEAM'
    throw error
  }
  if (license.role !== 'admin' && license.id !== team.adminId) {
    const error = new Error('admin_required')
    error.code = 'TEAM'
    throw error
  }
  if ((team.members || []).length >= team.seats) {
    const error = new Error('seat_cap')
    error.code = 'TEAM'
    throw error
  }
  const code = inviteCode()
  team.invites.push({ code, email: email || null, createdAt: new Date(now).toISOString() })
  await saveTeam(store, team, team.stripeSubscriptionId)
  await store.setJSON(`invite/${code}`, { teamId: team.id })
  return { code, seats: team.seats, used: team.members.length }
}

export async function acceptInvite(store, code, { secret, email = null, now = Date.now() }) {
  let found = null
  // Invites live on the team record. Tests and the HTTP layer pass teamId when they know it.
  // A scan is avoided: the code is stored at invite/${code}.
  const pointer = await store.get(`invite/${code}`, { type: 'json', consistency: 'strong' }).catch(() => null)
  if (pointer?.teamId) found = await loadTeam(store, pointer.teamId)
  if (!found) {
    const error = new Error('invite_not_found')
    error.code = 'TEAM'
    throw error
  }
  const invite = (found.invites || []).find((item) => item.code === code)
  if (!invite) {
    const error = new Error('invite_not_found')
    error.code = 'TEAM'
    throw error
  }
  if ((found.members || []).length >= found.seats) {
    const error = new Error('seat_cap')
    error.code = 'TEAM'
    throw error
  }
  const access = evaluateTeamAccess({ ...found, members: [...found.members, { id: found.adminId }] }, { id: found.adminId, teamId: found.id }, now)
  if (!access.ok && access.error === 'team_inactive') {
    const error = new Error('team_inactive')
    error.code = 'TEAM'
    throw error
  }
  const memberId = randomUUID()
  const key = memberKey(secret, found.id, memberId, now)
  found.members.push({ id: memberId, email: email || invite.email || null, role: 'member', joinedAt: new Date(now).toISOString() })
  found.invites = found.invites.filter((item) => item.code !== code)
  await saveTeam(store, found, found.stripeSubscriptionId)
  await store.delete(`invite/${code}`)
  return { key, teamId: found.id }
}

export async function rememberInvite(store, teamId, code) {
  await store.setJSON(`invite/${code}`, { teamId })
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
