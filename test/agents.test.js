import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { removeAgentsFile } from '../src/commands/init.js'
import { AGENTS_SECTION } from '../src/lib/copy.js'
import { removeMarked } from '../src/lib/merge.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

test('init writes an AGENTS.md section and leaves the rest of an existing file alone', async () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# House rules\r\n\r\nUse tabs.\r\n')
    const first = await run(dir, ['init'])
    assert.equal(first.code, 0, first.err)
    const text = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    assert.match(text, /\r\n/)
    assert.match(text, /# House rules/)
    assert.match(text, /Use tabs/)
    assert.equal(text.match(/leftoff:start/g).length, 1)
    assert.match(text, /`\.handoff\/NEXT\.md`/)
    assert.match(text, /\.codex\/hooks\.json/)
    assert.match(text, /SessionStart/)
    assert.doesNotMatch(text, /does not install hooks/)
    const before = text
    const second = await run(dir, ['init'])
    assert.equal(second.code, 0, second.err)
    const again = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    assert.equal(again, before)
    assert.match(again, /Use tabs/)
  } finally {
    remove(dir)
  }
})

test('init replaces only the marked AGENTS.md block', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const file = path.join(dir, 'AGENTS.md')
    const original = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, original.replace('Project memory (leftoff)', 'Project memory edited'))
    await run(dir, ['init'])
    const next = fs.readFileSync(file, 'utf8')
    assert.match(next, /Project memory \(leftoff\)/)
    assert.doesNotMatch(next, /Project memory edited/)
    assert.equal(next.match(/leftoff:start/g).length, 1)
    assert.match(AGENTS_SECTION, /NEXT\.md/)
  } finally {
    remove(dir)
  }
})

test('status lists AGENTS.md with the other wiring', async () => {
  const dir = tempDir()
  try {
    const before = await run(dir, ['status'])
    assert.equal(before.code, 1)
    await run(dir, ['init'])
    const status = await run(dir, ['status'])
    assert.equal(status.code, 0, status.err)
    assert.match(status.out, /ok\s+AGENTS\.md/)
    assert.match(status.out, /ok\s+CLAUDE\.md/)
    assert.match(status.out, /ok\s+\.cursor\/rules\/leftoff\.mdc/)
    fs.rmSync(path.join(dir, 'AGENTS.md'))
    const missing = await run(dir, ['status'])
    assert.match(missing.out, /missing\s+AGENTS\.md/)
  } finally {
    remove(dir)
  }
})

test('removing the marked section keeps other AGENTS.md text and deletes a file Leftoff created', async () => {
  const kept = removeMarked('# House rules\n\nUse tabs.\n\n<!-- leftoff:start -->\ninstructions\n<!-- leftoff:end -->\n')
  assert.match(kept, /# House rules/)
  assert.match(kept, /Use tabs/)
  assert.doesNotMatch(kept, /leftoff:start/)
  assert.equal(removeMarked('<!-- leftoff:start -->\nonly ours\n<!-- leftoff:end -->\n'), '')
  assert.equal(removeMarked('# Theirs only\n'), '# Theirs only\n')

  const created = tempDir()
  const shared = tempDir()
  try {
    await run(created, ['init'])
    assert.equal(removeAgentsFile(created), 'deleted')
    assert.equal(fs.existsSync(path.join(created, 'AGENTS.md')), false)
    assert.equal(fs.existsSync(path.join(created, 'CLAUDE.md')), true)
    assert.equal(fs.existsSync(path.join(created, '.cursor', 'rules', 'leftoff.mdc')), true)

    fs.writeFileSync(path.join(shared, 'AGENTS.md'), '# House rules\n\nUse tabs.\n')
    await run(shared, ['init'])
    assert.equal(removeAgentsFile(shared), 'stripped')
    const left = fs.readFileSync(path.join(shared, 'AGENTS.md'), 'utf8')
    assert.match(left, /# House rules/)
    assert.match(left, /Use tabs/)
    assert.doesNotMatch(left, /leftoff:start/)
    assert.equal(removeAgentsFile(shared), 'unchanged')
    assert.equal(fs.readFileSync(path.join(shared, 'AGENTS.md'), 'utf8'), left)
  } finally {
    remove(created)
    remove(shared)
  }
})
