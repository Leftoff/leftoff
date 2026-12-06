import assert from 'node:assert/strict'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { remove, run, snapshot, tempDir } from '../test-support/helpers.js'

const bin = fileURLToPath(new URL('../bin/leftoff.js', import.meta.url))

test('init is idempotent and merges without clobbering notes or user config', async () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Use tabs.\r\n')
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n')
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), `${JSON.stringify({
      permissions: { allow: ['Bash(npm test)'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] },
    }, null, 2)}\n`)
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cursor', 'rules', 'leftoff.mdc'), '# my own rule\n')

    const first = await run(dir, ['init'])
    assert.equal(first.code, 0, first.err)
    assert.match(first.out, /BRIEF.md/)
    assert.match(first.err, /leftoff.mdc/)

    const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
    assert.match(claude, /Use tabs/)
    assert.match(claude, /\r\n/)
    assert.equal(claude.match(/leftoff:start/g).length, 1)

    const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'))
    assert.deepEqual(settings.permissions.allow, ['Bash(npm test)'])
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'echo hi')
    assert.ok(settings.hooks.Stop.some((group) => group.hooks.some((hook) => hook.args?.[1] === 'stop')))

    const cursorHooks = JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'))
    assert.equal(cursorHooks.version, 1)
    assert.equal(cursorHooks.hooks.stop[0].loop_limit, 1)
    assert.match(cursorHooks.hooks.sessionStart[0].command, /leftoff-hook\.mjs session-start/)

    fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), '# Custom brief\n\nWe use bun.\n')
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), claude.replace('Project memory', 'Project memory edited'))
    const before = snapshot(dir)
    const second = await run(dir, ['init'])
    assert.equal(second.code, 0, second.err)
    assert.match(second.out, /Already set up|unchanged|Left alone/)
    assert.equal(fs.readFileSync(path.join(dir, '.handoff', 'BRIEF.md'), 'utf8'), '# Custom brief\n\nWe use bun.\n')
    assert.equal(fs.readFileSync(path.join(dir, '.cursor', 'rules', 'leftoff.mdc'), 'utf8'), '# my own rule\n')
    const claudeAgain = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
    assert.equal(claudeAgain.match(/leftoff:start/g).length, 1)
    assert.match(claudeAgain, /Use tabs/)
    assert.doesNotMatch(claudeAgain, /Project memory edited/)
    const after = snapshot(dir)
    const changed = after.filter(([file, bytes]) => {
      const previous = before.find(([name]) => name === file)
      return !previous || !previous[1].equals(bytes)
    })
    assert.deepEqual(changed.map(([file]) => file), ['CLAUDE.md'])
  } finally {
    remove(dir)
  }
})

test('init leaves invalid settings untouched and does not duplicate a fresh setup', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.cursor'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cursor', 'hooks.json'), '{ nope')
    const first = await run(dir, ['init'])
    assert.equal(first.code, 0)
    assert.match(first.err, /invalid JSON/)
    assert.equal(fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'), '{ nope')
    assert.ok(fs.existsSync(path.join(dir, '.handoff', 'NEXT.md')))
    assert.ok(fs.existsSync(path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs')))
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs'), 'utf8'), /engine\.mjs/)
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /\.handoff\/state\//)

    fs.rmSync(path.join(dir, '.cursor', 'hooks.json'))
    await run(dir, ['init'])
    const snap = snapshot(dir)
    const again = await run(dir, ['init'])
    assert.equal(again.code, 0)
    assert.deepEqual(snapshot(dir), snap)

    const help = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' })
    assert.equal(help.status, 0)
    assert.match(help.stdout, /npx leftoff-ai init/)
    assert.match(help.stdout, /node \.handoff\/leftoff\.mjs status/)
  } finally {
    remove(dir)
  }
})

test('status reports untouched, fresh, and stale memory', async () => {
  const dir = tempDir()
  try {
    const missing = await run(dir, ['status'])
    assert.equal(missing.code, 1)
    assert.match(missing.out, /npx leftoff-ai init/)

    await run(dir, ['init'])
    const untouched = await run(dir, ['status', '--json'])
    const untouchedReport = JSON.parse(untouched.out)
    assert.equal(untouchedReport.overall, 'untouched')
    assert.equal(untouchedReport.wiring.filter((item) => !item.optional).every((item) => item.ok), true)
    assert.equal(untouchedReport.wiring.filter((item) => item.optional).every((item) => !item.ok), true)

    await run(dir, ['save', '--did', 'Ship the form', '--next', 'Call the API'], {
      now: new Date('2026-08-01T00:00:00Z'),
    })
    const editedAt = new Date('2026-08-01T00:00:00Z')
    for (const name of ['NEXT.md', 'SESSIONS.md', 'BRIEF.md', 'DECISIONS.md']) {
      fs.utimesSync(path.join(dir, '.handoff', name), editedAt, editedAt)
    }
    const saved = JSON.parse((await run(dir, ['status', '--json'], { now: new Date('2026-08-02T00:00:00Z') })).out)
    assert.equal(saved.overall, 'fresh')
    const stale = JSON.parse((await run(dir, ['status', '--json'], { now: new Date('2026-09-01T00:00:00Z') })).out)
    assert.equal(stale.overall, 'stale')
    assert.match(stale.warnings.join('\n'), /14 days/)
  } finally {
    remove(dir)
  }
})

test('init replaces old bin instructions and the local command runs offline', async () => {
  const dir = tempDir()
  try {
    const first = await run(dir, ['init'])
    assert.equal(first.code, 0)
    assert.match(first.out, /node \.handoff\/leftoff\.mjs status/)
    const rule = path.join(dir, '.cursor', 'rules', 'leftoff.mdc')
    const claude = path.join(dir, 'CLAUDE.md')
    const cursorCmd = path.join(dir, '.cursor', 'commands', 'leftoff.md')
    const claudeCmd = path.join(dir, '.claude', 'commands', 'leftoff.md')
    const swap = (text) => text
      .replaceAll('node .handoff/leftoff.mjs tidy', 'leftoff tidy')
      .replaceAll('node .handoff/leftoff.mjs status', 'leftoff status')
    fs.writeFileSync(rule, swap(fs.readFileSync(rule, 'utf8')))
    fs.writeFileSync(claude, `Use tabs.\n\n${swap(fs.readFileSync(claude, 'utf8'))}`)
    fs.writeFileSync(cursorCmd, '<!-- leftoff:start -->\nrun leftoff tidy\n<!-- leftoff:end -->\n')
    fs.writeFileSync(claudeCmd, '<!-- leftoff:start -->\nrun leftoff status\n<!-- leftoff:end -->\n')

    const again = await run(dir, ['init'])
    assert.equal(again.code, 0, again.err)
    for (const file of [rule, claude, cursorCmd, claudeCmd]) {
      const text = fs.readFileSync(file, 'utf8')
      assert.match(text, /node \.handoff\/leftoff\.mjs/)
      assert.doesNotMatch(text, /(?<![\w./-])leftoff (tidy|status|init|save)\b/)
    }
    assert.match(fs.readFileSync(claude, 'utf8'), /Use tabs/)

    const script = path.join(dir, '.handoff', 'leftoff.mjs')
    const status = spawnSync(process.execPath, [script, 'status'], { cwd: os.tmpdir(), encoding: 'utf8' })
    assert.equal(status.status, 0, status.stderr)
    assert.match(status.stdout, /Overall/)
    assert.doesNotMatch(status.stdout, /leftoff (tidy|status|init|save)/)
    const tidy = spawnSync(process.execPath, [script, 'tidy'], { cwd: os.tmpdir(), encoding: 'utf8' })
    assert.equal(tidy.status, 0, tidy.stderr)
    assert.match(tidy.stdout, /already within the caps/)
  } finally {
    remove(dir)
  }
})
