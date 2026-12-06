import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { decideDelivery } from '../src/lib/digest.js'
import {
  formatDoctor,
  inspectDoctor,
  offerDigestSecrets,
  suggestCommand,
  useColor,
} from '../src/lib/guide.js'
import { gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

test('no arguments points at init, then at the next save', async () => {
  const dir = tempDir()
  try {
    const fresh = await run(dir, [])
    assert.equal(fresh.code, 0)
    assert.match(fresh.out, /npx leftoff-ai init/)
    assert.doesNotMatch(fresh.out, /team portal/)
    await run(dir, ['init'])
    const ready = await run(dir, [])
    assert.match(ready.out, /Project memory is set up|Memory/)
    assert.match(ready.out, /save --did/)
    assert.match(ready.out, /\/hooks/)
  } finally {
    remove(dir)
  }
})

test('a typo suggests the command, and command help has an example', async () => {
  const dir = tempDir()
  try {
    const typo = await run(dir, ['stauts'])
    assert.equal(typo.code, 1)
    assert.match(typo.err, /Did you mean `status`/)
    assert.equal(suggestCommand('brief'), null)
    assert.equal(suggestCommand('brif'), 'brief')
    const help = await run(dir, ['save', '--help'])
    assert.equal(help.code, 0)
    assert.match(help.out, /save --did/)
    await run(dir, ['init'])
    const broken = await run(dir, ['save'])
    assert.equal(broken.code, 1)
    assert.match(broken.err, /save --help/)
    assert.doesNotMatch(broken.err, /at /)
  } finally {
    remove(dir)
  }
})

test('doctor names the fix, and doctor --fix refreshes an old install', async () => {
  const dir = tempDir()
  try {
    const before = await run(dir, ['doctor'])
    assert.equal(before.code, 1)
    assert.match(before.out, /npx leftoff-ai init/)
    assert.equal(useColor(false, {}), false)
    assert.equal(useColor(true, { NO_COLOR: '1' }), false)
    assert.doesNotMatch(formatDoctor([{ ok: false, title: 'Old', detail: 'Run init' }], { color: false }), /\x1b/)
    const notes = formatDoctor([{ ok: true, level: 'info', title: 'Codex still needs you to trust the hooks', detail: 'Open /hooks' }])
    assert.match(notes, /note Codex still needs you/)
    assert.doesNotMatch(notes, /ok\s+Codex/)

    await run(dir, ['init'])
    fs.writeFileSync(path.join(dir, '.handoff', 'version'), '0.0.1\n')
    const stale = await run(dir, ['doctor'])
    assert.match(stale.out, /0\.0\.1/)
    assert.match(stale.out, /doctor --fix/)
    const fixed = await run(dir, ['doctor', '--fix'])
    assert.equal(fixed.code, 0, fixed.err)
    assert.equal(fs.readFileSync(path.join(dir, '.handoff', 'version'), 'utf8').trim(), '0.9.0')
    const checks = inspectDoctor(dir, { version: '0.9.0', nodeVersion: '18.0.0' })
    assert.equal(checks.find((check) => check.id === 'node').ok, true)
    const oldNode = inspectDoctor(dir, { version: '0.9.0', nodeVersion: '16.20.0' })
    assert.match(oldNode.find((check) => check.id === 'node').detail, /Node 18/)
  } finally {
    remove(dir)
  }
})

test('a subfolder uses the git root, and a bad flag suggests the real one', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    const sub = path.join(dir, 'src')
    fs.mkdirSync(sub)
    const init = await run(sub, ['init'])
    assert.equal(init.code, 0, init.err)
    assert.match(init.out, /git root/)
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'NEXT.md')), true)
    assert.equal(fs.existsSync(path.join(sub, '.handoff')), false)
    const saved = await run(sub, ['save', '--did', 'From a subfolder', '--next', 'Stay at the root'])
    assert.equal(saved.code, 0, saved.err)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8'), /From a subfolder/)
    const flag = await run(dir, ['save', '--didd', 'nope'])
    assert.equal(flag.code, 1)
    assert.match(flag.err, /Did you mean `--did`/)
    const doctor = await run(dir, ['doctor'])
    assert.match(doctor.out, /Claude Code MCP is not installed/)
    assert.match(doctor.out, /mcp install/)
  } finally {
    remove(dir)
  }
})

test('digest setup prints gh commands and never prints a webhook', async () => {
  const seen = []
  const logs = []
  const result = await offerDigestSecrets({
    tty: true,
    yes: false,
    prompt: async (question) => (question.startsWith('Slack') ? 'https://hooks.example.test/secret-value' : 'yes'),
    gh: async (value) => { seen.push(value) },
    fetchImpl: async (url) => { seen.push(`post:${url}`) },
    log: (message) => logs.push(message),
  })
  assert.equal(result.stored, true)
  assert.equal(result.tested, true)
  assert.deepEqual(seen, ['https://hooks.example.test/secret-value', 'post:https://hooks.example.test/secret-value'])
  const printed = logs.join('\n')
  assert.match(printed, /gh secret set LEFTOFF_LICENSE/)
  assert.match(printed, /gh secret set SLACK_WEBHOOK_URL/)
  assert.doesNotMatch(printed, /secret-value/)
  const quiet = []
  await offerDigestSecrets({ tty: false, yes: true, log: (message) => quiet.push(message) })
  assert.match(quiet.join('\n'), /gh secret set/)
  assert.equal(decideDelivery({ hasLicense: false }).deliver, false)
})
