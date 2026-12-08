// Test helpers that do what the admin's and joiner's clients do, without the CLI.
import { randomBytes } from 'node:crypto'
import { acceptInvite, createInvite } from '../src/lib/team-core.js'
import { createInviteSecret, generateMemberKeyPair, inviteProof, proofVerifier, wrapForInvite } from '../src/lib/team-keys.js'

export const TEST_PROJECT = '66666666-6666-4666-8666-666666666666'

export async function makeInvite(store, admin, { email = null, now, ttlMs, projectId = TEST_PROJECT, syncKey = randomBytes(32), publicKey = null } = {}) {
  const secret = createInviteSecret()
  const result = await createInvite(store, admin, {
    inviteId: secret.inviteId,
    verifier: proofVerifier(inviteProof(secret)),
    wrapped: wrapForInvite(secret, { teamId: admin.teamId, projectId, syncKey }),
    projectId,
    email,
    ttlMs,
    publicKey,
    now,
  })
  return { ...result, secret, syncKey, projectId }
}

export async function joinInvite(store, invite, { secret, now, email = null, pair = generateMemberKeyPair(), check = false } = {}) {
  const result = await acceptInvite(store, {
    inviteId: invite.secret.inviteId,
    proof: inviteProof(invite.secret),
    email,
    publicKey: pair.publicKey,
  }, { secret, now, check })
  return { ...result, pair }
}
