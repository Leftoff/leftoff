// LEFTOFF_MANAGED — team claim, invite, join, members, removal and key rotation. Network only for these commands.
// The project key never leaves this machine in readable form. Invites carry it wrapped with a
// secret that only lives in the invite code. Rotation seals it to each member's public key.
import fs from 'node:fs'
import path from 'node:path'
import { ensureProjectId, loadLicense, pullSync, resetSyncKey, saveLicense } from './pro.js'
import { generateSyncSecret, keyFingerprint, loadSyncKey, saveSyncKey } from '../lib/sync-key.js'
import {
  createInviteSecret,
  ensureMemberKeyPair,
  formatInviteCode,
  inviteProof,
  loadMemberKeyPair,
  parseDuration,
  parseInviteCode,
  proofVerifier,
  unwrapInvite,
  wrapForInvite,
  wrapForMember,
} from '../lib/team-keys.js'

const JOIN = 'npx leftoff-ai team join'
const CMD = 'npx leftoff-ai team'

function endpoint(root, override) {
  if (override) return String(override).replace(/\/$/, '')
  if (process.env.LEFTOFF_SYNC_URL) {
    return process.env.LEFTOFF_SYNC_URL.replace(/\/api\/sync$/, '').replace(/\/$/, '')
  }
  return 'https://leftoffai.com'
}

function hostOf(base) {
  try {
    return new URL(base).host
  } catch {
    return 'the Leftoff server'
  }
}

// Every server code gets a sentence that says what happened and what to do next.
export function teamMessage(code, detail = {}, { base } = {}) {
  const seats = Number.isFinite(detail.seats) ? detail.seats : null
  switch (code) {
    case 'invite_expired':
      return `This invite has expired. Ask your team admin to run \`${CMD} invite\` and send you a new code.`
    case 'invite_used':
      return `This invite was already used. Each invite works once. Ask your team admin for a new one (\`${CMD} invite\`).`
    case 'invite_revoked':
      return 'The team admin revoked this invite. Ask them for a new one if you still need to join.'
    case 'invite_not_found':
      return 'That invite code is not valid. Copy the whole code (it starts with lo1.) or ask your team admin for a new one.'
    case 'invite_old_format':
      return `That invite code is from an older version of Leftoff. It cannot carry the team key. Ask your team admin to run \`${CMD} invite\` for a new code.`
    case 'invite_email_required':
    case 'invite_email':
      return `This invite is for ${detail.email || 'a specific email address'}. Run the join command again with --email <that address>.`
    case 'invite_ttl':
      return '--expires must be between 1h and 30d, for example 7d or 48h.'
    case 'seat_cap':
      if (detail.pending != null) {
        return `All ${seats ?? ''} seats are taken (${detail.used} member${detail.used === 1 ? '' : 's'}, ${detail.pending} pending invite${detail.pending === 1 ? '' : 's'}). Add seats in \`${CMD} portal\`, revoke a pending invite with \`${CMD} revoke <invite-id>\`, or remove someone with \`${CMD} remove <member>\`.`.replace('All  seats', 'All seats')
      }
      return `The team has no free seat. Ask your team admin to add a seat (\`${CMD} portal\`) or remove someone, then send a new invite.`
    case 'admin_required':
      return `Only the team admin can do that. Run \`${CMD} members\` to see who the admin is.`
    case 'not_a_member':
      return 'This key is not a member of the team. Ask your team admin for a new invite.'
    case 'member_removed':
      return 'You were removed from this team, so this machine can no longer sync with it. Notes already on this machine stay here. Ask the team admin for a new invite if this was a mistake.'
    case 'team_inactive':
      return `The team subscription is not active, so team sync is paused. The team admin can fix billing with \`${CMD} portal\`.`
    case 'team_not_found':
      return 'The server has no record of this team. Check you are logged in with the right team key, or contact support@leftoffai.com.'
    case 'team_required':
      return 'This needs a team key. Log in with your team key first (`npx leftoff-ai login <team-key>`).'
    case 'team_disabled':
      return 'Team is not switched on for this server.'
    case 'member_not_found':
      return `No member matches that. Run \`${CMD} members\` to see each member's ID and email.`
    case 'member_ambiguous':
      return `More than one member matches that. Use more of the ID shown by \`${CMD} members\`, or the full email.`
    case 'cannot_remove_admin':
      return `The team admin cannot be removed. Make someone else admin first with \`${CMD} transfer <member>\`.`
    case 'already_admin':
      return 'That member is already the team admin.'
    case 'no_envelope':
      return `No new team key is waiting for this machine. Ask your team admin to run \`${CMD} rotate-key\`, or to send you a new invite.`
    case 'rate_limit':
      return 'Too many team requests from this network in the last minute. Wait a minute and try again.'
    case 'unauthorized':
      return 'The server did not accept the key on this machine. Log in again with `npx leftoff-ai login <team-key>`.'
    case 'offline':
      return `Could not reach ${hostOf(base)}. Check your connection and run the command again. Nothing was changed.`
    case 'email':
      return 'That email address does not look right. Check it and try again.'
    case 'project':
      return 'This folder has no valid .handoff/project.json. Run `npx leftoff-ai init` here first.'
    default:
      return `The team request failed (${code || 'unknown error'}). Try again, or contact support@leftoffai.com.`
  }
}

function teamFail(code, detail, base) {
  const error = new Error(teamMessage(code, detail, { base }))
  error.code = 'TEAM'
  error.teamCode = code
  return error
}

async function call(base, op, { method = 'POST', credential, body, query = '', fetchImpl, timeout = 10000 } = {}) {
  const fetcher = fetchImpl || globalThis.fetch
  let response
  try {
    response = await fetcher(`${base}/api/team?op=${op}${query}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeout),
    })
  } catch {
    throw teamFail('offline', {}, base)
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw teamFail(payload.error || (response.status === 429 ? 'rate_limit' : `http_${response.status}`), payload, base)
  return payload
}

function teamLicense(root, base) {
  const license = loadLicense(root)
  if (!license || license.payload.plan !== 'team') {
    const error = new Error('This machine has no team key for this repo. Log in with `npx leftoff-ai login <team-key>`, or join with the invite code your admin sent: `npx leftoff-ai team join <code>`.')
    error.code = 'TEAM'
    throw error
  }
  return license
}

function shortId(id) {
  return String(id || '').slice(0, 8)
}

function day(iso) {
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return 'unknown'
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

function readProjectId(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.handoff', 'project.json'), 'utf8'))
    return typeof parsed.id === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.id) ? parsed.id : null
  } catch {
    return null
  }
}

function writeProjectId(root, id) {
  const file = path.join(root, '.handoff', 'project.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ id }, null, 2)}\n`)
}

function syncEndpoint(base) {
  return `${base}/api/sync`
}

async function remoteFingerprint(base, license, projectId, fetchImpl) {
  let response
  try {
    response = await (fetchImpl || globalThis.fetch)(`${syncEndpoint(base)}?project=${encodeURIComponent(projectId)}`, {
      headers: { authorization: `Bearer ${license.credential}` },
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw teamFail('offline', {}, base)
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw teamFail(payload.error || `http_${response.status}`, payload, base)
  return typeof payload.keyFingerprint === 'string' ? payload.keyFingerprint : null
}

async function invite(root, flags, { base, fetchImpl, log }) {
  const license = teamLicense(root, base)
  const stored = loadSyncKey(root)
  if (!stored) {
    throw Object.assign(new Error('This machine has no sync key for this repo yet. Run `npx leftoff-ai login <team-key>` here first, then invite again.'), { code: 'TEAM' })
  }
  const ttlMs = parseDuration(flags.expires ?? flags.days)
  if (ttlMs == null) throw teamFail('invite_ttl', {}, base)
  const email = typeof flags.email === 'string' ? flags.email.trim() : null
  const project = ensureProjectId(root)
  // Never hand out a key that cannot open what is on the server.
  const remote = await remoteFingerprint(base, license, project.id, fetchImpl)
  if (remote && remote !== keyFingerprint(stored.bytes)) {
    throw Object.assign(new Error('The sync key on this machine does not match the team\'s synced notes, so an invite from here would not work. Run this on the machine that last synced, or run `npx leftoff-ai sync pull` to see the problem.'), { code: 'TEAM' })
  }
  const pair = ensureMemberKeyPair(root)
  const secret = createInviteSecret()
  const wrapped = wrapForInvite(secret, { teamId: license.payload.teamId, projectId: project.id, syncKey: stored.bytes })
  const result = await call(base, 'invite', {
    credential: license.credential,
    body: {
      inviteId: secret.inviteId,
      verifier: proofVerifier(inviteProof(secret)),
      wrapped,
      projectId: project.id,
      email,
      ttlMs,
      publicKey: pair.publicKey,
    },
    fetchImpl,
  })
  const code = formatInviteCode(secret)
  const days = Math.round(ttlMs / 86_400_000)
  const span = ttlMs < 86_400_000 ? `${Math.round(ttlMs / 3_600_000)} hours` : `${days} day${days === 1 ? '' : 's'}`
  log(`Invite ${result.inviteId}${email ? ` for ${email}` : ''}. Works once, expires ${day(result.expiresAt)} (in ${span}).`)
  log('Send your teammate this one command. The code is a secret, so share it like a password:')
  log('')
  log(`  ${JOIN} ${code}${email ? ` --email ${email}` : ''}`)
  log('')
  log('They run it inside their clone of this repo. It joins the team and starts syncing, with no recovery code.')
  log(`Seats: ${result.used} in use, ${result.pending} invite${result.pending === 1 ? '' : 's'} pending, ${result.seats} total.`)
  log(`Revoke it with: ${CMD} revoke ${result.inviteId}`)
  if (project.created) log('Created .handoff/project.json. Commit it so teammates\' clones sync the same project.')
  return 0
}

async function join(root, flags, { base, fetchImpl, log, warn }) {
  const raw = flags._?.[2]
  if (!raw) {
    warn(`Usage: team join <invite-code> [--email <address>]`)
    return 1
  }
  const parsed = parseInviteCode(raw)
  if (!parsed) {
    if (/^[A-Za-z0-9_-]{6,64}$/.test(String(raw).trim())) throw teamFail('invite_old_format', {}, base)
    throw teamFail('invite_not_found', {}, base)
  }
  const email = typeof flags.email === 'string' ? flags.email.trim() : null
  const pair = ensureMemberKeyPair(root)
  const body = { inviteId: parsed.inviteId, proof: inviteProof(parsed), email, publicKey: pair.publicKey }
  const local = readProjectId(root)
  if (local) {
    // Check first, so running this in the wrong folder does not use up the invite.
    const check = await call(base, 'join', { body: { ...body, check: true }, fetchImpl })
    if (check.projectId !== local) {
      throw Object.assign(new Error(`This invite is for a different Leftoff project than this folder (this folder is ${shortId(local)}, the invite is for ${shortId(check.projectId)}). Run the command inside your clone of the repo your admin invited you to. The invite was not used.`), { code: 'TEAM' })
    }
  }
  const result = await call(base, 'join', { body, fetchImpl })
  const opened = unwrapInvite(parsed, { teamId: result.teamId, wrapped: result.wrapped })
  if (!opened || opened.projectId !== result.projectId) {
    // The server gave back something the code does not open. Do not save a key that would fail.
    throw Object.assign(new Error('Joined the team, but the invite did not contain a usable project key. Ask your team admin to run `npx leftoff-ai team rotate-key`; this machine picks up the key on its next sync.'), { code: 'TEAM' })
  }
  saveLicense(root, result.key)
  saveSyncKey(root, opened.syncKey, 'team-invite')
  let projectNote = null
  if (!local) {
    writeProjectId(root, opened.projectId)
    projectNote = 'Created .handoff/project.json for the team project.'
  }
  log(`Joined team ${shortId(result.teamId)} as a member.`)
  log('The team\'s encryption key came inside the invite. Leftoff\'s server never saw it in readable form.')
  if (projectNote) log(projectNote)
  try {
    const synced = await pullSync(root, { fetchImpl, endpoint: syncEndpoint(base), pushMerges: true })
    const useful = synced.notes.filter((note) => /^(pulled|merged|kept) /.test(note))
    if (useful.length) for (const note of useful) log(note)
    else log('Already up to date with the team\'s synced notes.')
    log('This machine now syncs the shared project notes.')
  } catch (error) {
    log(`Joined, but the first sync did not finish: ${error.message} Run \`npx leftoff-ai sync\` to retry.`)
  }
  if (!fs.existsSync(path.join(root, '.handoff', 'hooks'))) log('Run `npx leftoff-ai init` once to wire Claude Code, Cursor and Codex in this clone.')
  return 0
}

async function members(root, { base, fetchImpl, log }) {
  const license = teamLicense(root, base)
  const result = await call(base, 'members', { method: 'GET', credential: license.credential, fetchImpl })
  const me = result.members.find((item) => item.id === result.you)
  if (me && !me.canRotate) {
    // Machines that joined with an older version have no key pair. Register one so rotated keys can reach them.
    const pair = ensureMemberKeyPair(root)
    await call(base, 'pubkey', { credential: license.credential, body: { publicKey: pair.publicKey }, fetchImpl }).catch(() => null)
  }
  log(`Team ${shortId(result.teamId)} · ${result.members.length} of ${result.seats} seats in use · ${result.status}`)
  const rows = result.members.map((item) => [shortId(item.id), item.role, item.email || '(no email)', day(item.joinedAt), item.id === result.you ? '(you)' : ''])
  const width = Math.max(5, ...rows.map((row) => row[2].length))
  log(`  ${'ID'.padEnd(8)}  ${'ROLE'.padEnd(6)}  ${'EMAIL'.padEnd(width)}  JOINED`)
  for (const row of rows) log(`  ${row[0].padEnd(8)}  ${row[1].padEnd(6)}  ${row[2].padEnd(width)}  ${row[3]}${row[4] ? `  ${row[4]}` : ''}`)
  if (result.invites.length) {
    log('Pending invites')
    for (const item of result.invites) log(`  ${item.id}  ${item.email || '(any email)'}  expires ${day(item.expiresAt)}`)
  }
  return 0
}

async function rotate(root, flags, { base, fetchImpl, log }) {
  const license = teamLicense(root, base)
  const listing = await call(base, 'members', { method: 'GET', credential: license.credential, fetchImpl })
  if (!listing.youAreAdmin) throw teamFail('admin_required', {}, base)
  const project = ensureProjectId(root)
  // Pull first with the old key, so the newest teammate notes are kept before the copy is replaced.
  try {
    await pullSync(root, { fetchImpl, endpoint: syncEndpoint(base), pushMerges: true })
  } catch (error) {
    if (error.code !== 'KEY_MISMATCH') throw error
  }
  const bytes = generateSyncSecret()
  const fingerprint = keyFingerprint(bytes)
  const envelopes = {}
  const missing = []
  for (const item of listing.members) {
    if (item.role === 'admin') continue
    if (!item.publicKey) {
      missing.push(item)
      continue
    }
    envelopes[item.id] = wrapForMember(item.publicKey, { teamId: listing.teamId, memberId: item.id, projectId: project.id, syncKey: bytes, fingerprint })
  }
  const pair = ensureMemberKeyPair(root)
  const result = await call(base, 'rotate', {
    credential: license.credential,
    body: { projectId: project.id, fingerprint, envelopes, publicKey: pair.publicKey },
    fetchImpl,
  })
  const reset = await resetSyncKey(root, { fetchImpl, endpoint: syncEndpoint(base), bytes })
  log(`Rotated the team key for this project. Notes on the server are now encrypted with a new key.`)
  log(`${result.rotated} teammate${result.rotated === 1 ? '' : 's'} get${result.rotated === 1 ? 's' : ''} the new key automatically on their next sync. Removed members cannot get it.`)
  for (const item of missing) log(`${item.email || shortId(item.id)} joined with an older version of Leftoff and needs a new invite to get the new key.`)
  if (result.revokedInvites) log(`Revoked ${result.revokedInvites} pending invite${result.revokedInvites === 1 ? '' : 's'} that carried the old key. Send new ones with \`${CMD} invite\`.`)
  log('New recovery code for your own other machines (save it in a password manager):')
  log(reset.code)
  return 0
}

export async function runTeamCommand(root, flags = {}, io = {}) {
  const log = io.log || ((message) => process.stdout.write(`${message}\n`))
  const warn = io.warn || ((message) => process.stderr.write(`${message}\n`))
  const sub = flags._?.[1]
  const base = endpoint(root, io.endpoint)
  const fetchImpl = io.fetchImpl
  const ctx = { base, fetchImpl, log, warn }
  try {
    if (sub === 'status') {
      const license = loadLicense(root)
      if (!license) {
        warn('Not logged in. Run `npx leftoff-ai login <license-key>`, or `npx leftoff-ai team join <code>` with an invite. No request was sent.')
        return 1
      }
      if (license.payload.plan !== 'team') {
        log('This machine is using a Founding Member key.')
        log('A Founding Member can claim one free Team seat for 12 months with `team claim`.')
        return 0
      }
      const payload = await call(base, 'status', { method: 'GET', credential: license.credential, fetchImpl })
      if (payload.removed) {
        warn(teamMessage('member_removed'))
        return 1
      }
      log(`Team ${shortId(payload.team?.id)} · ${payload.role || 'member'} · ${payload.team?.used || 0} of ${payload.team?.seats || 0} seats · ${payload.team?.status || 'unknown'}`)
      return 0
    }
    if (sub === 'claim') {
      const license = loadLicense(root)
      if (!license || license.payload.plan !== 'pro') {
        warn('Log in with a Founding Member key first.')
        return 1
      }
      const result = await call(base, 'claim', { credential: license.credential, fetchImpl })
      saveLicense(root, result.key)
      log(result.created ? 'Claimed a free Team seat for 12 months.' : 'This Founding Member key already has a Team seat.')
      log('This machine now syncs as the team admin. The team key is in .handoff/state/license.json.')
      return 0
    }
    if (sub === 'invite') return await invite(root, flags, ctx)
    if (sub === 'join') return await join(root, flags, ctx)
    if (sub === 'members') return await members(root, ctx)
    if (sub === 'remove') {
      const target = flags._?.[2]
      if (!target) {
        warn('Usage: team remove <member-id-or-email> [--rotate]')
        return 1
      }
      const license = teamLicense(root, base)
      const result = await call(base, 'remove', { credential: license.credential, body: { member: target }, fetchImpl })
      log(`Removed ${result.removed.email || shortId(result.removed.id)} (${shortId(result.removed.id)}). Their machines can no longer sync with the team.`)
      log(`Seats: ${result.used} of ${result.seats} in use. Lower the seat count in \`${CMD} portal\` if you want to pay for fewer.`)
      log('They keep the notes that were already on their machines. Leftoff cannot delete files on someone else\'s computer.')
      if (flags.rotate) {
        try {
          return await rotate(root, flags, ctx)
        } catch (error) {
          warn(`The removal is done, but the key rotation did not finish: ${error.message}`)
          warn(`Run \`${CMD} rotate-key\` to finish it. Until then, notes are still encrypted with the old key.`)
          return 1
        }
      }
      log(`To make sure notes written from now on are unreadable to them, run: ${CMD} rotate-key`)
      return 0
    }
    if (sub === 'revoke') {
      const id = flags._?.[2]
      if (!id) {
        warn('Usage: team revoke <invite-id>')
        return 1
      }
      const license = teamLicense(root, base)
      await call(base, 'revoke', { credential: license.credential, body: { inviteId: id }, fetchImpl })
      log(`Revoked invite ${id}. Its code no longer works.`)
      return 0
    }
    if (sub === 'transfer') {
      const target = flags._?.[2]
      if (!target) {
        warn('Usage: team transfer <member-id-or-email>')
        return 1
      }
      const license = teamLicense(root, base)
      const result = await call(base, 'transfer', { credential: license.credential, body: { member: target }, fetchImpl })
      log(`${result.admin.email || shortId(result.admin.id)} is now the team admin. You are a member and keep syncing.`)
      log('Billing stays on the same Stripe customer. The new admin can update the card and email in `team portal`.')
      return 0
    }
    if (sub === 'rotate-key') return await rotate(root, flags, ctx)
    if (sub === 'portal') {
      const license = teamLicense(root, base)
      const result = await call(base, 'portal', { credential: license.credential, fetchImpl })
      log('Open this Stripe billing portal link to change seats, update the card, see invoices, or cancel:')
      log(result.url)
      return 0
    }
    warn('Usage: team status | invite [--email <address>] [--expires 7d] | join <code> | members | remove <member> [--rotate] | revoke <invite-id> | transfer <member> | rotate-key | claim | portal')
    return 1
  } catch (error) {
    warn(error.message)
    return 1
  }
}

// For `doctor`. Local checks always; one status request only when a team key is saved here.
export async function teamDoctorChecks(root, io = {}) {
  let license = null
  try {
    license = loadLicense(root)
  } catch {
    return []
  }
  if (!license || license.payload.plan !== 'team') return []
  const checks = []
  checks.push(loadSyncKey(root)
    ? { id: 'team-key', ok: true, title: 'This machine has the team sync key' }
    : { id: 'team-key', ok: false, title: 'This machine has a team key but no sync key', detail: 'Ask your team admin for an invite and run npx leftoff-ai team join <code>, or log in with --recovery <code>.' })
  if (!loadMemberKeyPair(root)) {
    checks.push({ id: 'team-rotation', ok: true, level: 'info', title: 'This machine cannot receive rotated team keys yet', detail: 'It joined with an older version of Leftoff. Run npx leftoff-ai team members once to register it, or ask for a new invite.' })
  }
  const base = endpoint(root, io.endpoint)
  try {
    const payload = await call(base, 'status', { method: 'GET', credential: license.credential, fetchImpl: io.fetchImpl, timeout: 4000 })
    if (payload.removed) checks.push({ id: 'team', ok: false, title: 'You were removed from this team', detail: teamMessage('member_removed') })
    else if (!payload.member) checks.push({ id: 'team', ok: false, title: 'This key is not on the team', detail: teamMessage('not_a_member') })
    else if (payload.team?.status !== 'active' && payload.team?.status !== 'comp' && !(payload.team?.graceUntil && Date.parse(payload.team.graceUntil) > Date.now())) {
      checks.push({ id: 'team', ok: false, title: `The team subscription is ${payload.team?.status || 'not active'}`, detail: teamMessage('team_inactive') })
    } else {
      checks.push({ id: 'team', ok: true, title: `Team member (${payload.role || 'member'}), ${payload.team?.used || 0} of ${payload.team?.seats || 0} seats in use` })
    }
  } catch (error) {
    checks.push({ id: 'team', ok: true, level: 'info', title: 'Could not check team membership', detail: error.message })
  }
  return checks
}
