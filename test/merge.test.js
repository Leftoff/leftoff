import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { mergeClaudeHooks, mergeCursorHooks, mergeHashBlock, mergeJsonFile, mergeMarked, parseJsonc } from '../src/lib/merge.js'
import { remove, tempDir } from '../test-support/helpers.js'

test('parseJsonc keeps strings and drops comments and trailing commas', () => {
  const parsed = parseJsonc(`{
    // note
    "hooks": { "Stop": [] },
    "quote": "https://example.com // not a comment",
    "list": ["a",],
  }`)
  assert.equal(parsed.quote, 'https://example.com // not a comment')
  assert.deepEqual(parsed.list, ['a'])
  assert.deepEqual(parsed.hooks, { Stop: [] })
})

test('mergeMarked appends once and replaces the managed block', () => {
  const first = mergeMarked('# Notes\n\nUse tabs.\n', 'memory instructions')
  assert.equal(first.match(/leftoff:start/g).length, 1)
  assert.match(first, /Use tabs/)
  const edited = first.replace('memory instructions', 'user edited the block')
  const second = mergeMarked(edited, 'memory instructions')
  assert.equal(second.match(/leftoff:start/g).length, 1)
  assert.match(second, /Use tabs/)
  assert.doesNotMatch(second, /user edited the block/)
  assert.equal(mergeMarked(second, 'memory instructions'), second)
})

test('mergeMarked keeps CRLF files in CRLF', () => {
  const merged = mergeMarked('Use tabs.\r\n', 'memory instructions')
  assert.match(merged, /\r\n/)
  assert.doesNotMatch(merged.replace(/\r\n/g, ''), /\n\n\n/)
  assert.match(merged, /Use tabs/)
})

test('mergeHashBlock is idempotent', () => {
  const once = mergeHashBlock('node_modules/\n', '.handoff/state/\n')
  const twice = mergeHashBlock(once, '.handoff/state/\n')
  assert.equal(once, twice)
  assert.equal(once.match(/leftoff:start/g).length, 1)
  assert.match(once, /node_modules/)
})

test('mergeJsonFile preserves user hooks and skips invalid JSON', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, `${JSON.stringify({
      permissions: { allow: ['Bash(npm test)'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] },
    }, null, 2)}\n`)
    const first = mergeJsonFile(file, mergeClaudeHooks)
    assert.equal(first.action, 'merged')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(parsed.permissions.allow, ['Bash(npm test)'])
    assert.equal(parsed.hooks.PreToolUse[0].hooks[0].command, 'echo hi')
    assert.ok(parsed.hooks.SessionStart.some((group) => group.hooks.some((hook) => hook.args?.includes('session-start'))))
    const bytes = fs.readFileSync(file)
    const second = mergeJsonFile(file, mergeClaudeHooks)
    assert.equal(second.action, 'unchanged')
    assert.deepEqual(fs.readFileSync(file), bytes)

    const broken = path.join(dir, 'broken.json')
    fs.writeFileSync(broken, '{ nope')
    assert.equal(mergeJsonFile(broken, mergeCursorHooks).action, 'skipped')
    assert.equal(fs.readFileSync(broken, 'utf8'), '{ nope')
  } finally {
    remove(dir)
  }
})

test('mergeJsonFile backs up JSONC once and does not clobber the backup', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'hooks.json')
    const original = '{\n  // team hook\n  "version": 1,\n  "hooks": { "stop": [{ "command": "node team.js" }] },\n}\n'
    fs.writeFileSync(file, original)
    const result = mergeJsonFile(file, mergeCursorHooks)
    assert.equal(result.lossy, true)
    assert.equal(fs.readFileSync(`${file}.leftoff-backup`, 'utf8'), original)
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(parsed.version, 1)
    assert.equal(parsed.hooks.stop[0].command, 'node team.js')
    assert.ok(parsed.hooks.stop.some((hook) => String(hook.command).includes('leftoff-hook')))
    fs.writeFileSync(`${file}.leftoff-backup`, 'keep this backup')
    mergeJsonFile(file, mergeCursorHooks)
    assert.equal(fs.readFileSync(`${file}.leftoff-backup`, 'utf8'), 'keep this backup')
  } finally {
    remove(dir)
  }
})
