// True end-to-end run of Leftoff Team invites against a local `netlify dev` (offline, unlinked).
// Every "machine" has its own empty HOME and npm cache and its own git clone. The CLI comes from
// `npm pack` of the team-invites branch and is run with `npm exec`, like `npx leftoff-ai`.
// Secrets (keys, invite codes, recovery codes) are redacted from everything this prints.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Usage (see docs/team-invites/E2E.md):
//   LEFTOFF_E2E_SERVER=<clone running netlify dev> LEFTOFF_E2E_SECRETS=<env file> node scripts/e2e-team-invites.mjs
const SERVER = process.env.LEFTOFF_E2E_SERVER || process.cwd()
const BASE = process.env.LEFTOFF_E2E_BASE || 'http://localhost:8888'
const env0 = Object.fromEntries(fs.readFileSync(process.env.LEFTOFF_E2E_SECRETS || path.join(SERVER, '.e2e-secrets.env'), 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-e2e-'))
const secrets = new Set([env0.LEFTOFF_LICENSE_SECRET, env0.STRIPE_WEBHOOK_SECRET])
const results = []
let failed = 0

function redact(text) {
  let out = String(text)
  for (const s of secrets) if (s && s.length > 8) out = out.split(s).join('[redacted]')
  return out
    .replace(/lo1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}/g, (m) => `lo1.${m.split('.')[1]}.[secret]`)
    .replace(/[A-Z2-7]{4}(?:-[A-Z2-7]{4}){12,}/g, '[recovery code]')
    .replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g, '[license key]')
}

function step(name, ok, detail = '') {
  results.push({ name, ok })
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n${detail.split('\n').map((l) => `      ${l}`).join('\n')}` : ''}`)
}

function machine(name) {
  const home = path.join(RUN, `${name}-home`)
  fs.mkdirSync(home, { recursive: true })
  return { name, home, repo: path.join(RUN, `${name}-repo`) }
}

const TGZ = (() => {
  const out = execFileSync('npm', ['pack', '--silent', '--pack-destination', RUN], { cwd: SERVER, encoding: 'utf8' }).trim().split('\n').pop()
  return path.join(RUN, out)
})()

function cli(m, args, { retryRate = true } = {}) {
  const env = {
    PATH: process.env.PATH,
    HOME: m.home,
    npm_config_cache: path.join(m.home, '.npm'),
    npm_config_update_notifier: 'false',
    LEFTOFF_SYNC_URL: `${BASE}/api/sync`,
    NO_COLOR: '1',
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const r = spawnSync('npm', ['exec', '--yes', `--package=${TGZ}`, '--', 'leftoff-ai', ...args], { cwd: m.repo, env, encoding: 'utf8', timeout: 180000 })
    const res = { status: r.status, stdout: r.stdout || '', stderr: (r.stderr || '').split('\n').filter((l) => !/^npm (warn|notice)/i.test(l)).join('\n') }
    if (retryRate && /Too many team requests/.test(res.stderr)) {
      console.log(`      (rate limit hit on "${args.slice(0, 2).join(' ')}" - the server's 10 team requests/min/IP; waiting 61s as the message says)`)
      execFileSync('sleep', ['61'])
      continue
    }
    return res
  }
  throw new Error('rate limited three times')
}

function show(res) {
  return redact(`$ exit ${res.status}\n${res.stdout.trim()}${res.stderr.trim() ? `\n[stderr] ${res.stderr.trim()}` : ''}`)
}

function git(cwd, args, home) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, HOME: home || RUN, GIT_AUTHOR_NAME: 'Leftoff E2E', GIT_AUTHOR_EMAIL: 'e2e@example.test', GIT_COMMITTER_NAME: 'Leftoff E2E', GIT_COMMITTER_EMAIL: 'e2e@example.test' } })
}

async function webhook(event) {
  const body = JSON.stringify(event)
  const t = Math.floor(Date.now() / 1000)
  const sig = createHmac('sha256', env0.STRIPE_WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')
  const res = await fetch(`${BASE}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}`, 'content-type': 'application/json' }, body })
  return { status: res.status, body: await res.json() }
}

function blobFiles() {
  const dir = path.join(SERVER, '.netlify')
  const out = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!/functions-(serve|internal)|edge-functions|plugins/.test(f)) walk(f) } else out.push(f) } }
  walk(dir)
  return out.filter((f) => /blobs/.test(f))
}

function read(file) { return fs.readFileSync(file, 'utf8') }

async function main() {
  console.log(`Run dir: ${RUN}\nCLI package: ${path.basename(TGZ)} (npm pack of branch team-invites)\nServer: netlify dev --offline at ${BASE}, unlinked, local Blobs, Stripe never called\n`)
  const admin = machine('admin')
  const fresh = machine('fresh')
  const third = machine('third')
  const remote = path.join(RUN, 'project.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])

  // 1. Admin creates the team. A Stripe-format checkout.session.completed, signed with a throwaway local webhook secret.
  const sessionId = `cs_test_e2eteam${Date.now()}`
  const created = await webhook({
    id: `evt_test_${Date.now()}`, type: 'checkout.session.completed', livemode: true,
    data: { object: { id: sessionId, object: 'checkout.session', mode: 'subscription', customer: 'cus_test_e2e', subscription: 'sub_test_e2e', created: Math.floor(Date.now() / 1000), metadata: { kind: 'team', seats: '3', interval: 'month' }, customer_details: { email: 'admin@example.test' } } },
  })
  step('team is created by the signed checkout webhook (3 seats)', created.status === 200 && created.body.created === true, redact(JSON.stringify(created.body)))
  const keyRes = await (await fetch(`${BASE}/api/team?op=key&session_id=${sessionId}`)).json()
  secrets.add(keyRes.key)
  step('the /team/welcome key endpoint returns the admin key', keyRes.status === 'ready' && Boolean(keyRes.key))

  // 2. Admin machine: project repo, init, login, a note, push to the shared git remote.
  fs.mkdirSync(admin.repo)
  git(admin.repo, ['init', '-q', '-b', 'main'])
  fs.writeFileSync(path.join(admin.repo, 'README.md'), '# E2E sample project\n')
  let r = cli(admin, ['init'])
  step('admin: leftoff init', r.status === 0)
  r = cli(admin, ['login', keyRes.key])
  step('admin: login with the team admin key', r.status === 0, show(r))
  fs.writeFileSync(path.join(admin.repo, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Admin note: ship invites\n')
  r = cli(admin, ['sync', 'push'])
  step('admin: sync push', r.status === 0 && /pushed NEXT.md/.test(r.stdout), show(r))
  git(admin.repo, ['add', '-A'])
  git(admin.repo, ['commit', '-q', '-m', 'project with leftoff'])
  git(admin.repo, ['remote', 'add', 'origin', remote])
  git(admin.repo, ['push', '-q', 'origin', 'main'])
  // A newer note that only exists in sync, not in git, so the joiner has to get it from the server.
  fs.writeFileSync(path.join(admin.repo, '.handoff', 'SESSIONS.md'), '# Sessions\n\n- Synced-only note from the admin, not in git\n')
  r = cli(admin, ['sync', 'push'])
  step('admin: sync push a note that is not committed to git', r.status === 0 && /pushed SESSIONS.md/.test(r.stdout), show(r))
  const tracked = git(admin.repo, ['ls-files', '.handoff/state']).trim()
  step('no secrets are committed (.handoff/state is not in git)', tracked === '', tracked)

  // 3. Invite.
  r = cli(admin, ['team', 'invite', '--email', 'member@example.test'])
  const code = /team join (lo1\.\S+)/.exec(r.stdout)?.[1]
  if (code) secrets.add(code.split('.')[2])
  step('admin: team invite --email member@example.test', r.status === 0 && Boolean(code), show(r))

  // 4. Fresh machine joins with one command.
  git(RUN, ['clone', '-q', remote, fresh.repo], fresh.home)
  const clean = !fs.existsSync(path.join(fresh.repo, '.handoff', 'state')) && fs.readdirSync(fresh.home).length === 0
  step('fresh machine: empty HOME, empty npm cache, fresh clone with no .handoff/state', clean, `HOME=${fresh.home}\nfiles in HOME: ${fs.readdirSync(fresh.home).length}`)
  r = cli(fresh, ['team', 'join', code, '--email', 'member@example.test'])
  const joinedNote = fs.existsSync(path.join(fresh.repo, '.handoff', 'SESSIONS.md')) && /Synced-only note from the admin/.test(read(path.join(fresh.repo, '.handoff', 'SESSIONS.md')))
  step('fresh machine: one command joins and syncs immediately (no recovery code)', r.status === 0 && /Joined team/.test(r.stdout) && /pulled SESSIONS.md/.test(r.stdout) && joinedNote, show(r))

  // 5. Both sides sync a note.
  fs.writeFileSync(path.join(fresh.repo, '.handoff', 'DECISIONS.md'), '# Decisions\n\n- Member decision: invites are single use\n')
  r = cli(fresh, ['sync', 'push'])
  step('member: sync push', r.status === 0 && /pushed DECISIONS.md/.test(r.stdout), show(r))
  r = cli(admin, ['sync', 'pull'])
  step('admin: sync pull gets the member note', r.status === 0 && /Member decision/.test(read(path.join(admin.repo, '.handoff', 'DECISIONS.md'))), show(r))
  fs.writeFileSync(path.join(admin.repo, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Admin note 2: reply to member\n')
  r = cli(admin, ['sync', 'push'])
  r = cli(fresh, ['sync', 'pull'])
  step('member: sync pull gets the admin reply', r.status === 0 && /Admin note 2/.test(read(path.join(fresh.repo, '.handoff', 'NEXT.md'))), show(r))

  r = cli(admin, ['team', 'members'])
  step('admin: team members lists both', r.status === 0 && /2 of 3 seats in use/.test(r.stdout) && /member\s+member@example\.test/.test(r.stdout), show(r))
  r = cli(fresh, ['doctor'])
  step('member: doctor reports team membership', /Team member \(member\)/.test(r.stdout), show({ ...r, stdout: r.stdout.split('\n').filter((l) => /[Tt]eam|license|sync/.test(l)).join('\n') }))

  // 6. Used invite.
  git(RUN, ['clone', '-q', remote, third.repo], third.home)
  r = cli(third, ['team', 'join', code, '--email', 'member@example.test'])
  step('a used invite is rejected', r.status === 1 && /already used\. Each invite works once/.test(r.stderr), show(r))

  // 7. Expired invite (1h invite whose expiry is moved into the past in the local Blobs files).
  r = cli(admin, ['team', 'invite', '--expires', '1h'])
  const lateCode = /team join (lo1\.\S+)/.exec(r.stdout)?.[1]
  if (lateCode) secrets.add(lateCode.split('.')[2])
  const lateId = lateCode.split('.')[1]
  const blob = blobFiles().find((f) => f.includes(lateId) && !f.includes('used'))
  let edited = false
  if (blob) {
    const record = JSON.parse(read(blob))
    record.expiresAt = new Date(Date.now() - 60_000).toISOString()
    fs.writeFileSync(blob, JSON.stringify(record))
    const teamBlob = blobFiles().find((f) => f.endsWith(`/team/${record.teamId}`))
    const teamRecord = JSON.parse(read(teamBlob))
    for (const item of teamRecord.invites) if (item.id === lateId) item.expiresAt = record.expiresAt
    fs.writeFileSync(teamBlob, JSON.stringify(teamRecord))
    edited = true
  }
  r = cli(third, ['team', 'join', lateCode])
  step('an expired invite is rejected', edited && r.status === 1 && /This invite has expired/.test(r.stderr), show(r) + `\n(blob file edited: ${blob ? path.relative(SERVER, blob).replace(lateId, '<id>') : 'not found'})`)

  // 8. Revoked invite.
  r = cli(admin, ['team', 'invite'])
  const revCode = /team join (lo1\.\S+)/.exec(r.stdout)?.[1]
  if (!revCode) throw new Error(`invite failed: ${show(r)}`)
  if (revCode) secrets.add(revCode.split('.')[2])
  r = cli(admin, ['team', 'revoke', revCode.split('.')[1]])
  const rr = cli(third, ['team', 'join', revCode])
  step('a revoked invite is rejected', r.status === 0 && rr.status === 1 && /revoked this invite/.test(rr.stderr), show(r) + '\n' + show(rr))

  // 9. Seat limit follows the Stripe quantity (customer.subscription.updated to 2 seats).
  const upd = await webhook({ id: `evt_test_upd${Date.now()}`, type: 'customer.subscription.updated', livemode: true, data: { object: { id: 'sub_test_e2e', status: 'active', items: { data: [{ quantity: 2 }] } } } })
  r = cli(admin, ['team', 'invite'])
  step('out of seats after Stripe lowers the quantity to 2', upd.body.seats === 2 && r.status === 1 && /All 2 seats are taken/.test(r.stderr), show(r))

  // Back to 3 seats, and a third teammate joins, to show a rotated key reaches remaining members.
  const up = await webhook({ id: `evt_test_up${Date.now()}`, type: 'customer.subscription.updated', livemode: true, data: { object: { id: 'sub_test_e2e', status: 'active', items: { data: [{ quantity: 3 }] } } } })
  r = cli(admin, ['team', 'invite'])
  const thirdCode = /team join (lo1\.\S+)/.exec(r.stdout)?.[1]
  if (!thirdCode) throw new Error(`invite failed: ${show(r)}`)
  secrets.add(thirdCode.split('.')[2])
  r = cli(third, ['team', 'join', thirdCode])
  step('Stripe quantity back to 3: a third teammate joins with one command', up.body.seats === 3 && r.status === 0 && /Joined team/.test(r.stdout), show(r))

  // 10. Not an admin.
  r = cli(fresh, ['team', 'remove', 'admin@example.test'])
  step('a member cannot remove people', r.status === 1 && /Only the team admin can do that/.test(r.stderr), show(r))

  // 11. Remove the member, with key rotation.
  // remove is not repeatable (a retry would find no member), so start it with a fresh rate-limit window.
  console.log('      (waiting 61s so remove + rotate start in a fresh rate-limit window)')
  execFileSync('sleep', ['61'])
  r = cli(admin, ['team', 'remove', 'member@example.test', '--rotate'], { retryRate: false })
  step('admin: team remove member@example.test --rotate', r.status === 0 && /They keep the notes/.test(r.stdout) && /Rotated the team key/.test(r.stdout), show(r))
  r = cli(fresh, ['sync', 'pull'])
  step('the removed member\'s sync is refused', r.status === 1 && /You were removed from this team/.test(r.stderr), show(r))
  r = cli(fresh, ['sync', 'push'])
  step('the removed member cannot push either', r.status === 1 && /You were removed from this team/.test(r.stderr), show(r))
  step('the removed member keeps local notes (documented)', /Admin note 2/.test(read(path.join(fresh.repo, '.handoff', 'NEXT.md'))))
  r = cli(fresh, ['doctor'])
  step('removed member: doctor says so', /You were removed from this team/.test(r.stdout), show({ ...r, stdout: r.stdout.split('\n').filter((l) => /[Tt]eam|removed/.test(l)).join('\n') }))
  const keyOf = (m) => JSON.parse(read(path.join(m.repo, '.handoff/state/sync-key.json'))).secret
  step('the admin now holds a new key the removed member does not have', keyOf(admin) !== keyOf(fresh))
  fs.writeFileSync(path.join(admin.repo, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- After removal: new key\n')
  r = cli(admin, ['sync'])
  step('admin keeps syncing under the new key', r.status === 0 && /pushed NEXT.md/.test(r.stdout), show(r))
  r = cli(third, ['sync', 'pull'])
  step('the remaining teammate picks up the rotated key automatically on its next sync', r.status === 0 && /got the rotated team key/.test(r.stdout) && /After removal: new key/.test(read(path.join(third.repo, '.handoff', 'NEXT.md'))) && keyOf(third) === keyOf(admin), show(r))

  // 12. Offline.
  const offline = spawnSync('npm', ['exec', '--yes', `--package=${TGZ}`, '--', 'leftoff-ai', 'team', 'members'], { cwd: admin.repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: admin.home, npm_config_cache: path.join(admin.home, '.npm'), LEFTOFF_SYNC_URL: 'http://127.0.0.1:9/api/sync', NO_COLOR: '1' } })
  step('offline gives a plain message', offline.status === 1 && /Could not reach 127\.0\.0\.1:9\. Check your connection/.test(offline.stderr), redact(offline.stderr.split('\n').filter((l) => !/^npm/.test(l)).join('\n')))

  // 13. Server storage never holds a sync key, invite secret or private key.
  const stored = blobFiles().map((f) => read(f)).join('\n')
  const localSecrets = []
  for (const m of [admin, fresh, third]) {
    localSecrets.push(JSON.parse(read(path.join(m.repo, '.handoff/state/sync-key.json'))).secret)
    localSecrets.push(JSON.parse(read(path.join(m.repo, '.handoff/state/member-key.json'))).privateKey)
  }
  const inviteSecrets = [code, lateCode, revCode, thirdCode].map((c) => c.split('.')[2])
  const leaked = [...localSecrets, ...inviteSecrets].filter((s) => stored.includes(s))
  step(`server Blobs (${blobFiles().length} files) hold no sync key, private key or invite secret`, blobFiles().length > 0 && leaked.length === 0)

  console.log(`\n${results.length - failed} of ${results.length} steps passed.`)
  process.exit(failed ? 1 : 0)
}

main().catch((error) => {
  console.log(`FAIL  crashed: ${redact(error.stack || error.message)}`)
  process.exit(1)
})
