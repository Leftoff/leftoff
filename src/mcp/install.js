// Project MCP config for Claude Code, Cursor, Codex, and Windsurf (Devin Desktop).
// Never writes a home-directory file. Backs up a file once before changing it.
import fs from 'node:fs'
import path from 'node:path'
import { agentsSection } from '../lib/copy.js'
import { backupOnce, mergeHashBlock, mergeMarked } from '../lib/merge.js'

export const MCP_ARGS = ['.handoff/leftoff.mjs', 'mcp']

// Codex starts MCP servers in the session folder, which can be a subfolder of the repo, so a
// relative .handoff path would miss. This one-liner walks up to the repo's .handoff/leftoff.mjs.
// No shell, so it works the same on Windows. Double quotes only, so it fits a TOML literal string.
export const MCP_LAUNCHER = 'const p=require("path"),f=require("fs");let d=process.cwd();for(;;){const t=p.join(d,".handoff","leftoff.mjs");if(f.existsSync(t)){process.argv=[process.argv[0],t,"mcp"];import(require("url").pathToFileURL(t).href);break}const u=p.dirname(d);if(u===d){console.error("Leftoff: no .handoff/leftoff.mjs in "+process.cwd()+" or a folder above it. Run npx leftoff-ai init in the repo.");process.exit(1)}d=u}'

export const CLAUDE_MCP = {
  command: 'node',
  args: MCP_ARGS,
}

export const CURSOR_MCP = {
  type: 'stdio',
  command: 'node',
  args: MCP_ARGS,
}

// .devin/mcp_config.json uses the same mcpServers shape as Claude Code. The launcher keeps it
// working when the agent starts in a subfolder.
export const DEVIN_MCP = {
  command: 'node',
  args: ['-e', MCP_LAUNCHER],
}

export const CODEX_TABLE = `[mcp_servers.leftoff]
command = "node"
args = ["-e", '${MCP_LAUNCHER}']`

export const CODEX_GLOBAL_NOTE = `Codex reads .codex/config.toml only after you trust the project. Leftoff does not edit ~/.codex/config.toml. To enable Leftoff in every project, add this there yourself:

${CODEX_TABLE}`

export const WINDSURF_LEGACY_NOTE = 'Older Windsurf builds (before the Devin Desktop rename) read MCP servers only from ~/.codeium/windsurf/mcp_config.json. Leftoff does not edit that file. Devin Desktop reads .devin/mcp_config.json in this repo, so updating Windsurf is the simplest fix.'

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`)
}

function mergeServer(root, file, entry) {
  const name = rel(root, file)
  let data = {}
  let raw = ''
  const existed = fs.existsSync(file)
  if (existed) {
    raw = fs.readFileSync(file, 'utf8')
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { action: 'skipped', reason: 'its top level is not a JSON object', fix: `Make ${name} start with { and end with }, or delete it, then run this again.` }
        }
        data = parsed
      } catch {
        return { action: 'skipped', reason: 'it is invalid JSON', fix: `Fix the JSON in ${name} (a missing comma or quote is the usual cause), or delete it, then run this again.` }
      }
    }
  }
  if (data.mcpServers != null && (typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers))) {
    return { action: 'skipped', reason: 'its mcpServers value is not an object', fix: `Make mcpServers in ${name} an object of named servers, then run this again.` }
  }
  const servers = data.mcpServers || {}
  if (JSON.stringify(servers.leftoff) === JSON.stringify(entry)) return { action: 'unchanged' }
  data.mcpServers = { ...servers, leftoff: entry }
  const hadText = existed && Boolean(raw.trim())
  const backup = hadText ? backupOnce(file, raw) : null
  writeText(file, `${JSON.stringify(data, null, 2)}\n`)
  return { action: hadText ? 'merged' : 'created', backup }
}

// A [mcp_servers.leftoff] table outside Leftoff's marked block would be a duplicate TOML table,
// which stops Codex from loading the file at all. Leave that file alone and say why.
export function mergeCodexConfig(root) {
  const file = path.join(root, '.codex', 'config.toml')
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const outside = current.replace(/# leftoff:start\r?\n[\s\S]*?# leftoff:end/, '')
  if (/^\s*\[\s*mcp_servers\s*\.\s*(leftoff|"leftoff")\s*\]/m.test(outside)) {
    return {
      action: 'skipped',
      reason: 'it already has its own [mcp_servers.leftoff] table',
      fix: 'Delete that table from .codex/config.toml and run this again, or keep yours. Leftoff will not add a second copy, because Codex refuses a file with duplicate tables.',
    }
  }
  const next = mergeHashBlock(current, CODEX_TABLE)
  if (!current) {
    writeText(file, next)
    return { action: 'created' }
  }
  if (current === next) return { action: 'unchanged' }
  const backup = backupOnce(file, current)
  writeText(file, next)
  return { action: 'merged', backup }
}

export function mcpAlreadyInstalled(root) {
  return ['.mcp.json', path.join('.cursor', 'mcp.json'), path.join('.codex', 'config.toml'), path.join('.devin', 'mcp_config.json')].some((relPath) => {
    const file = path.join(root, relPath)
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('leftoff')
  })
}

// options.tools picks which tools to register. The default is the three Leftoff has always written.
export function installMcp(root, options = {}) {
  const tools = options.tools || ['claude', 'cursor', 'codex']
  const notes = []
  const add = (file, result) => {
    notes.push({ file, ...result })
    if (result.backup) notes.push({ file: rel(root, result.backup), action: 'backup' })
  }
  if (tools.includes('claude')) add('.mcp.json', mergeServer(root, path.join(root, '.mcp.json'), CLAUDE_MCP))
  if (tools.includes('cursor')) add('.cursor/mcp.json', mergeServer(root, path.join(root, '.cursor', 'mcp.json'), CURSOR_MCP))
  if (tools.includes('codex')) add('.codex/config.toml', mergeCodexConfig(root))
  if (tools.includes('windsurf')) add('.devin/mcp_config.json', mergeServer(root, path.join(root, '.devin', 'mcp_config.json'), DEVIN_MCP))
  const agents = path.join(root, 'AGENTS.md')
  const agentsCurrent = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : ''
  const agentsNext = mergeMarked(agentsCurrent, agentsSection(true))
  if (agentsCurrent !== agentsNext) writeText(agents, agentsNext)
  return notes
}

export function formatMcpNotes(notes) {
  return notes.map((note) => note.action === 'skipped'
    ? `skipped  ${note.file}: left alone because ${note.reason}. ${note.fix}`
    : `${note.action.padEnd(9)} ${note.file}`)
}
