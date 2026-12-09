import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { handleHook } from '../src/hook/engine.js'
import { mergeDevinHooks } from '../src/lib/merge.js'
import { detectCodex, detectWindsurf } from '../src/lib/tools.js'
import { CODEX_TABLE, DEVIN_MCP, MCP_LAUNCHER } from '../src/mcp/install.js'
import { git, gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const INITIALIZE = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function initializeReply(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, input: INITIALIZE, encoding: 'utf8', timeout: 10_000 })
  const line = result.stdout.split('\n').find((text) => text.includes('"serverInfo"'))
  return { result, reply: line ? JSON.parse(line) : null }
}

function runHook(dir, mode, input, host = 'devin') {
  const result = spawnSync(process.execPath, [path.join(dir, '.handoff', 'hooks', 'leftoff-hook.mjs'), mode, host], {
    cwd: dir,
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 10_000,
  })
  return JSON.parse(result.stdout || '{}')
}

test('mergeDevinHooks adds SessionStart and Stop once and keeps the user hooks', () => {
  const mine = { PreToolUse: [{ matcher: 'exec', hooks: [{ type: 'command', command: './check.sh' }] }] }
  const first = mergeDevinHooks(mine)
  assert.deepEqual(first.PreToolUse, mine.PreToolUse)
  assert.equal(first.SessionStart[0].hooks[0].command, 'node .handoff/hooks/leftoff-hook.mjs session-start devin')
  assert.equal(first.Stop[0].hooks[0].command, 'node .handoff/hooks/leftoff-hook.mjs stop devin')
  assert.equal(first.SessionStart[0].hooks[0].type, 'command')
  assert.deepEqual(mergeDevinHooks(first), first)
  assert.equal(mine.SessionStart, undefined, 'the input is not mutated')
  assert.throws(() => mergeDevinHooks({ SessionStart: { bad: true } }), /SessionStart is not a list/)
})

test('plain init adds no .devin folder when Windsurf is not in use', async () => {
  const dir = tempDir()
  try {
    const result = await run(dir, ['init'])
    assert.equal(result.code, 0, result.err)
    assert.equal(fs.existsSync(path.join(dir, '.devin')), false)
    assert.match(result.out, /Leftoff wired Claude Code, Cursor, and Codex[.,]/)
  } finally {
    remove(dir)
  }
})

test('plain init finds Windsurf from a .windsurf folder and wires its hooks; --windsurf adds the MCP server', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.windsurf', 'rules'), { recursive: true })
    const plain = await run(dir, ['init'])
    assert.equal(plain.code, 0, plain.err)
    const hooks = readJson(path.join(dir, '.devin', 'hooks.v1.json'))
    assert.ok(hooks.SessionStart && hooks.Stop)
    assert.equal(hooks.hooks, undefined, 'hooks.v1.json has no wrapper key')
    assert.equal(fs.existsSync(path.join(dir, '.devin', 'mcp_config.json')), false)
    assert.match(plain.out, /Found .*Windsurf/)
    assert.match(plain.out, /Windsurf \(now Devin Desktop\)/)
    assert.match(plain.out, /init --windsurf/)

    const full = await run(dir, ['init', '--windsurf'])
    assert.equal(full.code, 0, full.err)
    const mcp = readJson(path.join(dir, '.devin', 'mcp_config.json'))
    assert.deepEqual(mcp.mcpServers.leftoff, DEVIN_MCP)
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /leftoff_read/)
    const status = await run(dir, ['status'])
    assert.match(status.out, /ok\s+\.devin\/hooks\.v1\.json/)
    assert.match(status.out, /ok\s+\.devin\/mcp_config\.json/)

    const again = await run(dir, ['init', '--windsurf'])
    assert.match(again.out, /Already set up/)
    assert.match(again.out, /unchanged\s+\.devin\/mcp_config\.json/)
    assert.equal(readJson(path.join(dir, '.devin', 'hooks.v1.json')).SessionStart.length, 1)
  } finally {
    remove(dir)
  }
})

test('init --codex writes the Codex MCP block, explains trust, and never touches the home folder', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    const result = await run(dir, ['init', '--codex'], { env: { ...process.env, HOME: home, USERPROFILE: home, LEFTOFF_DETECT: 'project' } })
    assert.equal(result.code, 0, result.err)
    const toml = fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8')
    assert.ok(toml.includes(CODEX_TABLE))
    assert.match(toml, /# leftoff:start/)
    assert.ok(fs.existsSync(path.join(dir, '.codex', 'hooks.json')))
    assert.match(result.out, /Codex: one step only you can do/)
    assert.match(result.out, /\/hooks/)
    assert.match(result.out, /Leftoff did not change ~\/\.codex/)
    assert.deepEqual(fs.readdirSync(home), [])
  } finally {
    remove(dir)
    remove(home)
  }
})

test('init backs up a config file once, before the first change, and ignores the backups in git', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.devin'), { recursive: true })
    const original = '{"mcpServers":{"mine":{"command":"my-server"}}}\n'
    fs.writeFileSync(path.join(dir, '.devin', 'mcp_config.json'), original)
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
    const settings = '{"permissions":{"allow":["Bash(ls)"]}}\n'
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), settings)

    const first = await run(dir, ['init', '--windsurf'])
    assert.equal(first.code, 0, first.err)
    assert.match(first.out, /Backed up first/)
    assert.equal(fs.readFileSync(path.join(dir, '.devin', 'mcp_config.json.leftoff-backup'), 'utf8'), original)
    assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.json.leftoff-backup'), 'utf8'), settings)
    const merged = readJson(path.join(dir, '.devin', 'mcp_config.json'))
    assert.deepEqual(merged.mcpServers.mine, { command: 'my-server' })
    assert.ok(merged.mcpServers.leftoff)
    assert.deepEqual(readJson(path.join(dir, '.claude', 'settings.json')).permissions, { allow: ['Bash(ls)'] })

    // The user drops the Leftoff entry; the next run merges again but keeps the first backup.
    fs.writeFileSync(path.join(dir, '.devin', 'mcp_config.json'), '{"mcpServers":{"mine":{"command":"v2"}}}\n')
    await run(dir, ['init', '--windsurf'])
    assert.equal(fs.readFileSync(path.join(dir, '.devin', 'mcp_config.json.leftoff-backup'), 'utf8'), original)
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\*\.leftoff-backup$/m)
  } finally {
    remove(dir)
  }
})

test('a user-owned [mcp_servers.leftoff] table is left alone with a plain fix', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.codex'), { recursive: true })
    const mine = 'model = "o3"\n\n[mcp_servers.leftoff]\ncommand = "npx"\nargs = ["-y", "leftoff-ai", "mcp"]\n'
    fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), mine)
    const result = await run(dir, ['init', '--codex'])
    assert.equal(result.code, 0, result.err)
    assert.equal(fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8'), mine)
    assert.match(result.out, /skipped\s+\.codex\/config\.toml: left alone because it already has its own \[mcp_servers\.leftoff\] table/)
    assert.match(result.out, /duplicate tables/)
  } finally {
    remove(dir)
  }
})

test('invalid Windsurf JSON is left untouched and the warning says how to fix it', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.devin'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.devin', 'hooks.v1.json'), '{"SessionStart": [}')
    fs.writeFileSync(path.join(dir, '.devin', 'mcp_config.json'), '{oops')
    const result = await run(dir, ['init', '--windsurf'])
    assert.equal(result.code, 0)
    assert.equal(fs.readFileSync(path.join(dir, '.devin', 'hooks.v1.json'), 'utf8'), '{"SessionStart": [}')
    assert.equal(fs.readFileSync(path.join(dir, '.devin', 'mcp_config.json'), 'utf8'), '{oops')
    assert.match(result.err, /Left \.devin\/hooks\.v1\.json alone: it is invalid JSON\. Fix the JSON .* then run `npx leftoff-ai init --windsurf` again\./)
    assert.match(result.out, /skipped\s+\.devin\/mcp_config\.json: left alone because it is invalid JSON\. Fix the JSON/)
  } finally {
    remove(dir)
  }
})

test('re-running init upgrades an old relative Codex MCP block in place', async () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), '# leftoff:start\n[mcp_servers.leftoff]\ncommand = "node"\nargs = [".handoff/leftoff.mjs", "mcp"]\n# leftoff:end\n')
    const result = await run(dir, ['init'])
    assert.equal(result.code, 0, result.err)
    assert.ok(fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8').includes(CODEX_TABLE))
    assert.match(result.out, /merged\s+\.codex\/config\.toml/)
  } finally {
    remove(dir)
  }
})

test('the MCP launcher finds the repo from a subfolder and reports the package version', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const sub = path.join(dir, 'packages', 'web')
    fs.mkdirSync(sub, { recursive: true })
    const launched = initializeReply(process.execPath, ['-e', MCP_LAUNCHER], sub)
    assert.equal(launched.reply?.result?.serverInfo?.name, 'leftoff', launched.result.stderr)
    assert.equal(launched.reply.result.serverInfo.version, VERSION)

    const installed = initializeReply(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'mcp'], dir)
    assert.equal(installed.reply.result.serverInfo.version, VERSION)
    const packaged = initializeReply(process.execPath, [path.join(ROOT, 'bin', 'leftoff.js'), 'mcp'], dir)
    assert.equal(packaged.reply.result.serverInfo.version, VERSION)

    const outside = tempDir()
    try {
      const missing = spawnSync(process.execPath, ['-e', MCP_LAUNCHER], { cwd: outside, input: INITIALIZE, encoding: 'utf8', timeout: 10_000 })
      assert.equal(missing.status, 1)
      assert.match(missing.stderr, /no \.handoff\/leftoff\.mjs .* Run npx leftoff-ai init in the repo\./)
    } finally {
      remove(outside)
    }
  } finally {
    remove(dir)
  }
})

test('an old version stamp in the installed MCP server is replaced on the next init', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const file = path.join(dir, '.handoff', 'hooks', 'mcp.mjs')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`const BUNDLED_VERSION = '${VERSION}'`, "const BUNDLED_VERSION = '0.8.0'"))
    assert.equal(initializeReply(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'mcp'], dir).reply.result.serverInfo.version, '0.8.0')
    await run(dir, ['init'])
    assert.equal(initializeReply(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'mcp'], dir).reply.result.serverInfo.version, VERSION)
  } finally {
    remove(dir)
  }
})

test('the Windsurf (Devin) hooks inject the notes at SessionStart and ask once at Stop', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init', '--windsurf'])
    await run(dir, ['save', '--did', 'Set up', '--next', 'WINDSURF_CANARY'])
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'leftoff'])
    const started = runHook(dir, 'session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 'devin-1' })
    assert.equal(started.hookSpecificOutput.hookEventName, 'SessionStart')
    assert.match(started.hookSpecificOutput.additionalContext, /WINDSURF_CANARY/)
    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)\n')
    const stop = runHook(dir, 'stop', { hook_event_name: 'Stop', stop_hook_active: false, session_id: 'devin-1' })
    assert.equal(stop.decision, 'block')
    assert.match(stop.reason, /\.handoff was not updated/)
    assert.deepEqual(runHook(dir, 'stop', { hook_event_name: 'Stop', stop_hook_active: true, session_id: 'devin-1' }), {})
  } finally {
    remove(dir)
  }
})

test('SessionStart after a compaction keeps the session baseline, and Codex PreCompact never blocks', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'leftoff'])
    handleHook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 's1' }, { root: dir, host: 'codex', now: 0 })
    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)\n')
    const compact = JSON.parse(handleHook('precompact', { hook_event_name: 'PreCompact', trigger: 'auto', session_id: 's1' }, { root: dir, host: 'codex' }).body)
    assert.equal(compact.decision, undefined)
    assert.match(compact.systemMessage, /\.handoff is stale/)
    handleHook('session-start', { hook_event_name: 'SessionStart', source: 'compact', session_id: 's1' }, { root: dir, host: 'codex', now: 60_000 })
    const stop = JSON.parse(handleHook('stop', { hook_event_name: 'Stop', session_id: 's1' }, { root: dir, host: 'codex' }).body)
    assert.equal(stop.decision, 'block', 'the change made before the compaction still counts')
  } finally {
    remove(dir)
  }
})

test('tool detection reads the repo, the home folder, and PATH, and LEFTOFF_DETECT=project limits it to the repo', () => {
  const dir = tempDir()
  const home = tempDir()
  const bin = tempDir()
  try {
    const env = { HOME: home, PATH: bin }
    assert.equal(detectCodex(dir, env).found, false)
    assert.equal(detectWindsurf(dir, env).found, false)

    fs.mkdirSync(path.join(home, '.codex'))
    assert.deepEqual(detectCodex(dir, env), { found: true, why: '~/.codex' })
    assert.equal(detectCodex(dir, { ...env, LEFTOFF_DETECT: 'project' }).found, false)
    fs.rmSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(bin, 'codex'), '')
    assert.equal(detectCodex(dir, env).why, 'codex on PATH')

    fs.mkdirSync(path.join(home, '.codeium', 'windsurf'), { recursive: true })
    assert.deepEqual(detectWindsurf(dir, env), { found: true, why: '~/.codeium/windsurf', legacy: true })
    fs.mkdirSync(path.join(home, '.config', 'devin'), { recursive: true })
    assert.equal(detectWindsurf(dir, env).legacy, false)
    assert.equal(detectWindsurf(dir, { ...env, LEFTOFF_DETECT: 'project' }).found, false)
    fs.writeFileSync(path.join(dir, '.windsurfrules'), '')
    assert.equal(detectWindsurf(dir, { ...env, LEFTOFF_DETECT: 'project' }).why, '.windsurfrules in this repo')
  } finally {
    remove(dir)
    remove(home)
    remove(bin)
  }
})

test('a mistyped --windsurf or --codex flag gets a guess', async () => {
  const dir = tempDir()
  try {
    const typo = await run(dir, ['init', '--windsurff'])
    assert.equal(typo.code, 1)
    assert.match(typo.err, /Did you mean `--windsurf`/)
    const codex = await run(dir, ['init', '--codx'])
    assert.match(codex.err, /Did you mean `--codex`/)
  } finally {
    remove(dir)
  }
})
