import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { maybeAutoSync, runProCommand } from '../src/hook/pro.js'
import { issueDevLicense } from '../src/lib/pro-core.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const SECRET = 'sync-guard-secret'
const ENDPOINT = 'https://sync.test/api/sync'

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

function io(store, out = { logs: [], warns: [] }) {
  return {
    fetchImpl: async (url, options) => handleSync(new Request(url, options), { store, secret: SECRET }),
    endpoint: ENDPOINT,
    log: (message) => out.logs.push(message),
    warn: (message) => out.warns.push(message),
    out,
  }
}

function notes(label, size = 0) {
  return `# Next\n\n## Now\n\n- ${label}\n${size ? `\n${'detail line that makes the file long enough to matter\n'.repeat(Math.ceil(size / 52))}` : ''}`
}

async function machines() {
  const store = memoryStore()
  const home = tempDir()
  const away = tempDir()
  await run(home, ['init'])
  await run(away, ['init'])
  const key = issueDevLicense(SECRET)
  const homeIo = io(store)
  assert.equal(await runProCommand(home, 'login', { _: ['login', key] }, homeIo), 0)
  fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
  fs.mkdirSync(path.join(away, '.handoff', 'state'), { recursive: true })
  for (const name of ['license.json', 'sync-key.json']) {
    fs.copyFileSync(path.join(home, '.handoff', 'state', name), path.join(away, '.handoff', 'state', name))
  }
  const awayIo = io(store)
  const cleanup = () => { remove(home); remove(away) }
  return { store, home, away, homeIo, awayIo, cleanup }
}

const next = (dir) => path.join(dir, '.handoff', 'NEXT.md')
const backups = (dir) => {
  const folder = path.join(dir, '.handoff', 'state', 'backups')
  return fs.existsSync(folder) ? fs.readdirSync(folder).map((name) => path.join(folder, name)) : []
}
const sync = (dir, helpers, ...args) => runProCommand(dir, 'sync', parseFlags(['sync', ...args]), helpers)

function parseFlags(args) {
  const flags = { _: [] }
  for (const arg of args) {
    if (arg.startsWith('--')) flags[arg.slice(2)] = true
    else flags._.push(arg)
  }
  return flags
}

test('pull refuses to blank a local note with an empty server copy, and says how to fix it', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('real plan from the office'))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 0)
    assert.match(fs.readFileSync(next(m.away), 'utf8'), /real plan from the office/)

    // The server copy gets blanked (for example by a bad push from another machine).
    fs.writeFileSync(next(m.home), '')
    assert.equal(await sync(m.home, m.homeIo, 'push', '--force'), 0)

    const before = fs.readFileSync(next(m.away), 'utf8')
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 1)
    const message = m.awayIo.out.warns.join('\n')
    assert.match(message, /Sync pull stopped to protect your notes\. Nothing on this machine was changed\./)
    assert.match(message, /NEXT\.md: this machine has .* of notes, the server copy would be left empty/)
    assert.match(message, /sync pull --force/)
    assert.match(message, /sync push/)
    assert.equal(fs.readFileSync(next(m.away), 'utf8'), before)
    assert.equal(backups(m.away).length, 0)

    // --force does what it says, and saves the old file first.
    assert.equal(await sync(m.away, m.awayIo, 'pull', '--force'), 0)
    assert.equal(fs.readFileSync(next(m.away), 'utf8').trim(), '')
    const saved = backups(m.away)
    assert.equal(saved.length, 1)
    assert.match(path.basename(saved[0]), /^NEXT-\d{8}T\d{9}Z\.md$/)
    assert.equal(fs.readFileSync(saved[0], 'utf8'), before)
  } finally {
    m.cleanup()
  }
})

test('push refuses to overwrite non-empty server notes with an empty file, and nothing is sent', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('keep me safe'))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    fs.writeFileSync(next(m.home), '')

    assert.equal(await sync(m.home, m.homeIo, 'push'), 1)
    const message = m.homeIo.out.warns.join('\n')
    assert.match(message, /Sync push stopped to protect your notes\. Nothing was sent\./)
    assert.match(message, /sync push --force/)
    assert.match(message, /sync pull --force/)

    // The server still has the notes: another machine gets them.
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 0)
    assert.match(fs.readFileSync(next(m.away), 'utf8'), /keep me safe/)

    // And pull --force restores the blanked file on the machine that lost it.
    assert.equal(await sync(m.home, m.homeIo, 'pull', '--force'), 0)
    assert.match(fs.readFileSync(next(m.home), 'utf8'), /keep me safe/)
  } finally {
    m.cleanup()
  }
})

test('push --force replaces the server copy but keeps the old server copy under .handoff/state/backups/', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('the old server notes'))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    fs.writeFileSync(next(m.home), '')
    assert.equal(await sync(m.home, m.homeIo, 'push', '--force'), 0)
    const saved = backups(m.home)
    assert.equal(saved.length, 1)
    assert.match(path.basename(saved[0]), /^NEXT-\d{8}T\d{9}Z-server\.md$/)
    assert.match(fs.readFileSync(saved[0], 'utf8'), /the old server notes/)
    assert.match(m.homeIo.out.logs.join('\n'), /saved the server copy of NEXT\.md at \.handoff\/state\/backups\/NEXT-/)
  } finally {
    m.cleanup()
  }
})

test('a much smaller copy is refused both ways, a normal edit is not', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('big', 3000))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 0)

    // An ordinary trim is fine.
    fs.writeFileSync(next(m.home), notes('trimmed', 2200))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 0)
    assert.match(fs.readFileSync(next(m.away), 'utf8'), /trimmed/)
    assert.equal(backups(m.away).length, 1, 'the replaced local file is backed up')

    // A drop to a tiny stub is not.
    fs.writeFileSync(next(m.home), '# Next\n\n## Now\n\n- stub\n')
    assert.equal(await sync(m.home, m.homeIo, 'push'), 1)
    assert.match(m.homeIo.out.warns.join('\n'), /would shrink to/)
    fs.writeFileSync(next(m.home), notes('big', 3000))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)

    fs.writeFileSync(next(m.away), '# Next\n\n## Now\n\n- stub\n')
    m.awayIo.out.warns.length = 0
    assert.equal(await sync(m.away, m.awayIo, 'push'), 1)
    assert.match(m.awayIo.out.warns.join('\n'), /Sync push stopped/)
  } finally {
    m.cleanup()
  }
})

test('plain `sync --force` asks which side should win and changes nothing', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('only here'))
    assert.equal(await sync(m.home, m.homeIo, '--force'), 1)
    assert.match(m.homeIo.out.warns.join('\n'), /sync pull --force.*sync push --force/s)
    assert.match(fs.readFileSync(next(m.home), 'utf8'), /only here/)
  } finally {
    m.cleanup()
  }
})

test('sync key reset refuses with no local notes unless --force', async () => {
  const m = await machines()
  try {
    fs.rmSync(next(m.home), { force: true })
    for (const name of ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md']) fs.rmSync(path.join(m.home, '.handoff', name), { force: true })
    const flags = { _: ['sync', 'key', 'reset'], yes: true }
    assert.equal(await runProCommand(m.home, 'sync', flags, m.homeIo), 1)
    assert.match(m.homeIo.out.warns.join('\n'), /this machine has no notes to upload/)
  } finally {
    m.cleanup()
  }
})

test('auto-sync never overwrites with a risky copy, and warns once per session', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('auto-sync notes'))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    assert.equal(await sync(m.away, m.awayIo, 'pull'), 0)
    fs.writeFileSync(next(m.home), '')
    assert.equal(await sync(m.home, m.homeIo, 'push', '--force'), 0)

    const warnings = []
    const options = { fetchImpl: m.awayIo.fetchImpl, endpoint: ENDPOINT, warn: (message) => warnings.push(message) }
    await maybeAutoSync(m.away, 'session-start', { session_id: 's1' }, { ...options, now: 1_000 })
    await maybeAutoSync(m.away, 'session-start', { session_id: 's1' }, { ...options, now: 10_000 })
    assert.match(fs.readFileSync(next(m.away), 'utf8'), /auto-sync notes/)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /Sync pull stopped to protect your notes/)
  } finally {
    m.cleanup()
  }
})

test('backups are pruned to the newest 20 per file', async () => {
  const m = await machines()
  try {
    fs.writeFileSync(next(m.home), notes('v0'))
    assert.equal(await sync(m.home, m.homeIo, 'push'), 0)
    for (let i = 0; i < 24; i += 1) {
      fs.writeFileSync(next(m.away), notes(`local ${i}`))
      assert.equal(await sync(m.away, m.awayIo, 'pull', '--force'), 0)
      fs.writeFileSync(next(m.home), notes(`round ${i}`))
      assert.equal(await sync(m.home, m.homeIo, 'push', '--force'), 0)
    }
    assert.ok(backups(m.away).length <= 20)
    assert.ok(backups(m.away).length >= 10)
  } finally {
    m.cleanup()
  }
})

test('the backups folder is git-ignored', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.handoff\/state\/$/m)
  } finally {
    remove(dir)
  }
})
