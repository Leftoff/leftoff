import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleHook } from '../src/hook/engine.js'
import { gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

function hook(dir, mode, input, options = {}) {
  const { body } = handleHook(mode, input, { root: dir, ...options })
  let json = null
  try {
    json = JSON.parse(body)
  } catch {
    json = null
  }
  return { body, json }
}

test('session start injects memory for Claude and a snapshot for Cursor', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--did', 'Added the form', '--next', 'Wire the API'], {
      now: new Date('2026-04-04T10:00:00Z'),
    })
    const claude = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'claude-1' })
    assert.match(claude.json.hookSpecificOutput.additionalContext, /Wire the API/)
    assert.ok(claude.json.hookSpecificOutput.additionalContext.length <= 8000)
    const duplicate = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'claude-1' })
    assert.deepEqual(duplicate.json, {})
    const cursor = hook(dir, 'session-start', {
      hook_event_name: 'sessionStart',
      session_id: 'cursor-1',
      cursor_version: '1.0.0',
    })
    assert.match(cursor.json.additional_context, /leftoff-snapshot/)
    const snapshot = fs.readFileSync(path.join(dir, '.cursor', 'rules', 'leftoff-snapshot.mdc'), 'utf8')
    assert.match(snapshot, /alwaysApply: true/)
    assert.match(snapshot, /Wire the API/)
  } finally {
    remove(dir)
  }
})

test('stop and precompact nudge once when the worktree changed', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 's1' })
    fs.appendFileSync(path.join(dir, 'README.md'), '\nchanged\n')

    const stop = hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 's1', status: 'completed' })
    assert.equal(stop.json.decision, 'block')
    assert.match(stop.json.reason, /NEXT.md/)
    const again = hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 's1', status: 'completed' })
    assert.deepEqual(again.json, {})

    const cursorStop = hook(dir, 'stop', {
      hook_event_name: 'stop',
      session_id: 'cursor-stop',
      cursor_version: '1.0.0',
      status: 'completed',
    })
    assert.equal(cursorStop.json.decision, undefined)
    assert.match(cursorStop.json.followup_message, /NEXT.md/)

    fs.writeFileSync(path.join(dir, '.handoff', 'config.json'), `${JSON.stringify({ stopNudge: false, compactNudge: true })}\n`)
    const quiet = hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'quiet', status: 'completed' })
    assert.deepEqual(quiet.json, {})

    const compact = hook(dir, 'precompact', { hook_event_name: 'PreCompact', session_id: 's1' })
    assert.equal(compact.json.decision, 'block')
    const compactAgain = hook(dir, 'precompact', { hook_event_name: 'PreCompact', session_id: 's1' })
    assert.equal(compactAgain.json, null)
    assert.match(compactAgain.body, /Preserve these project facts/)

    const aborted = hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'aborted', status: 'aborted' })
    assert.deepEqual(aborted.json, {})
  } finally {
    remove(dir)
  }
})

test('a memory write after the session starts suppresses the nudge', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'saved' })
    fs.appendFileSync(path.join(dir, 'README.md'), '\nmore\n')
    const next = path.join(dir, '.handoff', 'NEXT.md')
    fs.appendFileSync(next, '\n- done\n')
    const later = new Date(Date.now() + 5000)
    fs.utimesSync(next, later, later)
    const stop = hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'saved', status: 'completed' })
    assert.deepEqual(stop.json, {})
  } finally {
    remove(dir)
  }
})

test('the installed hook runs in a CommonJS repo', async () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}\n')
    await run(dir, ['init'])
    await run(dir, ['save', '--next', 'Pick up the migration'], { now: new Date('2026-05-05T08:00:00Z') })
    const child = spawnSync(process.execPath, [path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs'), 'session-start'], {
      cwd: dir,
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'child', cwd: dir }),
      encoding: 'utf8',
    })
    assert.equal(child.status, 0, child.stderr)
    const payload = JSON.parse(child.stdout)
    assert.match(payload.hookSpecificOutput.additionalContext, /Pick up the migration/)
  } finally {
    remove(dir)
  }
})

const CLAUDE_SOURCES = ['startup', 'resume', 'clear', 'compact', 'fork']

test('every Claude Code SessionStart source gets the same memory, even right after startup in one session', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--did', 'Added the form', '--next', 'Wire the API'], {
      now: new Date('2026-04-04T10:00:00Z'),
    })
    const startup = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'same', source: 'startup' })
    const expected = startup.json.hookSpecificOutput.additionalContext
    assert.match(expected, /Wire the API/)
    // Same session id, back to back (well inside the duplicate window): each source still injects.
    for (const source of CLAUDE_SOURCES.slice(1)) {
      const result = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'same', source })
      assert.equal(result.json.hookSpecificOutput?.additionalContext, expected, `source ${source} returned no memory`)
    }
    // A fresh session id for every source works too.
    for (const source of CLAUDE_SOURCES) {
      const result = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: `fresh-${source}`, source })
      assert.equal(result.json.hookSpecificOutput?.additionalContext, expected, `fresh ${source} returned no memory`)
    }
  } finally {
    remove(dir)
  }
})

test('a duplicate SessionStart with the same source is still skipped, but a later one after the window injects', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--did', 'Did it', '--next', 'Ship it'], { now: new Date('2026-04-04T10:00:00Z') })
    const t0 = 1_800_000_000_000
    for (const source of ['compact', 'resume', 'clear']) {
      const id = `dup-${source}`
      const first = hook(dir, 'session-start', { session_id: id, source }, { now: t0 })
      assert.match(first.json.hookSpecificOutput.additionalContext, /Ship it/)
      const duplicate = hook(dir, 'session-start', { session_id: id, source }, { now: t0 + 1000 })
      assert.deepEqual(duplicate.json, {}, `duplicate ${source} should be skipped`)
      const later = hook(dir, 'session-start', { session_id: id, source }, { now: t0 + 60_000 })
      assert.match(later.json.hookSpecificOutput.additionalContext, /Ship it/)
    }
  } finally {
    remove(dir)
  }
})

test('the installed hook script returns memory for each source when run as Claude Code runs it', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--did', 'Did it', '--next', 'Resume after compaction'], { now: new Date('2026-05-05T08:00:00Z') })
    for (const source of CLAUDE_SOURCES) {
      const child = spawnSync(process.execPath, [path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs'), 'session-start'], {
        cwd: dir,
        input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'one-session', source, cwd: dir }),
        encoding: 'utf8',
      })
      assert.equal(child.status, 0, child.stderr)
      const payload = JSON.parse(child.stdout)
      assert.match(payload.hookSpecificOutput?.additionalContext || '', /Resume after compaction/, `source ${source}`)
    }
  } finally {
    remove(dir)
  }
})

test('a compaction keeps the session start point so Stop still sees earlier changes', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    hook(dir, 'session-start', { session_id: 'keep', source: 'startup' })
    const file = path.join(dir, '.handoff', 'state', 'session.json')
    const before = JSON.parse(fs.readFileSync(file, 'utf8'))
    hook(dir, 'session-start', { session_id: 'keep', source: 'compact' })
    const after = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(after.startedAt, before.startedAt)
  } finally {
    remove(dir)
  }
})

