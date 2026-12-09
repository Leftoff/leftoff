import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { initProject } from '../src/commands/init.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const plugin = path.join(repo, 'plugins', 'leftoff')
const runtime = path.join(plugin, 'runtime')

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-plugin-test-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  initProject(dir)
  fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), '# Next\n\n## Now\n- ship the plugin\n')
  return dir
}

function runHook(entry, mode, dir, sessionId) {
  const input = JSON.stringify({ hook_event_name: ({ 'session-start': 'SessionStart', stop: 'Stop', precompact: 'PreCompact' })[mode], source: 'startup', session_id: sessionId, cwd: dir })
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir }
  delete env.CURSOR_PROJECT_DIR
  return spawnSync('node', [entry, mode], { input, encoding: 'utf8', cwd: os.tmpdir(), env }).stdout
}

test('plugin runtime matches the scripts init writes into .handoff/hooks', () => {
  const result = spawnSync('node', [path.join(repo, 'scripts', 'sync-plugin-runtime.mjs'), '--check'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('plugin SessionStart hook injects the project notes, same as the repo copy', () => {
  const dir = project()
  const fromPlugin = runHook(path.join(runtime, 'plugin-hook.mjs'), 'session-start', dir, 'p1')
  const fromRepo = runHook(path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs'), 'session-start', dir, 'r1')
  assert.match(fromPlugin, /ship the plugin/)
  assert.equal(JSON.parse(fromPlugin).hookSpecificOutput.hookEventName, 'SessionStart')
  assert.equal(fromPlugin, fromRepo)
})

test('plugin hooks do nothing in a repo without .handoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-plugin-empty-'))
  for (const mode of ['session-start', 'stop', 'precompact']) {
    assert.equal(runHook(path.join(runtime, 'plugin-hook.mjs'), mode, dir, 'e1').trim(), '{}')
  }
})

test('plugin MCP server lists the six Leftoff tools and reads the notes', () => {
  const dir = project()
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'leftoff_read', arguments: {} } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n'
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir }
  const out = spawnSync('node', [path.join(runtime, 'plugin-mcp.mjs')], { input: lines, encoding: 'utf8', cwd: os.tmpdir(), env, timeout: 15000 }).stdout
  const responses = out.trim().split('\n').map((line) => JSON.parse(line))
  const tools = responses.find((r) => r.id === 2).result.tools.map((tool) => tool.name).sort()
  assert.deepEqual(tools, ['leftoff_brief', 'leftoff_decision', 'leftoff_read', 'leftoff_save', 'leftoff_search', 'leftoff_status'])
  assert.match(responses.find((r) => r.id === 3).result.content[0].text, /ship the plugin/)
})

test('plugin hooks.json and .mcp.json point at files inside the plugin', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks
  assert.deepEqual(Object.keys(hooks).sort(), ['PreCompact', 'SessionStart', 'Stop'])
  const mcp = JSON.parse(fs.readFileSync(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.leftoff
  const refs = [...Object.values(hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.args[0]))), mcp.args[0]]
  for (const ref of refs) {
    assert.ok(ref.startsWith('${CLAUDE_PLUGIN_ROOT}/'), ref)
    assert.ok(fs.existsSync(path.join(plugin, ref.replace('${CLAUDE_PLUGIN_ROOT}/', ''))), ref)
  }
  assert.ok(fs.existsSync(path.join(plugin, 'commands', 'leftoff.md')))
})

test('MCP tools carry readOnlyHint and destructiveHint annotations (CLI and plugin)', () => {
  for (const file of [path.join(repo, 'src', 'hook', 'mcp.js'), path.join(runtime, 'mcp.mjs')]) {
    const src = fs.readFileSync(file, 'utf8')
    const tools = src.slice(src.indexOf('const TOOLS = ['), src.indexOf('\n]\n', src.indexOf('const TOOLS = [')))
    const names = [...tools.matchAll(/name: '(leftoff_\w+)'/g)].map((m) => m[1])
    assert.equal(names.length, 6, file)
    for (const name of names) {
      const start = tools.indexOf(`name: '${name}'`)
      const next = names.map((n) => tools.indexOf(`name: '${n}'`)).filter((i) => i > start).sort((a, b) => a - b)[0] ?? tools.length
      const block = tools.slice(start, next)
      assert.match(block, /readOnlyHint: (true|false)/, `${name} in ${file}`)
      assert.match(block, /destructiveHint: (true|false)/, `${name} in ${file}`)
    }
    assert.match(tools, /name: 'leftoff_read',[\s\S]*?readOnlyHint: true/)
    assert.match(tools, /name: 'leftoff_save',[\s\S]*?readOnlyHint: false/)
  }
})

test('plugin hook does not read the session transcript; the CLI hook still does', () => {
  const transcript = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-transcript-')), 'session.jsonl')
  fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: '$ npm test' } })}\n${JSON.stringify({ type: 'user', message: { content: 'Tests: 3 failed' } })}\n`)
  const run = (entry, dir, sessionId) => {
    const input = JSON.stringify({ hook_event_name: 'Stop', session_id: sessionId, cwd: dir, transcript_path: transcript })
    const env = { ...process.env, CLAUDE_PROJECT_DIR: dir }
    delete env.CURSOR_PROJECT_DIR
    spawnSync('node', [entry, 'stop'], { input, encoding: 'utf8', cwd: os.tmpdir(), env })
    return fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
  }
  const pluginDir = project()
  fs.writeFileSync(path.join(pluginDir, 'b.txt'), 'change')
  const pluginSessions = run(path.join(runtime, 'plugin-hook.mjs'), pluginDir, 'tp1')
  const cliDir = project()
  fs.writeFileSync(path.join(cliDir, 'b.txt'), 'change')
  const cliSessions = run(path.join(cliDir, '.handoff', 'hooks', 'leftoff-hook.mjs'), cliDir, 'tc1')
  assert.doesNotMatch(pluginSessions, /Tests:/)
  assert.match(cliSessions, /Tests: npm test failed/)
})
