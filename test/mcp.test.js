import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { saveLicense, setAutoSync } from '../src/hook/pro.js'
import {
  createMcpReader,
  encodeMcp,
  findProjectRoot,
  handleMcp,
  readHandoff,
  saveDecision,
  saveHandoff,
  statusText,
} from '../src/hook/mcp.js'
import { issueDevLicense } from '../src/lib/pro-core.js'
import { CLAUDE_MCP, CODEX_GLOBAL_NOTE, CODEX_TABLE, CURSOR_MCP } from '../src/mcp/install.js'
import { MCP_HINT } from '../src/hook/tips.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const bin = fileURLToPath(new URL('../bin/leftoff.js', import.meta.url))

function frame(message) {
  return encodeMcp(message, 'header')
}

test('each MCP tool reads and writes the handoff, and Pro sync stays quiet when offline', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const saved = await saveHandoff(dir, {
      now: ['Ship the server'],
      did: 'Added the MCP server',
      next: ['Write the docs'],
      files: ['src/hook/mcp.js'],
    })
    assert.match(saved, /SESSIONS\.md/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8'), /Ship the server/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8'), /Added the MCP server/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8'), /Write the docs/)
    const read = await readHandoff(dir)
    assert.match(read, /Ship the server/)
    const decision = await saveDecision(dir, { decision: 'Keep the server dependency free', why: 'The package stays small' })
    assert.match(decision, /DECISIONS\.md/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'DECISIONS.md'), 'utf8'), /dependency free/)
    const status = statusText(dir)
    assert.match(status, /Overall/)
    assert.match(status, /https:\/\/leftoffai\.com\/#pro/)

    saveLicense(dir, issueDevLicense('mcp-secret'))
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      throw new Error('offline')
    }
    const again = await readHandoff(dir, { fetchImpl })
    assert.match(again, /Ship the server/)
    assert.equal(calls, 1)
    assert.doesNotMatch(statusText(dir), /leftoffai\.com\/#pro/)
    setAutoSync(dir, false)
    await saveHandoff(dir, { did: 'Local only' }, { fetchImpl })
    assert.equal(calls, 1)
  } finally {
    remove(dir)
  }
})

test('stdio MCP initialize, tools/list, and tools/call', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const child = spawn(process.execPath, [bin, 'mcp'], { cwd: dir })
    const reader = createMcpReader()
    const pending = new Map()
    child.stdout.on('data', (chunk) => {
      for (const item of reader.push(chunk)) {
        const id = item.message.id
        const wait = pending.get(id)
        if (wait) {
          pending.delete(id)
          wait(item)
        }
      }
    })
    const call = (message) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${message.id}`)), 5000)
      pending.set(message.id, (item) => {
        clearTimeout(timer)
        resolve(item)
      })
      child.stdin.write(frame(message))
    })
    const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
    assert.equal(init.framing, 'header')
    assert.equal(init.message.result.serverInfo.name, 'leftoff')
    assert.equal(init.message.result.serverInfo.version, JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
    child.stdin.write(encodeMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'header'))
    const list = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const names = list.message.result.tools.map((tool) => tool.name)
    assert.deepEqual(names, ['leftoff_read', 'leftoff_save', 'leftoff_decision', 'leftoff_status', 'leftoff_brief', 'leftoff_search'])
    const save = await call({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'leftoff_save', arguments: { did: 'Stdio round trip', next: ['Call read'] } },
    })
    assert.equal(save.message.result.isError, false)
    assert.match(save.message.result.content[0].text, /SESSIONS\.md/)
    const read = await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'leftoff_read', arguments: {} } })
    assert.match(read.message.result.content[0].text, /Stdio round trip/)
    const line = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('line ping timed out')), 5000)
      pending.set(5, (item) => {
        clearTimeout(timer)
        resolve(item)
      })
      child.stdin.write(encodeMcp({ jsonrpc: '2.0', id: 5, method: 'ping' }, 'line'))
    })
    assert.equal(line.framing, 'line')
    assert.deepEqual(line.message.result, {})
    child.stdin.end()
    await new Promise((resolve) => child.on('close', resolve))
    assert.equal(findProjectRoot(dir), path.resolve(dir))
  } finally {
    remove(dir)
  }
})

test('init --mcp writes the three client configs and mentions the tools in AGENTS.md', async () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, '.mcp.json'), `${JSON.stringify({ mcpServers: { other: { command: 'echo' } } })}\n`)
    const first = await run(dir, ['init', '--mcp'], { isTTY: true, env: {} })
    assert.equal(first.code, 0, first.err)
    assert.match(first.out, /Codex reads \.codex\/config\.toml/)
    const claude = JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'))
    assert.equal(claude.mcpServers.other.command, 'echo')
    assert.deepEqual(claude.mcpServers.leftoff, CLAUDE_MCP)
    const cursor = JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'mcp.json'), 'utf8'))
    assert.deepEqual(cursor.mcpServers.leftoff, CURSOR_MCP)
    const codex = fs.readFileSync(path.join(dir, '.codex', 'config.toml'), 'utf8')
    assert.match(codex, /# leftoff:start/)
    assert.match(codex, /\[mcp_servers\.leftoff\]/)
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /leftoff_read/)
    assert.match(CODEX_GLOBAL_NOTE, /~\/\.codex\/config\.toml/)
    assert.match(CODEX_TABLE, /leftoff\.mjs/)
    const status = await run(dir, ['status'])
    assert.match(status.out, /ok\s+\.mcp\.json/)
    assert.match(status.out, /ok\s+\.cursor\/mcp\.json/)
    assert.match(status.out, /ok\s+\.codex\/config\.toml/)

    const plain = tempDir()
    const once = await run(plain, ['init'], { isTTY: true, env: {} })
    assert.match(once.out, new RegExp(MCP_HINT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    const twice = await run(plain, ['init'], { isTTY: true, env: {} })
    assert.equal(twice.out.includes('init --mcp'), false)
    const off = await run(plain, ['status'])
    assert.match(off.out, /off\s+\.mcp\.json/)
    remove(plain)
  } finally {
    remove(dir)
  }
})
