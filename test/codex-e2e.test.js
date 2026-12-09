// Runs the real Codex CLI against a local stand-in for the model API, so no OpenAI account is needed.
// Skipped unless LEFTOFF_CODEX_BIN points at a codex binary, for example:
//   npm i --prefix /tmp/codex @openai/codex && LEFTOFF_CODEX_BIN=/tmp/codex/node_modules/.bin/codex node --test test/codex-e2e.test.js
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { git, gitRepo, remove, run, tempDir } from '../test-support/helpers.js'
import { inputText, leftoffTools, startCodexMock } from '../test-support/codex-mock.js'

const CODEX = process.env.LEFTOFF_CODEX_BIN
const skip = CODEX ? false : 'set LEFTOFF_CODEX_BIN to run Codex end to end'
const CANARY = 'CODEX_CANARY_NEXT_STEP'
const ALL_TOOLS = ['leftoff_brief', 'leftoff_decision', 'leftoff_read', 'leftoff_save', 'leftoff_search', 'leftoff_status']

async function codexRepo() {
  const dir = fs.realpathSync(tempDir())
  gitRepo(dir)
  const init = await run(dir, ['init', '--codex'])
  assert.equal(init.code, 0, init.err)
  await run(dir, ['save', '--did', 'Set up the probe', '--next', CANARY])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'leftoff'])
  return dir
}

function codexHome(dir, url, { trusted = true, extra = '' } = {}) {
  const home = fs.realpathSync(tempDir())
  const lines = [
    'model = "mock-model"',
    'model_provider = "mock"',
    'approval_policy = "never"',
    extra,
    '',
    '[model_providers.mock]',
    'name = "Mock"',
    `base_url = "${url}"`,
    'wire_api = "responses"',
    'env_key = "MOCK_API_KEY"',
  ]
  if (trusted) lines.push('', `[projects."${dir}"]`, 'trust_level = "trusted"')
  fs.writeFileSync(path.join(home, 'config.toml'), `${lines.join('\n')}\n`)
  return home
}

function codex(dir, home, args, prompt) {
  return new Promise((resolve, reject) => {
    const child = spawn(CODEX, ['exec', ...args, prompt], {
      cwd: dir,
      env: { ...process.env, CODEX_HOME: home, MOCK_API_KEY: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { out += chunk })
    const timer = setTimeout(() => child.kill('SIGKILL'), 150_000)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out })
    })
  })
}

async function session(t, { plan = [], trusted = true, extra = '', args = ['--dangerously-bypass-hook-trust'], prompt = 'say ok', sub = '' } = {}) {
  const dir = await codexRepo()
  const mock = await startCodexMock(plan)
  const home = codexHome(dir, mock.url, { trusted, extra })
  t.after(async () => {
    await mock.close()
    remove(dir)
    remove(home)
  })
  const cwd = sub ? path.join(dir, sub) : dir
  fs.mkdirSync(cwd, { recursive: true })
  const result = await codex(cwd, home, args, prompt)
  return { dir, mock, result, posts: mock.posts() }
}

test('codex: a fresh session sees AGENTS.md, the SessionStart notes, and all six Leftoff MCP tools', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t)
  assert.equal(result.code, 0, result.out)
  assert.match(result.out, /hook: SessionStart Completed/)
  const first = inputText(posts[0])
  assert.match(first, /AGENTS\.md instructions/)
  assert.match(first, /Project memory \(leftoff\)/)
  assert.ok(first.includes(CANARY), 'the SessionStart hook put NEXT.md in front of the model')
  assert.deepEqual(leftoffTools(posts[0]), ALL_TOOLS)
})

test('codex: started from a subfolder, the session still gets the notes, hooks, and MCP tools', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t, { sub: path.join('packages', 'web') })
  assert.equal(result.code, 0, result.out)
  assert.match(result.out, /hook: SessionStart Completed/)
  assert.ok(inputText(posts[0]).includes(CANARY))
  assert.deepEqual(leftoffTools(posts[0]), ALL_TOOLS)
})

test('codex: the model can call leftoff_read and gets the notes back', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t, {
    plan: [{ call: { name: 'leftoff_read', namespace: 'mcp__leftoff' } }],
    args: ['--dangerously-bypass-hook-trust', '-c', 'mcp_servers.leftoff.default_tools_approval_mode="approve"'],
    prompt: 'read the notes',
  })
  assert.equal(result.code, 0, result.out)
  assert.match(result.out, /leftoff\/leftoff_read \(completed\)/)
  const outputs = (posts[1]?.body?.input || []).filter((item) => item.type === 'function_call_output')
  assert.ok(JSON.stringify(outputs).includes(CANARY), 'leftoff_read returned NEXT.md')
})

test('codex: Stop asks for a handoff once when files changed and the notes did not', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts, dir } = await session(t, {
    plan: [{ call: { name: 'exec_command', args: { cmd: 'echo hi > changed-by-agent.txt' } } }],
    prompt: 'make a change',
  })
  assert.equal(result.code, 0, result.out)
  assert.ok(fs.existsSync(path.join(dir, 'changed-by-agent.txt')))
  assert.match(result.out, /hook: Stop Blocked/)
  const prompts = posts.map(inputText)
  assert.equal(prompts.filter((text) => text.includes('.handoff was not updated this session')).length >= 1, true)
  assert.equal((result.out.match(/hook: Stop Blocked/g) || []).length, 1, 'no Stop loop')
})

test('codex: after compaction the notes come back through SessionStart', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t, {
    plan: [
      { call: { name: 'exec_command', args: { cmd: 'echo hi > changed-by-agent.txt' } }, tokens: 5000 },
      { delayMs: 6000 },
    ],
    extra: 'model_auto_compact_token_limit = 1000\nmodel_context_window = 20000',
    prompt: 'make a change',
  })
  assert.equal(result.code, 0, result.out)
  assert.match(result.out, /hook: PreCompact Completed/)
  assert.match(result.out, /context compacted/)
  assert.doesNotMatch(result.out, /hook: \w+ Failed/)
  const after = posts.slice(2).map(inputText)
  assert.ok(after.some((text) => text.includes(CANARY)), 'the notes were injected again after compaction')
  assert.match(result.out, /hook: Stop Blocked/, 'Stop still sees the change made before the compaction')
})

test('codex: an untrusted folder gets AGENTS.md only, as Codex documents', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t, { trusted: false, args: ['--skip-git-repo-check'] })
  assert.equal(result.code, 0, result.out)
  assert.match(result.out, /Untrusted project-local configuration is disabled/)
  const first = inputText(posts[0])
  assert.match(first, /Project memory \(leftoff\)/)
  assert.ok(!first.includes(CANARY))
  assert.deepEqual(leftoffTools(posts[0]), [])
})

test('codex: hooks wait for /hooks review, while MCP works as soon as the folder is trusted', { skip, timeout: 180_000 }, async (t) => {
  const { result, posts } = await session(t, { args: [] })
  assert.equal(result.code, 0, result.out)
  assert.doesNotMatch(result.out, /hook: SessionStart/)
  assert.ok(!inputText(posts[0]).includes(CANARY))
  assert.deepEqual(leftoffTools(posts[0]), ALL_TOOLS)
})
