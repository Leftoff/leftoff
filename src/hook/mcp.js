// LEFTOFF_MANAGED — stdio MCP for the local handoff. No extra dependencies.
// Speaks both Content-Length frames (Claude Code, Cursor, the official SDK)
// and one JSON object per line. Responses use the same framing as the request.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { applySave, briefReport, formatSearch, formatStatus, inspectMemory, isInitialized, renderContext, searchNotes } from './engine.js'
import { KEY_MISMATCH_MESSAGE } from '../lib/sync-key.js'
import { autoSyncEnabled, loadLicense, pullSync, pushSync } from './pro.js'

export const AUTO_SYNC_TIMEOUT_MS = 1500

// `npx leftoff-ai init` writes the package version here when it copies this file into .handoff/hooks.
const BUNDLED_VERSION = '0.0.0-dev'

function resolveServerVersion() {
  // Run from the npm package, read the version from its package.json.
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    if (pkg?.name === 'leftoff-ai' && typeof pkg.version === 'string' && pkg.version) return pkg.version
  } catch {
    // Copied into a project: fall back to the version stamped at init.
  }
  return BUNDLED_VERSION
}

export const SERVER_VERSION = resolveServerVersion()
export const PRO_STATUS_NOTE = 'Pro syncs these notes across machines. https://leftoffai.com/#pro'

const TOOLS = [
  {
    name: 'leftoff_read',
    description: 'Read the handoff. NEXT.md first, then brief, decisions, and recent sessions.',
    annotations: { title: 'Read handoff', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'leftoff_save',
    description: 'Write the handoff. now replaces the Now list. did, next, and files record the session.',
    annotations: { title: 'Save handoff', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        now: { type: 'array', items: { type: 'string' }, description: 'Replaces the Now list.' },
        did: { type: 'string', description: 'What this session did.' },
        next: { type: 'array', items: { type: 'string' }, description: 'Next steps stored on the session entry.' },
        files: { type: 'array', items: { type: 'string' } },
        decision: { type: 'string' },
        why: { type: 'string' },
        rejected: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'leftoff_decision',
    description: 'Append one decision.',
    annotations: { title: 'Record decision', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        decision: { type: 'string' },
        why: { type: 'string' },
        rejected: { type: 'string' },
      },
      required: ['decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'leftoff_status',
    description: 'How fresh the handoff files are, including drift from the repo.',
    annotations: { title: 'Handoff freshness', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'leftoff_brief',
    description: 'Compact handoff for the next tool: goal, decisions, ruled out, next, files, and git changes.',
    annotations: { title: 'Handoff brief', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'leftoff_search',
    description: 'Search notes, the archive, and commits that touched them.',
    annotations: { title: 'Search notes', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
]

function clipList(value, max = 12) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list.map((item) => String(item).replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, max)
}

export function findProjectRoot(start = process.cwd()) {
  const cwd = path.resolve(start)
  let gitRoot = ''
  try {
    gitRoot = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    gitRoot = ''
  }
  if (gitRoot && fs.existsSync(path.join(gitRoot, '.handoff', 'NEXT.md'))) return gitRoot
  if (fs.existsSync(path.join(cwd, '.handoff', 'NEXT.md'))) return cwd
  return gitRoot || cwd
}

function loggedIn(root) {
  try {
    return Boolean(loadLicense(root))
  } catch {
    return false
  }
}

let mcpKeyWarned = false

async function syncQuiet(root, mode, options = {}) {
  if (!autoSyncEnabled(root) || !loggedIn(root)) return ''
  try {
    const syncOptions = {
      timeout: AUTO_SYNC_TIMEOUT_MS,
      pushMerges: true,
      fetchImpl: options.fetchImpl,
      endpoint: options.endpoint,
    }
    if (mode === 'pull') await pullSync(root, syncOptions)
    else await pushSync(root, syncOptions)
  } catch (error) {
    if (error?.code === 'KEY_MISMATCH') {
      if (mcpKeyWarned) return ''
      mcpKeyWarned = true
      return KEY_MISMATCH_MESSAGE
    }
    // Offline or slow. The tool still uses the files on disk.
  }
  return ''
}

export async function readHandoff(root, options = {}) {
  const warning = await syncQuiet(root, 'pull', options)
  if (!isInitialized(root)) {
    const error = new Error('No project memory here. Run `npx leftoff-ai init` first.')
    error.code = 'NOT_INIT'
    throw error
  }
  const body = renderContext(root)
  return warning ? `${warning}\n\n${body}` : body
}

export async function saveHandoff(root, input = {}, options = {}) {
  const now = clipList(input.now)
  const next = clipList(input.next)
  const result = applySave(root, {
    did: typeof input.did === 'string' ? input.did.slice(0, 500) : '',
    title: typeof input.title === 'string' ? input.title.slice(0, 120) : '',
    plan: now.length ? now : undefined,
    next,
    sessionNext: now.length ? next : undefined,
    files: clipList(input.files, 20),
    decision: typeof input.decision === 'string' ? input.decision.slice(0, 300) : '',
    why: typeof input.why === 'string' ? input.why.slice(0, 300) : '',
    rejected: typeof input.rejected === 'string' ? input.rejected.slice(0, 300) : '',
  })
  const warning = await syncQuiet(root, 'push', options)
  const notes = result.notes.join('\n')
  return warning ? `${warning}\n\n${notes}` : notes
}

export async function saveDecision(root, input = {}, options = {}) {
  const result = applySave(root, {
    decision: String(input.decision || '').slice(0, 300),
    why: typeof input.why === 'string' ? input.why.slice(0, 300) : '',
    rejected: typeof input.rejected === 'string' ? input.rejected.slice(0, 300) : '',
  })
  const warning = await syncQuiet(root, 'push', options)
  const notes = result.notes.join('\n')
  return warning ? `${warning}\n\n${notes}` : notes
}

export function statusText(root) {
  const report = inspectMemory(root)
  const body = formatStatus(report).trimEnd()
  if (!report.initialized || loggedIn(root)) return body
  return `${body}\n${PRO_STATUS_NOTE}`
}

function toolResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError }
}

export async function handleMcp(root, message) {
  if (!message || message.jsonrpc !== '2.0') return null
  const id = message.id
  const notify = id === undefined || id === null
  const fail = (code, text) => (notify ? null : { jsonrpc: '2.0', id, error: { code, message: text } })
  try {
    if (message.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: message.params?.protocolVersion || '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'leftoff', version: SERVER_VERSION },
        },
      }
    }
    if (message.method === 'notifications/initialized' || message.method === 'initialized') return null
    if (message.method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (message.method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    if (message.method === 'tools/call') {
      const name = message.params?.name
      const args = message.params?.arguments || {}
      let text = ''
      if (name === 'leftoff_read') text = await readHandoff(root)
      else if (name === 'leftoff_save') text = await saveHandoff(root, args)
      else if (name === 'leftoff_decision') text = await saveDecision(root, args)
      else if (name === 'leftoff_status') text = statusText(root)
      else if (name === 'leftoff_brief') text = briefReport(root).text.trimEnd()
      else if (name === 'leftoff_search') text = formatSearch(searchNotes(root, String(args.query || ''))).trimEnd()
      else return fail(-32602, `Unknown tool ${name}`)
      return { jsonrpc: '2.0', id, result: toolResult(text) }
    }
    if (notify) return null
    return fail(-32601, `Unknown method ${message.method}`)
  } catch (error) {
    return { jsonrpc: '2.0', id, result: toolResult(error.message || 'Leftoff tool failed.', true) }
  }
}

export async function readSaveStdin(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  if (text.startsWith('{')) {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed
  }
  return { did: text }
}

export function encodeMcp(message, framing) {
  const json = JSON.stringify(message)
  if (framing === 'line') return Buffer.from(`${json}\n`, 'utf8')
  const body = Buffer.from(json, 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'), body])
}

export function createMcpReader() {
  let buf = Buffer.alloc(0)
  return {
    push(chunk) {
      buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      const found = []
      while (buf.length) {
        if (buf[0] === 123) {
          const nl = buf.indexOf(10)
          if (nl === -1) break
          const line = buf.slice(0, nl).toString('utf8').trim()
          buf = buf.slice(nl + 1)
          if (line) found.push({ framing: 'line', message: JSON.parse(line) })
          continue
        }
        const sep = buf.indexOf('\r\n\r\n')
        if (sep === -1) break
        const header = buf.slice(0, sep).toString('utf8')
        const match = header.match(/Content-Length:\s*(\d+)/i)
        if (!match) {
          buf = buf.slice(sep + 4)
          continue
        }
        const length = Number(match[1])
        const start = sep + 4
        if (buf.length < start + length) break
        const body = buf.slice(start, start + length).toString('utf8')
        buf = buf.slice(start + length)
        found.push({ framing: 'header', message: JSON.parse(body) })
      }
      return found
    },
  }
}

export async function runMcp(root = findProjectRoot()) {
  const reader = createMcpReader()
  const write = (payload) => {
    process.stdout.write(encodeMcp(payload.message, payload.framing))
  }
  process.stdin.on('data', async (chunk) => {
    let batch = []
    try {
      batch = reader.push(chunk)
    } catch {
      return
    }
    for (const item of batch) {
      const response = await handleMcp(root, item.message)
      if (response) write({ message: response, framing: item.framing })
    }
  })
  return new Promise((resolve) => {
    process.stdin.on('end', () => resolve(0))
  })
}
