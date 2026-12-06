import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { handleHook } from '../src/hook/engine.js'
import { handleMcp } from '../src/hook/mcp.js'
import { mergeCodexHooks } from '../src/lib/merge.js'
import { BRIEF_LIMIT, testResultFromText } from '../src/lib/local-tools.js'
import { git, gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

function commit(dir, message) {
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', message])
}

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

test('brief stays short and includes ruled out, next, and git changes', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), '# Project brief\n\n## What this is\n\nA billing service for invoices.\n')
    await run(dir, ['save', '--did', 'Picked storage', '--decision', 'Use sqlite', '--why', 'One file', '--dont', 'custom db', '--next', 'Ship the form', '--files', 'src/db.js'], {
      now: new Date('2026-06-01T12:00:00Z'),
    })
    fs.appendFileSync(path.join(dir, 'README.md'), '\nmore\n')
    const text = await run(dir, ['brief'])
    assert.equal(text.code, 0, text.err)
    assert.match(text.out, /billing service/)
    assert.match(text.out, /sqlite/)
    assert.match(text.out, /Ruled out/)
    assert.match(text.out, /custom db/)
    assert.match(text.out, /Ship the form/)
    assert.match(text.out, /src\/db\.js/)
    assert.match(text.out, /README\.md/)
    assert.ok(text.out.length <= BRIEF_LIMIT)
    const json = await run(dir, ['brief', '--json'])
    const parsed = JSON.parse(json.out)
    assert.deepEqual(parsed.ruledOut, ['custom db'])
    assert.equal(parsed.text.length <= BRIEF_LIMIT, true)
    fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), `# Project brief\n\n## What this is\n\n${'word '.repeat(2000)}\n`)
    const huge = await run(dir, ['brief'])
    assert.ok(huge.out.length <= BRIEF_LIMIT)
  } finally {
    remove(dir)
  }
})

test('the brief MCP tool returns the same handoff and does not mark an error', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--next', 'Call the brief'], { now: new Date('2026-06-02T12:00:00Z') })
    const result = await handleMcp(dir, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'leftoff_brief', arguments: {} },
    })
    assert.equal(result.result.isError, false)
    assert.match(result.result.content[0].text, /Call the brief/)
    assert.ok(result.result.content[0].text.length <= BRIEF_LIMIT)
  } finally {
    remove(dir)
  }
})

test('status and check warn on drift, and session start adds one line', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    commit(dir, 'notes')
    for (let index = 0; index < 6; index += 1) {
      fs.appendFileSync(path.join(dir, 'README.md'), `\nline ${index}\n`)
      commit(dir, `work ${index}`)
    }
    const behind = await run(dir, ['status'])
    assert.match(behind.out, /commits behind/)
    fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- See `src/missing-file.js`\n\n## Don\'t redo\n\n- (nothing)\n\nWorking on branch feature/missing.\n')
    const status = await run(dir, ['status'])
    assert.match(status.out, /missing files: src\/missing-file\.js/)
    assert.match(status.out, /Branch feature\/missing is gone/)
    const check = await run(dir, ['check'])
    assert.equal(check.code, 0)
    assert.match(check.out, /commits behind/)
    const json = JSON.parse((await run(dir, ['check', '--json'])).out)
    assert.ok(json.warnings.some((line) => line.includes('commits behind')))

    git(dir, ['checkout', '-b', 'feature/old'])
    fs.appendFileSync(path.join(dir, 'README.md'), '\nold branch\n')
    commit(dir, 'old work')
    git(dir, ['checkout', 'main'])
    git(dir, ['merge', 'feature/old'])
    fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n\n- Stay on branch feature/old\n')
    const merged = await run(dir, ['check'])
    assert.match(merged.out, /Branch feature\/old is already merged/)

    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    for (const name of ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md', 'NEXT.md']) {
      const file = path.join(dir, '.handoff', name)
      fs.utimesSync(file, old, old)
    }
    fs.appendFileSync(path.join(dir, 'README.md'), '\nlater\n')
    commit(dir, 'later work')
    const aged = await run(dir, ['check'])
    assert.match(aged.out, /days old and the repo has changed/)

    const started = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'stale-1' })
    assert.match(started.json.hookSpecificOutput.additionalContext, /Notes look stale\. Refresh \.handoff before you build on them\./)
    assert.equal(started.json.decision, undefined)
  } finally {
    remove(dir)
  }
})

test('stop records files, commits, and a cheap test result once', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'cap-1' })
    fs.appendFileSync(path.join(dir, 'README.md'), '\ncaptured\n')
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'cap-1', status: 'completed' })
    const sessions = () => fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    assert.match(sessions(), /Files: README\.md/)
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'cap-1', status: 'completed' })
    assert.equal(sessions().split('\n').filter((line) => line.includes('Recorded')).length, 1)

    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'cap-2' })
    commit(dir, 'Save the readme change')
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'cap-2', status: 'completed' })
    assert.match(sessions(), /Save the readme change/)

    const transcript = path.join(dir, 'transcript.txt')
    fs.writeFileSync(transcript, 'npm test\n# tests 2\n# pass 2\npassed\n')
    fs.appendFileSync(path.join(dir, 'README.md'), '\nagain\n')
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'cap-3' })
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'cap-3', status: 'completed', transcript_path: transcript })
    assert.match(sessions(), /Tests: npm test passed/)

    assert.equal(testResultFromText('npm test\nstill running\n'), '')
    assert.equal(testResultFromText('npm test\n1 failing\n'), 'npm test failed')

    fs.writeFileSync(path.join(dir, '.handoff', 'config.json'), `${JSON.stringify({ autoCapture: false })}\n`)
    const before = sessions()
    fs.appendFileSync(path.join(dir, 'README.md'), '\nquiet\n')
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'cap-off' })
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'cap-off', status: 'completed' })
    hook(dir, 'precompact', { hook_event_name: 'PreCompact', session_id: 'cap-off' })
    assert.equal(sessions(), before)
  } finally {
    remove(dir)
  }
})

test('auto-capture respects the session cap', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    for (let index = 0; index < 8; index += 1) {
      await run(dir, ['save', '--did', `task ${index}`], { now: new Date(Date.UTC(2026, 0, index + 1, 12, 0)) })
    }
    hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'rotate' })
    fs.appendFileSync(path.join(dir, 'README.md'), '\nrotate\n')
    hook(dir, 'stop', { hook_event_name: 'Stop', session_id: 'rotate', status: 'completed' })
    const text = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    const entries = text.split('\n').filter((line) => /^## \d{4}-\d{2}-\d{2}\b/.test(line))
    assert.ok(entries.length <= 8)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'archive', 'sessions.md'), 'utf8'), /task 0/)
  } finally {
    remove(dir)
  }
})

test('init wires Codex SessionStart, PreCompact, and Stop', async () => {
  const dir = tempDir()
  try {
    const first = mergeCodexHooks({})
    assert.equal(first.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact|fork')
    assert.equal(first.hooks.PreCompact[0].matcher, 'manual|auto')
    assert.equal(first.hooks.Stop[0].matcher, undefined)
    for (const event of ['SessionStart', 'PreCompact', 'Stop']) {
      const command = first.hooks[event][0].hooks[0].command
      assert.match(command, /git rev-parse --show-toplevel/)
      assert.match(command, /leftoff-hook\.mjs/)
      assert.match(command, /codex/)
    }
    const second = mergeCodexHooks(first)
    assert.equal(second.hooks.SessionStart.length, 1)

    await run(dir, ['init'])
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.codex', 'hooks.json'), 'utf8'))
    assert.ok(hooks.hooks.SessionStart)
    const status = await run(dir, ['status'])
    assert.match(status.out, /ok\s+\.codex\/hooks\.json/)

    await run(dir, ['save', '--next', 'Codex can read this'], { now: new Date('2026-06-03T12:00:00Z') })
    const started = hook(dir, 'session-start', { hook_event_name: 'SessionStart', session_id: 'codex-1' }, { host: 'codex' })
    assert.match(started.json.hookSpecificOutput.additionalContext, /Codex can read this/)
    const compact = hook(dir, 'precompact', { hook_event_name: 'PreCompact', session_id: 'codex-2' }, { host: 'codex' })
    assert.equal(compact.json.decision, undefined)
    assert.deepEqual(compact.json, {})
  } finally {
    remove(dir)
  }
})

function pipeSave(dir, input, args = ['save']) {
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'leftoff.js')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (status) => resolve({ status, out, err }))
    child.stdin.end(input)
  })
}

test('save reads JSON piped on stdin', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    const saved = await pipeSave(dir, JSON.stringify({ did: 'Wired the piped save', next: ['Ship it'], decision: 'Read stdin when it is not a TTY', why: 'Pipes leave isTTY undefined' }))
    assert.equal(saved.status, 0, saved.err)
    const notes = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    assert.match(notes, /Wired the piped save/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8'), /Ship it/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'DECISIONS.md'), 'utf8'), /Read stdin when it is not a TTY/)
    const empty = await pipeSave(dir, '')
    assert.notEqual(empty.status, 0)
    assert.match(empty.err, /Pass --did, --next, or --decision/)
  } finally {
    remove(dir)
  }
})
