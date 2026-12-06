import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { maybeAutoSync, runProCommand } from '../src/hook/pro.js'
import { readHandoff } from '../src/hook/mcp.js'
import { deriveKey, decryptText, issueDevLicense, signLicense } from '../src/lib/pro-core.js'
import {
  KEY_MISMATCH_MESSAGE,
  formatRecoveryCode,
  generateSyncSecret,
  loadSyncKey,
  parseRecoveryCode,
  syncKeyPath,
} from '../src/lib/sync-key.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const SECRET = 'sync-key-test-secret'
const CODE_RE = /^[A-Z2-7]{4}(?:-[A-Z2-7]{4})+$/

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

function clientFetch(store, seen) {
  return async (url, options) => {
    if (seen) seen.push({ url, headers: options.headers, body: options.body || '' })
    return handleSync(new Request(url, options), { store, secret: SECRET })
  }
}

function recoveryFrom(logs) {
  const code = logs.find((message) => CODE_RE.test(message))
  assert.ok(code, 'login should print a recovery code')
  return code
}

test('a sync key is 32 random bytes and the recovery code round-trips', () => {
  const first = generateSyncSecret()
  const second = generateSyncSecret()
  assert.equal(first.length, 32)
  assert.equal(second.length, 32)
  assert.notEqual(first.toString('hex'), second.toString('hex'))
  const code = formatRecoveryCode(first)
  assert.match(code, CODE_RE)
  assert.equal(parseRecoveryCode(code).toString('hex'), first.toString('hex'))
  assert.equal(parseRecoveryCode(code.toLowerCase().replace(/-/g, ' ')).toString('hex'), first.toString('hex'))
  const chars = code.replace(/-/g, '').split('')
  chars[3] = chars[3] === 'A' ? 'B' : 'A'
  assert.equal(parseRecoveryCode(chars.join('').match(/.{1,4}/g).join('-')), null)
  assert.equal(parseRecoveryCode('AAAA-AAAA'), null)
})

test('the sync key is stored locally and never leaves the machine', async () => {
  const store = memoryStore()
  const seen = []
  const dir = tempDir()
  const logs = []
  const io = { fetchImpl: clientFetch(store, seen), endpoint: 'https://sync.test/api/sync', log: (message) => logs.push(message), warn() {} }
  try {
    await run(dir, ['init'])
    const key = issueDevLicense(SECRET)
    assert.equal(key.split('.').length, 2)
    assert.equal(await runProCommand(dir, 'login', { _: ['login', key] }, io), 0)
    const code = recoveryFrom(logs)
    const file = syncKeyPath(dir)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    const stored = loadSyncKey(dir)
    assert.equal(stored.bytes.length, 32)
    const next = path.join(dir, '.handoff', 'NEXT.md')
    fs.writeFileSync(next, '# Next\n\n## Now\n\n- Private note\n')
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'push'] }, io), 0)
    const dumped = JSON.stringify([...store.dump().entries()])
    const traffic = JSON.stringify(seen)
    assert.equal(traffic.includes(stored.secret), false)
    assert.equal(traffic.includes(code.replace(/-/g, '')), false)
    assert.equal(dumped.includes(stored.secret), false)
    assert.equal(dumped.includes('Private note'), false)
    for (const call of seen) {
      assert.equal(JSON.stringify(call.headers).includes(stored.secret), false)
      assert.equal(String(call.body).includes(stored.secret), false)
    }
    const shown = []
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'key', 'show'] }, { ...io, log: (message) => shown.push(message) }), 0)
    assert.equal(shown.includes(code), true)
  } finally {
    remove(dir)
  }
})

test('a machine without the recovery code does not overwrite synced notes', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const logs = []
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log: (message) => logs.push(message), warn() {} }
  try {
    await run(home, ['init'])
    const key = issueDevLicense(SECRET)
    assert.equal(await runProCommand(home, 'login', { _: ['login', key] }, io), 0)
    fs.writeFileSync(path.join(home, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Keep this\n')
    assert.equal(await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io), 0)
    const before = JSON.stringify([...store.dump().entries()])
    await run(away, ['init'])
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    fs.writeFileSync(path.join(away, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Do not upload\n')
    const warnings = []
    const status = await runProCommand(away, 'login', { _: ['login', key] }, {
      ...io,
      log() {},
      warn: (message) => warnings.push(message),
    })
    assert.equal(status, 1)
    assert.equal(warnings.includes(KEY_MISMATCH_MESSAGE), true)
    assert.equal(loadSyncKey(away), null)
    assert.equal(JSON.stringify([...store.dump().entries()]), before)
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /Do not upload/)
  } finally {
    remove(home)
    remove(away)
  }
})

test('sync key reset replaces the remote copy only after confirmation', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const dir = tempDir()
  const logs = []
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log: (message) => logs.push(message), warn() {} }
  try {
    await run(dir, ['init'])
    const key = issueDevLicense(SECRET)
    assert.equal(await runProCommand(dir, 'login', { _: ['login', key] }, io), 0)
    const old = loadSyncKey(dir)
    fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Still here\n')
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'push'] }, io), 0)
    const refused = await runProCommand(dir, 'sync', { _: ['sync', 'key', 'reset'] }, { ...io, log() {}, warn() {} })
    assert.equal(refused, 1)
    assert.equal(loadSyncKey(dir).secret, old.secret)
    const resetLogs = []
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'key', 'reset'], yes: true }, { ...io, log: (message) => resetLogs.push(message) }), 0)
    const fresh = loadSyncKey(dir)
    assert.notEqual(fresh.secret, old.secret)
    assert.equal(resetLogs.includes(formatRecoveryCode(fresh.bytes)), true)
    const blob = [...store.dump().values()].find((item) => item?.name === 'NEXT.md')
    assert.equal(decryptText(blob, deriveKey(fresh.secret)), fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8'))
    assert.throws(() => decryptText(blob, deriveKey(old.secret)))
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8'), /Still here/)
  } finally {
    remove(dir)
  }
})

test('an old license encryption secret keeps working until reset', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const dir = tempDir()
  const logs = []
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log: (message) => logs.push(message), warn() {} }
  const enc = generateSyncSecret().toString('base64url')
  const key = signLicense({ id: '44444444-4444-4444-8444-444444444444', plan: 'pro', iat: 1 }, SECRET, { enc })
  try {
    await run(dir, ['init'])
    assert.equal(await runProCommand(dir, 'login', { _: ['login', key] }, io), 0)
    assert.match(logs.join('\n'), /old encryption secret/)
    assert.equal(loadSyncKey(dir).source, 'legacy')
    assert.equal(loadSyncKey(dir).secret, enc)
    fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), '# Project brief\n\n## What this is\n\nLegacy notes.\n')
    assert.equal(await runProCommand(dir, 'sync', { _: ['sync', 'push'] }, io), 0)
    const blob = [...store.dump().values()].find((item) => item?.name === 'BRIEF.md')
    assert.equal(decryptText(blob, deriveKey(enc)).includes('Legacy notes'), true)
  } finally {
    remove(dir)
  }
})

test('a key mismatch in a hook warns once and skips', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn() {} }
  try {
    await run(home, ['init'])
    const key = issueDevLicense(SECRET)
    await runProCommand(home, 'login', { _: ['login', key] }, io)
    fs.writeFileSync(path.join(home, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- From home\n')
    await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io)
    const before = JSON.stringify([...store.dump().entries()])
    await run(away, ['init'])
    fs.mkdirSync(path.join(away, '.handoff', 'state'), { recursive: true })
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    fs.copyFileSync(path.join(home, '.handoff', 'state', 'license.json'), path.join(away, '.handoff', 'state', 'license.json'))
    fs.writeFileSync(path.join(away, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Local stays\n')
    const warnings = []
    const warn = (message) => warnings.push(message)
    await maybeAutoSync(away, 'session-start', { session_id: 's1' }, { fetchImpl, endpoint: io.endpoint, now: 1_000, warn })
    await maybeAutoSync(away, 'session-start', { session_id: 's1' }, { fetchImpl, endpoint: io.endpoint, now: 10_000, warn })
    assert.deepEqual(warnings, [KEY_MISMATCH_MESSAGE])
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /Local stays/)
    assert.equal(JSON.stringify([...store.dump().entries()]), before)
    const text = await readHandoff(away, { fetchImpl, endpoint: io.endpoint })
    assert.match(text, /Your synced notes are encrypted/)
    assert.match(text, /Local stays/)
    const again = await readHandoff(away, { fetchImpl, endpoint: io.endpoint })
    assert.equal(again.includes(KEY_MISMATCH_MESSAGE), false)
    assert.match(again, /Local stays/)
  } finally {
    remove(home)
    remove(away)
  }
})

test('server license paths do not derive an encryption key', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
  for (const file of [
    'src/lib/stripe-license.js',
    'src/lib/team-core.js',
    'netlify/functions/issue-license.js',
    'netlify/functions/pro-key.js',
  ]) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    assert.equal(text.includes('deriveEnc'), false, file)
    assert.equal(text.includes('teamEncSeed'), false, file)
  }
  assert.equal(issueDevLicense(SECRET).split('.').length, 2)
})
