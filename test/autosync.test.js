import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { autoSyncEnabled, maybeAutoSync, runProCommand, setAutoSync } from '../src/hook/pro.js'
import { planSync } from '../src/lib/pro-core.js'
import { issueDevLicense } from '../src/lib/pro-core.js'
import { FREE_TIP_TEXT, takeFreeTip } from '../src/hook/tips.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const SECRET = 'autosync-secret'

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async list({ prefix }) {
      return { blobs: [...map.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }
    },
  }
}

function clientFetch(store) {
  return async (url, options) => handleSync(new Request(url, options), { store, secret: SECRET })
}

function localFile(name, content, updatedAt, untouched = false) {
  return { name, content, updatedAt, untouched }
}

function session(stamp, title, did) {
  return `## ${stamp} — ${title}\n\n- Did: ${did}\n`
}

test('different session entries combine, and the same entry keeps a backup', () => {
  const home = `# Sessions\n\n${session('2026-01-01 00:00', 'Home', 'home work')}`
  const away = `# Sessions\n\n${session('2026-02-01 00:00', 'Away', 'away work')}`
  const merged = planSync({
    localFiles: [localFile('SESSIONS.md', home, '2026-03-01T00:00:00.000Z')],
    remoteFiles: [localFile('SESSIONS.md', away, '2026-03-02T00:00:00.000Z')],
    synced: { files: { 'SESSIONS.md': { hash: 'old', updatedAt: '2025-01-01T00:00:00.000Z' } } },
  })
  assert.equal(merged.merges.length, 1)
  assert.match(merged.merges[0].content, /home work/)
  assert.match(merged.merges[0].content, /away work/)
  assert.equal(merged.conflicts.length, 0)

  const clash = planSync({
    localFiles: [localFile('SESSIONS.md', `# Sessions\n\n${session('2026-04-01 00:00', 'Same', 'home')}`, '2026-04-02T00:00:00.000Z')],
    remoteFiles: [localFile('SESSIONS.md', `# Sessions\n\n${session('2026-04-01 00:00', 'Same', 'away')}`, '2026-04-03T00:00:00.000Z')],
    synced: { files: { 'SESSIONS.md': { hash: 'old', updatedAt: '2025-01-01T00:00:00.000Z' } } },
  })
  assert.equal(clash.merges.length, 0)
  assert.equal(clash.conflicts.length, 1)
  assert.match(clash.conflicts[0].content, /home/)
  assert.equal(clash.pull[0].content.includes('away'), true)
})

test('a logged-in session pulls before the notes are used, and a clean stop does not call the network', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn() {} }
  try {
    await run(home, ['init'])
    const key = issueDevLicense(SECRET)
    assert.equal(await runProCommand(home, 'login', { _: ['login', key] }, io), 0)
    const project = JSON.parse(fs.readFileSync(path.join(home, '.handoff', 'project.json'), 'utf8'))
    const next = path.join(home, '.handoff', 'NEXT.md')
    fs.writeFileSync(next, '# Next\n\n## Now\n\n- From the office\n')
    fs.utimesSync(next, new Date('2026-04-01T00:00:00Z'), new Date('2026-04-01T00:00:00Z'))
    assert.equal(await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io), 0)

    await run(away, ['init'])
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    fs.cpSync(path.join(home, '.handoff', 'state', 'license.json'), path.join(away, '.handoff', 'state', 'license.json'))
    fs.cpSync(path.join(home, '.handoff', 'state', 'sync-key.json'), path.join(away, '.handoff', 'state', 'sync-key.json'))
    assert.equal(autoSyncEnabled(away), true)
    let calls = 0
    const counting = async (url, options) => {
      calls += 1
      return fetchImpl(url, options)
    }
    await maybeAutoSync(away, 'session-start', { session_id: 'away-1' }, { fetchImpl: counting, endpoint: io.endpoint, now: 1_000 })
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /From the office/)
    const before = calls
    await maybeAutoSync(away, 'session-start', { session_id: 'away-1' }, { fetchImpl: counting, endpoint: io.endpoint, now: 2_000 })
    assert.equal(calls, before)
    await maybeAutoSync(away, 'stop', { session_id: 'away-1' }, { fetchImpl: counting, endpoint: io.endpoint, now: 3_000 })
    assert.equal(calls, before)

    fs.writeFileSync(path.join(away, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- From home\n')
    await maybeAutoSync(away, 'stop', { session_id: 'away-1' }, { fetchImpl: counting, endpoint: io.endpoint, now: 9_000 })
    assert.ok(calls > before)
    assert.equal(project.id.length > 0, true)
  } finally {
    remove(home)
    remove(away)
  }
})

test('login on a second machine restores the notes, and auto off stays local', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const homeLogs = []
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log: (message) => homeLogs.push(message), warn() {} }
  try {
    await run(home, ['init'])
    const key = issueDevLicense(SECRET)
    await runProCommand(home, 'login', { _: ['login', key] }, io)
    const recovery = homeLogs.find((message) => /^[A-Z2-7]{4}(?:-[A-Z2-7]{4})+$/.test(message))
    fs.writeFileSync(path.join(home, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Shared plan\n')
    await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io)

    await run(away, ['init'])
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    const logs = []
    assert.equal(await runProCommand(away, 'login', { _: ['login', key], recovery }, { ...io, log: (message) => logs.push(message) }), 0)
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /Shared plan/)
    assert.match(logs.join('\n'), /pulled NEXT.md/)

    let calls = 0
    const counting = async () => {
      calls += 1
      throw new Error('should not sync')
    }
    assert.equal(await runProCommand(away, 'sync', { _: ['sync', 'auto', 'off'] }, io), 0)
    assert.equal(autoSyncEnabled(away), false)
    await maybeAutoSync(away, 'session-start', { session_id: 'off' }, { fetchImpl: counting, endpoint: io.endpoint })
    assert.equal(calls, 0)
    fs.writeFileSync(path.join(away, '.handoff', 'config.json'), `${JSON.stringify({ autoSync: false })}\n`)
    assert.equal(autoSyncEnabled(away), true)
  } finally {
    remove(home)
    remove(away)
  }
})

test('an offline auto-sync does not throw or print', async () => {
  const dir = tempDir()
  const writes = []
  const original = process.stderr.write
  process.stderr.write = (chunk, ...rest) => {
    writes.push(String(chunk))
    return original.call(process.stderr, chunk, ...rest)
  }
  try {
    await run(dir, ['init'])
    const key = issueDevLicense(SECRET)
    fs.mkdirSync(path.join(dir, '.handoff', 'state'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.handoff', 'state', 'license.json'), `${JSON.stringify({ key })}\n`)
    await maybeAutoSync(dir, 'session-start', { session_id: 'offline' }, {
      fetchImpl: async () => { throw new Error('offline') },
      endpoint: 'https://sync.test/api/sync',
      timeout: 50,
    })
    assert.equal(writes.some((line) => line.includes('offline') || line.includes(key)), false)
  } finally {
    process.stderr.write = original
    remove(dir)
  }
})

test('init downloads notes when this machine is already logged in', async () => {
  const store = memoryStore()
  const fetchImpl = clientFetch(store)
  const home = tempDir()
  const away = tempDir()
  const io = { fetchImpl, endpoint: 'https://sync.test/api/sync', log() {}, warn() {} }
  try {
    await run(home, ['init'])
    const key = issueDevLicense(SECRET)
    await runProCommand(home, 'login', { _: ['login', key] }, io)
    fs.writeFileSync(path.join(home, '.handoff', 'BRIEF.md'), '# Project brief\n\n## What this is\n\nThe billing service.\n')
    await runProCommand(home, 'sync', { _: ['sync', 'push'] }, io)
    fs.mkdirSync(path.join(away, '.handoff', 'state'), { recursive: true })
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    fs.copyFileSync(path.join(home, '.handoff', 'state', 'license.json'), path.join(away, '.handoff', 'state', 'license.json'))
    fs.copyFileSync(path.join(home, '.handoff', 'state', 'sync-key.json'), path.join(away, '.handoff', 'state', 'sync-key.json'))
    const result = await run(away, ['init'], { fetchImpl, endpoint: io.endpoint, isTTY: false, env: {} })
    assert.equal(result.code, 0, result.err)
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'BRIEF.md'), 'utf8'), /billing service/)
    assert.match(result.out, /pulled BRIEF.md/)
  } finally {
    remove(home)
    remove(away)
  }
})

test('the free tip is one line, once, and only while the handoff is empty', async () => {
  const dir = tempDir()
  try {
    assert.equal(FREE_TIP_TEXT.includes('\n'), false)
    assert.match(FREE_TIP_TEXT, /https:\/\/leftoffai\.com\/#pro$/)
    assert.equal(takeFreeTip(dir, { env: {}, isTTY: true, now: Date.UTC(2026, 11, 6) }), FREE_TIP_TEXT)
    assert.equal(takeFreeTip(dir, { env: {}, isTTY: true, now: Date.UTC(2026, 11, 6) }), null)
    const filled = tempDir()
    await run(filled, ['init'], { isTTY: false, env: {} })
    fs.writeFileSync(path.join(filled, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Real work\n')
    assert.equal(takeFreeTip(filled, { env: {}, isTTY: true }), null)
    remove(filled)
  } finally {
    remove(dir)
  }
})

test('sync auto off does not need a license', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const logs = []
    const code = await runProCommand(dir, 'sync', { _: ['sync', 'auto', 'off'] }, { log: (message) => logs.push(message), warn() {} })
    assert.equal(code, 0)
    assert.match(logs.join('\n'), /Auto-sync is off/)
    const config = JSON.parse(fs.readFileSync(path.join(dir, '.handoff', 'config.json'), 'utf8'))
    assert.equal(config.autoSyncOff, true)
    assert.equal(setAutoSync(dir, true), undefined)
    assert.equal(autoSyncEnabled(dir), true)
  } finally {
    remove(dir)
  }
})
