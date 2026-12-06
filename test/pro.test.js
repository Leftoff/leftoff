import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { maybeAutoSync, runProCommand } from '../src/hook/pro.js'
import { handleHook } from '../src/hook/engine.js'
import {
  decryptText,
  deriveKey,
  encryptText,
  issueDevLicense,
  parseClientKey,
  planSync,
  signLicense,
  verifyLicense,
} from '../src/lib/pro-core.js'
import { generateSyncSecret, keyFingerprint, loadSyncKey, secretBase64 } from '../src/lib/sync-key.js'
import issueLicense from '../netlify/functions/issue-license.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const SECRET = 'test-secret'

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async list({ prefix }) {
      return { blobs: [...map.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }
    },
    dump() { return map }
  }
}

function clientFetch(store) {
  return async (url, options) => handleSync(new Request(url, options), { store, secret: SECRET })
}

function localFile(name, content, updatedAt, untouched = false) {
  return { name, content, updatedAt, untouched }
}

test('license signatures reject tampering and encryption stays closed', () => {
  const key = signLicense({ id: '11111111-1111-1111-1111-111111111111', plan: 'pro', iat: 1 }, SECRET)
  const parsed = parseClientKey(key)
  assert.equal(verifyLicense(parsed.credential, SECRET).id, parsed.payload.id)
  assert.equal(verifyLicense(key, SECRET).plan, 'pro')
  assert.equal(verifyLicense(parsed.credential, 'other'), null)
  const [body, sig] = key.split('.')
  assert.equal(key.split('.').length, 2)
  assert.equal(parsed.enc, null)
  assert.equal(verifyLicense(`${body}x.${sig}`, SECRET), null)
  const legacy = signLicense({ id: '11111111-1111-1111-1111-111111111111', plan: 'pro', iat: 1 }, SECRET, { enc: 'b2xkLXNlY3JldC1ub3QtdXNlZA' })
  assert.equal(parseClientKey(legacy).enc, 'b2xkLXNlY3JldC1ub3QtdXNlZA')
  assert.equal(verifyLicense(legacy, SECRET).plan, 'pro')

  const secretKey = deriveKey(secretBase64(generateSyncSecret()))
  const sealed = encryptText('NEXT stays here', secretKey)
  assert.equal(decryptText(sealed, secretKey), 'NEXT stays here')
  assert.notEqual(sealed.ciphertext, Buffer.from('NEXT stays here').toString('base64'))
  assert.throws(() => decryptText(sealed, deriveKey(secretBase64(generateSyncSecret()))))
})

test('when both copies changed, the newer one stays and the other is kept', () => {
  const older = '2026-01-01T00:00:00.000Z'
  const newer = '2026-02-01T00:00:00.000Z'
  const plan = planSync({
    localFiles: [
      localFile('NEXT.md', 'local next', newer),
      localFile('SESSIONS.md', 'local session', older),
      localFile('BRIEF.md', 'local brief', newer),
      localFile('DECISIONS.md', 'local decision', older),
    ],
    remoteFiles: [
      localFile('NEXT.md', 'remote next', older),
      localFile('SESSIONS.md', 'remote session', newer),
      localFile('BRIEF.md', 'remote brief', older),
      localFile('DECISIONS.md', 'remote decision', newer),
    ],
    synced: { files: {} },
  })
  assert.deepEqual(plan.push.map((file) => file.name), ['BRIEF.md', 'NEXT.md'])
  assert.deepEqual(plan.pull.map((file) => file.name), ['DECISIONS.md', 'SESSIONS.md'])
  assert.deepEqual(plan.conflicts.map((file) => file.name), ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md', 'NEXT.md'])
  assert.equal(plan.conflicts.find((file) => file.name === 'NEXT.md').content, 'remote next')
  assert.equal(plan.conflicts.find((file) => file.name === 'SESSIONS.md').content, 'local session')
})

test('a template does not overwrite notes already on the other machine', () => {
  const plan = planSync({
    localFiles: [localFile('NEXT.md', 'template', '2026-03-01T00:00:00.000Z', true)],
    remoteFiles: [localFile('NEXT.md', 'real notes', '2026-01-01T00:00:00.000Z')],
    synced: null,
  })
  assert.deepEqual(plan.pull.map((file) => file.content), ['real notes'])
  assert.equal(plan.push.length, 0)
  assert.equal(plan.conflicts.length, 0)
})

test('logged-out commands do not touch the network', async () => {
  const dir = tempDir()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    throw new Error('network')
  }
  const previous = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    await run(dir, ['init'])
    const status = await run(dir, ['status'])
    assert.equal(status.code, 0)
    await maybeAutoSync(dir, 'session-start')
    fs.writeFileSync(path.join(dir, '.handoff', 'config.json'), `${JSON.stringify({ autoSync: true })}\n`)
    await maybeAutoSync(dir, 'stop')
    const sync = await runProCommand(dir, 'sync', { _: ['sync', 'push'] }, { fetchImpl, log() {}, warn() {} })
    assert.equal(sync, 1)
    assert.equal(calls, 0)
    handleHook('session-start', { hook_event_name: 'SessionStart', session_id: 'free' }, { root: dir })
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = previous
    remove(dir)
  }
})

test('push and pull round-trip ciphertext and keep conflict copies', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const logs = []
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log: (message) => logs.push(message), warn() {} }
  try {
    await run(home, ['init'])
    await run(away, ['init'])
    const key = issueDevLicense(SECRET)
    assert.equal(await runProCommand(home, 'login', { _: ['login', key] }, io), 0)
    const recovery = logs.find((message) => /^[A-Z2-7]{4}(?:-[A-Z2-7]{4})+$/.test(message))
    const project = JSON.parse(fs.readFileSync(path.join(home, '.handoff', 'project.json'), 'utf8'))
    fs.writeFileSync(path.join(away, '.handoff', 'project.json'), `${JSON.stringify(project)}\n`)
    assert.equal(await runProCommand(away, 'login', { _: ['login', key], recovery }, io), 0)

    const next = path.join(home, '.handoff', 'NEXT.md')
    fs.writeFileSync(next, '# Next\n\n## Now\n\n- Ship sync\n')
    fs.utimesSync(next, new Date('2026-04-01T00:00:00Z'), new Date('2026-04-01T00:00:00Z'))
    assert.equal(await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io), 0)
    const stored = [...store.dump().values()].filter((item) => item?.name)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].name, 'NEXT.md')
    assert.equal(Object.hasOwn(stored[0], 'content'), false)
    assert.notEqual(stored[0].ciphertext, Buffer.from(fs.readFileSync(next)).toString('base64'))

    assert.equal(await runProCommand(away, 'sync', { _: ['sync', 'pull'] }, io), 0)
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /Ship sync/)

    fs.writeFileSync(path.join(home, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Home edit\n')
    fs.utimesSync(path.join(home, '.handoff', 'NEXT.md'), new Date('2026-05-01T00:00:00Z'), new Date('2026-05-01T00:00:00Z'))
    fs.writeFileSync(path.join(away, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Away edit\n')
    fs.utimesSync(path.join(away, '.handoff', 'NEXT.md'), new Date('2026-06-01T00:00:00Z'), new Date('2026-06-01T00:00:00Z'))
    assert.equal(await runProCommand(away, 'sync', { _: ['sync', 'push'] }, io), 0)
    assert.equal(await runProCommand(home, 'sync', { _: ['sync', 'pull'] }, io), 0)
    assert.match(fs.readFileSync(path.join(home, '.handoff', 'NEXT.md'), 'utf8'), /Away edit/)
    const conflicts = fs.readdirSync(path.join(home, '.handoff', 'conflicts'))
    assert.equal(conflicts.length, 1)
    assert.match(fs.readFileSync(path.join(home, '.handoff', 'conflicts', conflicts[0]), 'utf8'), /Home edit/)

    const stale = new Request(`https://sync.test/api/sync?project=${project.id}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${parseClientKey(key).credential}` },
      body: JSON.stringify({
        files: [{
          name: 'NEXT.md',
          ciphertext: 'stale',
          iv: 'stale',
          tag: 'stale',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }],
        keyFingerprint: keyFingerprint(loadSyncKey(home).bytes),
      }),
    })
    const rejected = await handleSync(stale, { store, secret: SECRET })
    assert.equal(rejected.status, 200)
    assert.deepEqual((await rejected.json()).kept, ['NEXT.md'])
  } finally {
    remove(home)
    remove(away)
  }
})

test('the dev issuer stays off unless asked', async () => {
  const previousKeys = process.env.LEFTOFF_DEV_KEYS
  const previousSecret = process.env.LEFTOFF_LICENSE_SECRET
  try {
    delete process.env.LEFTOFF_DEV_KEYS
    process.env.LEFTOFF_LICENSE_SECRET = SECRET
    const hidden = await issueLicense()
    assert.equal(hidden.status, 404)
    process.env.LEFTOFF_DEV_KEYS = '1'
    const issued = await issueLicense()
    assert.equal(issued.status, 200)
    const body = await issued.json()
    assert.equal(verifyLicense(body.key, SECRET).plan, 'pro')
    for (const url of ['https://leftoffai.com/api/dev/license', 'https://www.leftoffai.com/api/dev/license', 'https://leftoff-ai.netlify.app/api/dev/license']) {
      const blocked = await issueLicense(new Request(url, { method: 'POST' }))
      assert.equal(blocked.status, 404)
    }
    const local = await issueLicense(new Request('http://127.0.0.1:8888/api/dev/license', { method: 'POST' }))
    assert.equal(local.status, 200)
  } finally {
    if (previousKeys === undefined) delete process.env.LEFTOFF_DEV_KEYS
    else process.env.LEFTOFF_DEV_KEYS = previousKeys
    if (previousSecret === undefined) delete process.env.LEFTOFF_LICENSE_SECRET
    else process.env.LEFTOFF_LICENSE_SECRET = previousSecret
  }
})
