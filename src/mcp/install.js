// Project MCP config for Claude Code, Cursor, and Codex. Never writes a home-directory file.
import fs from 'node:fs'
import path from 'node:path'
import { agentsSection } from '../lib/copy.js'
import { mergeHashBlock, mergeMarked } from '../lib/merge.js'

export const MCP_ARGS = ['.handoff/leftoff.mjs', 'mcp']

export const CLAUDE_MCP = {
  command: 'node',
  args: MCP_ARGS,
}

export const CURSOR_MCP = {
  type: 'stdio',
  command: 'node',
  args: MCP_ARGS,
}

export const CODEX_TABLE = `[mcp_servers.leftoff]
command = "node"
args = [".handoff/leftoff.mjs", "mcp"]`

export const CODEX_GLOBAL_NOTE = `Codex reads .codex/config.toml only after you trust the project. Leftoff does not edit ~/.codex/config.toml. To enable Leftoff in every project, add this there yourself:

${CODEX_TABLE}`

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

function mergeServer(file, entry) {
  let data = {}
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8')
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { action: 'skipped', reason: 'JSON root is not an object' }
      }
      data = parsed
    } catch {
      return { action: 'skipped', reason: 'invalid JSON' }
    }
  }
  const servers = data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers)
    ? data.mcpServers
    : {}
  const previous = JSON.stringify(servers.leftoff)
  const next = JSON.stringify(entry)
  if (previous === next && fs.existsSync(file)) return { action: 'unchanged' }
  data.mcpServers = { ...servers, leftoff: entry }
  writeJson(file, data)
  return { action: fs.existsSync(file) ? 'merged' : 'created' }
}

export function mcpAlreadyInstalled(root) {
  return ['.mcp.json', path.join('.cursor', 'mcp.json'), path.join('.codex', 'config.toml')].some((rel) => {
    const file = path.join(root, rel)
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('leftoff')
  })
}

export function installMcp(root) {
  const notes = []
  const claude = mergeServer(path.join(root, '.mcp.json'), CLAUDE_MCP)
  notes.push({ file: '.mcp.json', ...claude })
  const cursor = mergeServer(path.join(root, '.cursor', 'mcp.json'), CURSOR_MCP)
  notes.push({ file: '.cursor/mcp.json', ...cursor })
  const codexFile = path.join(root, '.codex', 'config.toml')
  const current = fs.existsSync(codexFile) ? fs.readFileSync(codexFile, 'utf8') : ''
  const next = mergeHashBlock(current, CODEX_TABLE)
  if (!current) {
    fs.mkdirSync(path.dirname(codexFile), { recursive: true })
    fs.writeFileSync(codexFile, next.endsWith('\n') ? next : `${next}\n`)
    notes.push({ file: '.codex/config.toml', action: 'created' })
  } else if (current !== next) {
    fs.writeFileSync(codexFile, next.endsWith('\n') ? next : `${next}\n`)
    notes.push({ file: '.codex/config.toml', action: 'merged' })
  } else {
    notes.push({ file: '.codex/config.toml', action: 'unchanged' })
  }
  const agents = path.join(root, 'AGENTS.md')
  const agentsCurrent = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : ''
  const agentsNext = mergeMarked(agentsCurrent, agentsSection(true))
  if (!agentsCurrent) {
    fs.writeFileSync(agents, agentsNext.endsWith('\n') ? agentsNext : `${agentsNext}\n`)
  } else if (agentsCurrent !== agentsNext) {
    fs.writeFileSync(agents, agentsNext.endsWith('\n') ? agentsNext : `${agentsNext}\n`)
  }
  return notes
}
