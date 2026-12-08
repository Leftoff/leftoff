import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { signLicense, verifyLicense } from '../src/lib/pro-core.js'
import {
  envelopeFor,
  evaluateTeamAccess,
  inviteRecordKey,
  membersFor,
  provisionTeamCheckout,
  removeMember,
  revokeInvite,
  rotateKey,
  transferAdmin,
} from '../src/lib/team-core.js'
import { handleTeamHttp } from '../src/lib/team-http.js'
import {
  createInviteSecret,
  formatInviteCode,
  generateMemberKeyPair,
  inviteProof,
  parseDuration,
  parseInviteCode,
  unwrapForMember,
  unwrapInvite,
  wrapForInvite,
  wrapForMember,
} from '../src/lib/team-keys.js'
import { teamMessage } from '../src/hook/team.js'
import { keyFingerprint } from '../src/lib/sync-key.js'
import { joinInvite, makeInvite, TEST_PROJECT } from '../test-support/team.js'
import { listen, memoryStore, runCli } from '../test-support/team-server.js'
import { remove, tempDir } from '../test-support/helpers.js'

const SECRET = 'team-invite-test-secret-not-real'
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
const DAY = 86_400_000

async function team(store, seats = 3, id = 'cs_test_invites00000001') {
  const created = await provisionTeamCheckout(store, {
    id, mode: 'subscription', customer: 'cus_test_inv', subscription: `sub_${id}`,
    metadata: { kind: 'team', seats: String(seats), interval: 'month' }, customer_details: { email: 'admin@example.test' },
  }, { secret: SECRET, now: NOW })
  return { ...created, admin: verifyLicense(created.key, SECRET) }
}

// ---------- Crypto ----------

test('invite codes round-trip, and links or junk are handled', () => {
  const secret = createInviteSecret()
  const code = formatInviteCode(secret)
  assert.match(code, /^lo1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(parseInviteCode(code), secret)
  assert.deepEqual(parseInviteCode(`  https://leftoffai.com/team/join#${code} `), secret)
  for (const bad of ['', 'lo1', 'abcdefghijkl', `lo2.${secret.inviteId}.${secret.secret}`, `lo1.${secret.inviteId}.short`, code.slice(0, -1)]) {
    assert.equal(parseInviteCode(bad), null, bad)
  }
})

test('the wrapped project key opens only with the code, the same team, and the same invite', () => {
  const secret = createInviteSecret()
  const syncKey = randomBytes(32)
  const wrapped = wrapForInvite(secret, { teamId: 'team-a', projectId: TEST_PROJECT, syncKey })
  assert.ok(!JSON.stringify(wrapped).includes(syncKey.toString('base64url')))
  const opened = unwrapInvite(secret, { teamId: 'team-a', wrapped })
  assert.equal(opened.projectId, TEST_PROJECT)
  assert.ok(opened.syncKey.equals(syncKey))
  assert.equal(unwrapInvite(createInviteSecret(), { teamId: 'team-a', wrapped }), null)
  assert.equal(unwrapInvite(secret, { teamId: 'team-b', wrapped }), null)
  assert.equal(unwrapInvite(secret, { teamId: 'team-a', wrapped: { ...wrapped, ciphertext: wrapped.ciphertext.slice(1) } }), null)
  // The proof the server checks is not the wrap key, and cannot be turned into it.
  assert.notEqual(inviteProof(secret), secret.secret)
})

test('a rotated key sealed to one member opens only with that member\'s private key', () => {
  const alice = generateMemberKeyPair()
  const bob = generateMemberKeyPair()
  const syncKey = randomBytes(32)
  const fingerprint = keyFingerprint(syncKey)
  const envelope = wrapForMember(alice.publicKey, { teamId: 't', memberId: 'm1', projectId: TEST_PROJECT, syncKey, fingerprint })
  const opened = unwrapForMember(alice, { teamId: 't', memberId: 'm1', projectId: TEST_PROJECT, envelope })
  assert.ok(opened.syncKey.equals(syncKey))
  assert.equal(opened.fingerprint, fingerprint)
  assert.equal(unwrapForMember(bob, { teamId: 't', memberId: 'm1', projectId: TEST_PROJECT, envelope }), null)
  assert.equal(unwrapForMember(alice, { teamId: 't', memberId: 'm2', projectId: TEST_PROJECT, envelope }), null)
})

test('invite lifetimes default to 7 days and stay between 1 hour and 30 days', () => {
  assert.equal(parseDuration(undefined), 7 * DAY)
  assert.equal(parseDuration('3d'), 3 * DAY)
  assert.equal(parseDuration('48h'), 2 * DAY)
  assert.equal(parseDuration('14'), 14 * DAY)
  for (const bad of ['0', '31d', '30m', 'soon', '-1']) assert.equal(parseDuration(bad), null, bad)
})

// ---------- Server rules ----------

test('invites are single use, expire, can be revoked, and need the real code', async () => {
  const store = memoryStore()
  const { admin } = await team(store, 5)
  const used = await makeInvite(store, admin, { now: NOW })
  const dry = await joinInvite(store, used, { secret: SECRET, now: NOW, check: true })
  assert.deepEqual(dry, { ok: true, teamId: admin.teamId, projectId: TEST_PROJECT, pair: dry.pair })
  const joined = await joinInvite(store, used, { secret: SECRET, now: NOW })
  assert.equal(verifyLicense(joined.key, SECRET).role, 'member')
  assert.ok(unwrapInvite(used.secret, { teamId: joined.teamId, wrapped: joined.wrapped }).syncKey.equals(used.syncKey))
  await assert.rejects(() => joinInvite(store, used, { secret: SECRET, now: NOW }), /invite_used/)
  // The used record no longer holds the wrapped key.
  assert.equal((await store.get(inviteRecordKey(used.inviteId))).wrapped, null)

  const short = await makeInvite(store, admin, { now: NOW, ttlMs: 3_600_000 })
  await assert.rejects(() => joinInvite(store, short, { secret: SECRET, now: NOW + 3_600_001 }), /invite_expired/)

  const revoked = await makeInvite(store, admin, { now: NOW })
  await revokeInvite(store, admin, revoked.inviteId, { now: NOW })
  await assert.rejects(() => joinInvite(store, revoked, { secret: SECRET, now: NOW }), /invite_revoked/)

  const guessed = await makeInvite(store, admin, { now: NOW })
  const wrong = { ...guessed, secret: { inviteId: guessed.inviteId, secret: createInviteSecret().secret } }
  await assert.rejects(() => joinInvite(store, wrong, { secret: SECRET, now: NOW }), /invite_not_found/)
})

test('an invite bound to an email only works with that email', async () => {
  const store = memoryStore()
  const { admin } = await team(store)
  const invite = await makeInvite(store, admin, { now: NOW, email: 'dev@example.test' })
  await assert.rejects(() => joinInvite(store, invite, { secret: SECRET, now: NOW }), (error) => error.message === 'invite_email_required' && error.detail.email === 'd***@example.test')
  await assert.rejects(() => joinInvite(store, invite, { secret: SECRET, now: NOW, email: 'other@example.test' }), /invite_email/)
  const ok = await joinInvite(store, invite, { secret: SECRET, now: NOW, email: 'DEV@example.test' })
  assert.ok(ok.key)
})

test('seats come from the Stripe quantity and pending invites count against them', async () => {
  const store = memoryStore()
  const { admin } = await team(store, 2)
  const first = await makeInvite(store, admin, { now: NOW })
  await assert.rejects(() => makeInvite(store, admin, { now: NOW }), (error) => error.message === 'seat_cap' && error.detail.used === 1 && error.detail.pending === 1)
  // An expired invite frees its seat again.
  await makeInvite(store, admin, { now: NOW + 8 * DAY })
  await assert.rejects(() => joinInvite(store, first, { secret: SECRET, now: NOW + 8 * DAY }), /invite_expired/)
})

test('only the admin invites, removes, transfers and rotates; removal cuts off sync', async () => {
  const store = memoryStore()
  const { admin, teamId } = await team(store, 3)
  const a = await joinInvite(store, await makeInvite(store, admin, { now: NOW, email: 'a@example.test' }), { secret: SECRET, now: NOW, email: 'a@example.test' })
  const b = await joinInvite(store, await makeInvite(store, admin, { now: NOW }), { secret: SECRET, now: NOW })
  const memberA = verifyLicense(a.key, SECRET)
  const memberB = verifyLicense(b.key, SECRET)
  await assert.rejects(() => makeInvite(store, memberA, { now: NOW }), /admin_required/)
  await assert.rejects(() => removeMember(store, memberA, memberB.id, { now: NOW }), /admin_required/)
  await assert.rejects(() => removeMember(store, admin, admin.id, { now: NOW }), /cannot_remove_admin/)
  await assert.rejects(() => removeMember(store, admin, 'nobody@example.test', { now: NOW }), /member_not_found/)

  const listing = await membersFor(store, memberA, { now: NOW })
  assert.equal(listing.members.length, 3)
  assert.equal(listing.youAreAdmin, false)
  assert.equal(listing.members.find((m) => m.id === admin.id).role, 'admin')
  assert.ok(listing.members.every((m) => !('publicKey' in m)))

  const removed = await removeMember(store, admin, 'a@example.test', { now: NOW })
  assert.equal(removed.removed.id, memberA.id)
  assert.deepEqual(evaluateTeamAccess(await store.get(`team/${teamId}`), memberA, NOW), { ok: false, error: 'member_removed' })
  assert.equal(evaluateTeamAccess(await store.get(`team/${teamId}`), memberB, NOW).ok, true)

  // Rotation: B gets an envelope, A does not, and a pending invite with the old key is revoked.
  const pending = await makeInvite(store, admin, { now: NOW })
  const newKey = randomBytes(32)
  const fingerprint = keyFingerprint(newKey)
  const envelope = wrapForMember(b.pair.publicKey, { teamId, memberId: memberB.id, projectId: TEST_PROJECT, syncKey: newKey, fingerprint })
  await assert.rejects(() => rotateKey(store, memberB, { projectId: TEST_PROJECT, fingerprint, envelopes: {} }, { now: NOW }), /admin_required/)
  await assert.rejects(() => rotateKey(store, admin, { projectId: TEST_PROJECT, fingerprint, envelopes: { [memberA.id]: envelope } }, { now: NOW }), /member_not_found/)
  const rotated = await rotateKey(store, admin, { projectId: TEST_PROJECT, fingerprint, envelopes: { [memberB.id]: envelope } }, { now: NOW })
  assert.deepEqual(rotated, { rotated: 1, missing: [], revokedInvites: 1 })
  await assert.rejects(() => joinInvite(store, pending, { secret: SECRET, now: NOW }), /invite_revoked/)
  const got = await envelopeFor(store, memberB, TEST_PROJECT, { now: NOW })
  assert.ok(unwrapForMember(b.pair, { teamId, memberId: memberB.id, projectId: TEST_PROJECT, envelope: got.envelope }).syncKey.equals(newKey))
  await assert.rejects(() => envelopeFor(store, memberA, TEST_PROJECT, { now: NOW }), /member_removed/)

  // Admin transfer: the team record decides, so the old admin key stops being an admin key.
  await transferAdmin(store, admin, memberB.id, { now: NOW })
  await assert.rejects(() => makeInvite(store, admin, { now: NOW }), /admin_required/)
  assert.ok((await makeInvite(store, memberB, { now: NOW })).inviteId)
  const portal = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=portal', { method: 'POST', headers: { authorization: `Bearer ${a.key}` } }), { store, secret: SECRET, env: { TEAM_ENABLED: '1' }, now: NOW, rate: { limit: 1000 } })
  assert.equal(portal.status, 403)
})

test('team HTTP errors use clear status codes and never leak the verifier or wrapped key', async () => {
  const store = memoryStore()
  const { key, admin } = await team(store, 2)
  const base = { store, secret: SECRET, env: { TEAM_ENABLED: '1' }, now: NOW, rate: { limit: 1000 } }
  const post = (op, body, credential) => handleTeamHttp(new Request(`https://leftoffai.com/api/team?op=${op}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}) }, body: JSON.stringify(body),
  }), base)
  const invite = await makeInvite(store, admin, { now: NOW })
  const full = await post('invite', { inviteId: 'A'.repeat(16), verifier: 'a'.repeat(64), wrapped: invite.secret && { iv: 'aa', tag: 'bb', ciphertext: 'cc' }, projectId: TEST_PROJECT }, key)
  assert.equal(full.status, 409)
  assert.deepEqual(await full.json(), { error: 'seat_cap', seats: 2, used: 1, pending: 1 })
  const members = await handleTeamHttp(new Request('https://leftoffai.com/api/team?op=members', { headers: { authorization: `Bearer ${key}` } }), base)
  const text = await members.text()
  assert.equal(members.status, 200)
  const record = await store.get(inviteRecordKey(invite.inviteId))
  assert.ok(!text.includes(record.verifier))
  assert.ok(!text.includes(record.wrapped.ciphertext))
  const joined = await post('join', { inviteId: invite.inviteId, proof: inviteProof(invite.secret) })
  assert.equal(joined.status, 200)
  const again = await post('join', { inviteId: invite.inviteId, proof: inviteProof(invite.secret) })
  assert.equal(again.status, 410)
  assert.deepEqual(await again.json(), { error: 'invite_used' })
  const forged = signLicense({ id: admin.id, plan: 'team', teamId: admin.teamId, role: 'admin' }, 'not-the-secret')
  assert.equal((await post('remove', { member: 'x' }, forged)).status, 401)
})

test('every team error has a plain-English sentence that says what to do', () => {
  const codes = ['invite_expired', 'invite_used', 'invite_revoked', 'invite_not_found', 'invite_old_format', 'invite_email', 'invite_email_required', 'invite_ttl', 'seat_cap', 'admin_required', 'not_a_member', 'member_removed', 'team_inactive', 'team_not_found', 'member_not_found', 'member_ambiguous', 'cannot_remove_admin', 'no_envelope', 'rate_limit', 'unauthorized', 'offline']
  for (const code of codes) {
    const message = teamMessage(code, { seats: 3, used: 2, pending: 1, email: 'd***@example.test' }, { base: 'https://leftoffai.com' })
    assert.ok(!message.includes(code), `${code} should not leak its code: ${message}`)
    assert.ok(message.length > 30, code)
    assert.match(message, /\.$|\)\.?$/, code)
  }
  assert.match(teamMessage('seat_cap', { seats: 3, used: 2, pending: 1 }), /All 3 seats are taken \(2 members, 1 pending invite\)/)
  assert.match(teamMessage('offline', {}, { base: 'https://leftoffai.com' }), /Could not reach leftoffai\.com/)
})

// ---------- CLI, end to end over HTTP ----------

test('cli: invite, one-command join, sync both ways, remove, rotate, and rejected invites', async () => {
  const dirs = { admin: tempDir(), b: tempDir(), c: tempDir() }
  const syncStore = memoryStore()
  const licenseStore = memoryStore()
  const srv = await listen({ syncStore, licenseStore, secret: SECRET })
  const env = { LEFTOFF_SYNC_URL: srv.url }
  try {
    const created = await provisionTeamCheckout(licenseStore, {
      id: 'cs_test_invitecli000001', mode: 'subscription', customer: 'cus_test_cli', subscription: 'sub_test_cli',
      metadata: { kind: 'team', seats: '3', interval: 'month' }, customer_details: { email: 'admin@example.test' },
    }, { secret: SECRET })
    assert.equal((await runCli(dirs.admin, ['init'], env)).status, 0)
    assert.equal((await runCli(dirs.admin, ['login', created.key], env)).status, 0)
    fs.writeFileSync(path.join(dirs.admin, '.handoff', 'NEXT.md'), '# Next\n\n- From the admin\n')
    assert.equal((await runCli(dirs.admin, ['sync', 'push'], env)).status, 0)

    const inviteB = await runCli(dirs.admin, ['team', 'invite', '--email', 'b@example.test', '--expires', '3d'], env)
    assert.equal(inviteB.status, 0, inviteB.stderr)
    assert.match(inviteB.stdout, /Works once, expires .* \(in 3 days\)/)
    const codeB = /team join (lo1\.\S+)/.exec(inviteB.stdout)[1]
    const inviteC = await runCli(dirs.admin, ['team', 'invite'], env)
    const codeC = /team join (lo1\.\S+)/.exec(inviteC.stdout)[1]

    // Seat cap: 1 admin + 2 pending = 3 seats.
    const full = await runCli(dirs.admin, ['team', 'invite'], env)
    assert.equal(full.status, 1)
    assert.match(full.stderr, /All 3 seats are taken \(1 member, 2 pending invites\)/)

    // Email-bound invite without the email: plain error, invite not used.
    const noEmail = await runCli(dirs.b, ['team', 'join', codeB], env)
    assert.equal(noEmail.status, 1)
    assert.match(noEmail.stderr, /This invite is for b\*\*\*@example\.test\. Run the join command again with --email/)

    const joinB = await runCli(dirs.b, ['team', 'join', codeB, '--email', 'b@example.test'], env)
    assert.equal(joinB.status, 0, joinB.stderr)
    assert.match(joinB.stdout, /Joined team/)
    assert.match(joinB.stdout, /pulled NEXT.md/)
    assert.match(fs.readFileSync(path.join(dirs.b, '.handoff', 'NEXT.md'), 'utf8'), /From the admin/)

    const reused = await runCli(dirs.c, ['team', 'join', codeB, '--email', 'b@example.test'], env)
    assert.equal(reused.status, 1)
    assert.match(reused.stderr, /already used\. Each invite works once/)

    const joinC = await runCli(dirs.c, ['team', 'join', codeC], env)
    assert.equal(joinC.status, 0, joinC.stderr)

    // Both directions.
    fs.writeFileSync(path.join(dirs.b, '.handoff', 'DECISIONS.md'), '# Decisions\n\n- From B\n')
    assert.equal((await runCli(dirs.b, ['sync', 'push'], env)).status, 0)
    assert.equal((await runCli(dirs.admin, ['sync', 'pull'], env)).status, 0)
    assert.match(fs.readFileSync(path.join(dirs.admin, '.handoff', 'DECISIONS.md'), 'utf8'), /From B/)

    const members = await runCli(dirs.admin, ['team', 'members'], env)
    assert.equal(members.status, 0, members.stderr)
    assert.match(members.stdout, /3 of 3 seats in use/)
    assert.match(members.stdout, /admin\s+admin@example\.test/)
    assert.match(members.stdout, /member\s+b@example\.test/)

    const notAdmin = await runCli(dirs.b, ['team', 'remove', 'admin@example.test'], env)
    assert.equal(notAdmin.status, 1)
    assert.match(notAdmin.stderr, /Only the team admin can do that/)

    const doctorB = await runCli(dirs.b, ['doctor', '--json'], env)
    const checksB = JSON.parse(doctorB.stdout)
    assert.ok(checksB.find((check) => check.id === 'team' && check.ok && /Team member \(member\)/.test(check.title)))

    // Remove B and rotate in one go. C picks up the new key on its next sync; B is refused.
    const removed = await runCli(dirs.admin, ['team', 'remove', 'b@example.test', '--rotate'], env)
    assert.equal(removed.status, 0, removed.stderr)
    assert.match(removed.stdout, /They keep the notes that were already on their machines/)
    assert.match(removed.stdout, /1 teammate gets the new key automatically/)

    fs.writeFileSync(path.join(dirs.admin, '.handoff', 'NEXT.md'), '# Next\n\n- After rotation\n')
    assert.equal((await runCli(dirs.admin, ['sync', 'push'], env)).status, 0)
    const pullC = await runCli(dirs.c, ['sync', 'pull'], env)
    assert.equal(pullC.status, 0, pullC.stderr)
    assert.match(pullC.stdout, /got the rotated team key/)
    assert.match(fs.readFileSync(path.join(dirs.c, '.handoff', 'NEXT.md'), 'utf8'), /After rotation/)

    const pullB = await runCli(dirs.b, ['sync', 'pull'], env)
    assert.equal(pullB.status, 1)
    assert.match(pullB.stderr, /You were removed from this team/)
    assert.match(fs.readFileSync(path.join(dirs.b, '.handoff', 'NEXT.md'), 'utf8'), /From the admin/)
    const doctorRemoved = JSON.parse((await runCli(dirs.b, ['doctor', '--json'], env)).stdout)
    assert.ok(doctorRemoved.find((check) => check.id === 'team' && !check.ok && /removed/.test(check.title)))

    // Expired invite: move the expiry into the past on the server record.
    const late = await runCli(dirs.admin, ['team', 'invite', '--expires', '1h'], env)
    const lateCode = /team join (lo1\.\S+)/.exec(late.stdout)[1]
    const lateId = lateCode.split('.')[1]
    const record = await licenseStore.get(inviteRecordKey(lateId))
    await licenseStore.setJSON(inviteRecordKey(lateId), { ...record, expiresAt: new Date(Date.now() - 1000).toISOString() })
    const fresh = tempDir()
    try {
      const expired = await runCli(fresh, ['team', 'join', lateCode], env)
      assert.equal(expired.status, 1)
      assert.match(expired.stderr, /This invite has expired\. Ask your team admin to run `npx leftoff-ai team invite`/)
      const old = await runCli(fresh, ['team', 'join', 'abcdefghijkl'], env)
      assert.match(old.stderr, /from an older version of Leftoff/)
      const offline = await runCli(fresh, ['team', 'join', lateCode], { LEFTOFF_SYNC_URL: 'http://127.0.0.1:9/api/sync' })
      assert.equal(offline.status, 1)
      assert.match(offline.stderr, /Could not reach 127\.0\.0\.1:9\. Check your connection/)
    } finally {
      remove(fresh)
    }

    // Nothing on the server can open the notes: no sync key, invite secret or private key is stored.
    const stored = JSON.stringify([...syncStore.dump().values(), ...licenseStore.dump().values()])
    for (const dir of Object.values(dirs)) {
      const syncKey = JSON.parse(fs.readFileSync(path.join(dir, '.handoff/state/sync-key.json'), 'utf8')).secret
      const pair = JSON.parse(fs.readFileSync(path.join(dir, '.handoff/state/member-key.json'), 'utf8'))
      assert.ok(!stored.includes(syncKey))
      assert.ok(!stored.includes(pair.privateKey))
    }
    for (const code of [codeB, codeC, lateCode]) assert.ok(!stored.includes(code.split('.')[2]))
  } finally {
    await srv.close()
    for (const dir of Object.values(dirs)) remove(dir)
  }
})
