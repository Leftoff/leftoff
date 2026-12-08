import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { handleTeamHttp } from '../src/lib/team-http.js'
import { provisionTeamCheckout } from '../src/lib/team-core.js'
import { remove, tempDir } from '../test-support/helpers.js'

// Two real CLI processes, the real sync and team handlers, a local in-memory Blobs store, test-only secrets.
const SECRET = 'team-e2e-test-secret-not-a-real-one'
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const cli = path.join(root, 'bin/leftoff.js')

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function listen(syncStore, licenseStore) {
  const env = { TEAM_ENABLED: '1', TEAM_LIVE: '0', STRIPE_SECRET_KEY: ['sk', 'test', 'unused'].join('_') }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = new Request(`http://127.0.0.1${url.pathname}${url.search}`, {
      method: req.method,
      headers: { authorization: req.headers.authorization || '', 'content-type': req.headers['content-type'] || 'application/json' },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
      duplex: 'half',
    })
    try {
      const response = url.pathname === '/api/team'
        ? await handleTeamHttp(request, { store: licenseStore, secret: SECRET, env, rate: { limit: 1000 }, ip: '127.0.0.1' })
        : await handleSync(request, { store: syncStore, licenseStore, secret: SECRET })
      res.writeHead(response.status, { 'content-type': 'application/json' })
      res.end(await response.text())
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error.message }))
    }
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/api/sync` })))
}

function runCli(dir, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env: { ...process.env, ...env, NO_COLOR: '1' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.stderr.on('data', (c) => { stderr += c })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('team: admin pushes with the CLI, an invited member pulls and reads the same notes', async () => {
  const dirA = tempDir()
  const dirB = tempDir()
  const syncStore = memoryStore()
  const licenseStore = memoryStore()
  const { server, url } = await listen(syncStore, licenseStore)
  const env = { LEFTOFF_SYNC_URL: url }
  try {
    // Member A: buys a 3-seat Team (what the signed Stripe webhook does), then logs in with the admin key from the welcome page.
    const created = await provisionTeamCheckout(licenseStore, {
      id: 'cs_test_teame2e0000000001', mode: 'subscription', customer: 'cus_test1', subscription: 'sub_test1',
      metadata: { kind: 'team', seats: '3', interval: 'month' }, customer_details: { email: 'delivered@resend.dev' },
    }, { secret: SECRET })
    assert.equal((await runCli(dirA, ['init'], env)).status, 0)
    const loginA = await runCli(dirA, ['login', created.key], env)
    assert.equal(loginA.status, 0, loginA.stderr)
    const invite = await runCli(dirA, ['team', 'invite'], env)
    assert.equal(invite.status, 0, invite.stderr)
    const code = /team join (lo1\.\S+)/.exec(invite.stdout)[1]

    // B joins with one command and no recovery code. The project id comes with the invite.
    assert.equal((await runCli(dirB, ['init'], env)).status, 0)
    fs.rmSync(path.join(dirB, '.handoff', 'project.json'), { force: true })
    const join = await runCli(dirB, ['team', 'join', code], env)
    assert.equal(join.status, 0, join.stderr)
    assert.match(join.stdout, /Joined team/)
    const keyA = JSON.parse(fs.readFileSync(path.join(dirA, '.handoff/state/license.json'), 'utf8')).key
    const keyB = JSON.parse(fs.readFileSync(path.join(dirB, '.handoff/state/license.json'), 'utf8')).key
    assert.notEqual(keyA, keyB)
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dirB, '.handoff/project.json'), 'utf8')).id,
      JSON.parse(fs.readFileSync(path.join(dirA, '.handoff/project.json'), 'utf8')).id,
    )

    // A pushes memory, B pulls it.
    fs.writeFileSync(path.join(dirA, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Team note from member A\n')
    const pushed = await runCli(dirA, ['sync', 'push'], env)
    assert.equal(pushed.status, 0, pushed.stderr)
    assert.match(pushed.stdout, /pushed NEXT.md/)
    const pulled = await runCli(dirB, ['sync', 'pull'], env)
    assert.equal(pulled.status, 0, `B pull failed: ${pulled.stderr || pulled.stdout}`)
    assert.match(fs.readFileSync(path.join(dirB, '.handoff', 'NEXT.md'), 'utf8'), /Team note from member A/)

    // And B can write back for A.
    fs.writeFileSync(path.join(dirB, '.handoff', 'DECISIONS.md'), '# Decisions\n\n- Reply from member B\n')
    const pushedB = await runCli(dirB, ['sync', 'push'], env)
    assert.equal(pushedB.status, 0, pushedB.stderr)
    const pulledA = await runCli(dirA, ['sync', 'pull'], env)
    assert.equal(pulledA.status, 0, `A pull failed: ${pulledA.stderr || pulledA.stdout}`)
    assert.match(fs.readFileSync(path.join(dirA, '.handoff', 'DECISIONS.md'), 'utf8'), /Reply from member B/)

    // The server only ever held ciphertext and wrapped blobs, never the sync key.
    const secretA = JSON.parse(fs.readFileSync(path.join(dirA, '.handoff/state/sync-key.json'), 'utf8')).secret
    const everything = JSON.stringify([...syncStore.dump().values(), ...licenseStore.dump().values()])
    assert.ok(!everything.includes(secretA))
    assert.ok(!everything.includes(code.split('.')[2]))
  } finally {
    await new Promise((resolve) => server.close(resolve))
    remove(dirA)
    remove(dirB)
  }
})
