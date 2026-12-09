import fs from 'node:fs'
import path from 'node:path'

export const MARK_START = '<!-- leftoff:start -->'
export const MARK_END = '<!-- leftoff:end -->'

const HASH_START = '# leftoff:start'
const HASH_END = '# leftoff:end'

function skip(message) {
  const error = new Error(message)
  error.code = 'SKIP'
  throw error
}

export function parseJsonc(text) {
  let out = ''
  let i = 0
  let inString = false
  let escaped = false
  while (i < text.length) {
    const char = text[i]
    const next = text[i + 1]
    if (inString) {
      out += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      i += 1
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      i += 1
      continue
    }
    if (char === '/' && next === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    if (char === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i = Math.min(text.length, i + 2)
      continue
    }
    out += char
    i += 1
  }
  const withoutTrailing = out.replace(/,\s*([}\]])/g, '$1')
  return JSON.parse(withoutTrailing)
}

export function matchNewlines(original, output) {
  const lf = output.replace(/\r\n/g, '\n')
  if (original && original.includes('\r\n')) return lf.replace(/\n/g, '\r\n')
  return lf
}

export function removeMarked(existing) {
  if (!existing || !String(existing).trim()) return ''
  const source = String(existing).replace(/\r\n/g, '\n')
  if (!/<!-- leftoff:start -->/.test(source)) return matchNewlines(existing, source.endsWith('\n') ? source : `${source}\n`)
  const stripped = source
    .replace(/[ \t]*<!-- leftoff:start -->[\s\S]*?<!-- leftoff:end -->[ \t]*\n?/, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
  if (!stripped) return ''
  return matchNewlines(existing, `${stripped}\n`)
}

export function mergeMarked(existing, inner) {
  const block = `${MARK_START}\n${String(inner).trim()}\n${MARK_END}`
  if (!existing || !String(existing).trim()) return `${block}\n`
  const source = String(existing).replace(/\r\n/g, '\n')
  const pattern = /<!-- leftoff:start -->[\s\S]*?<!-- leftoff:end -->/
  if (pattern.test(source)) return matchNewlines(existing, source.replace(pattern, block))
  return matchNewlines(existing, `${source.replace(/\s*$/, '')}\n\n${block}\n`)
}

export function mergeHashBlock(existing, inner) {
  const block = `${HASH_START}\n${String(inner).trim()}\n${HASH_END}`
  if (!existing || !String(existing).trim()) return `${block}\n`
  const source = String(existing).replace(/\r\n/g, '\n')
  const pattern = /# leftoff:start\n[\s\S]*?# leftoff:end/
  if (pattern.test(source)) return matchNewlines(existing, source.replace(pattern, block))
  return matchNewlines(existing, `${source.replace(/\s*$/, '')}\n\n${block}\n`)
}

export function backupOnce(file, contents) {
  const backup = `${file}.leftoff-backup`
  if (fs.existsSync(backup)) return null
  fs.writeFileSync(backup, contents)
  return backup
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function mergeJsonFile(file, mergeFn) {
  if (!fs.existsSync(file)) {
    let data
    try {
      data = mergeFn({})
    } catch (error) {
      if (error.code === 'SKIP') return { action: 'skipped', reason: error.message }
      throw error
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
    return { action: 'created', lossy: false }
  }

  const rawOriginal = fs.readFileSync(file, 'utf8')
  const raw = rawOriginal.replace(/^\uFEFF/, '')
  let parsed
  let lossy = false
  try {
    parsed = JSON.parse(raw)
  } catch {
    try {
      parsed = parseJsonc(raw)
      lossy = true
    } catch {
      return { action: 'skipped', reason: 'invalid JSON' }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { action: 'skipped', reason: 'JSON root is not an object' }
  }

  let merged
  try {
    merged = mergeFn(parsed)
  } catch (error) {
    if (error.code === 'SKIP') return { action: 'skipped', reason: error.message }
    throw error
  }
  if (sameJson(parsed, merged)) return { action: 'unchanged', lossy }

  // Keep the file as it was before Leftoff first touched it. Later runs leave that copy alone.
  const backup = backupOnce(file, rawOriginal)
  const pretty = matchNewlines(rawOriginal, `${JSON.stringify(merged, null, 2)}\n`)
  fs.writeFileSync(file, pretty)
  return { action: 'merged', lossy, backup }
}

function hookMode(handler, mode) {
  const args = Array.isArray(handler?.args) ? handler.args.map(String) : []
  if (args.some((arg) => arg.includes('leftoff-hook')) && args.includes(mode)) return true
  if (typeof handler?.command === 'string' && handler.command.includes('leftoff-hook') && handler.command.includes(mode)) {
    return true
  }
  return false
}

const CLAUDE_HOOKS = [
  {
    event: 'SessionStart',
    matcher: 'startup|resume|clear|compact|fork',
    mode: 'session-start',
    timeout: 15,
    statusMessage: 'Loading project memory',
  },
  {
    event: 'Stop',
    matcher: '',
    mode: 'stop',
    timeout: 15,
    statusMessage: 'Checking project memory',
  },
  {
    event: 'PreCompact',
    matcher: 'manual|auto',
    mode: 'precompact',
    timeout: 10,
    statusMessage: 'Checking project memory',
  },
]

export function mergeClaudeHooks(settings) {
  if (settings.hooks != null && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    skip('hooks is not an object')
  }
  const next = structuredClone(settings)
  next.hooks ??= {}
  for (const spec of CLAUDE_HOOKS) {
    const groups = Array.isArray(next.hooks[spec.event]) ? next.hooks[spec.event] : []
    next.hooks[spec.event] = groups
    const exists = groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((handler) => hookMode(handler, spec.mode)))
    if (exists) continue
    const handler = {
      type: 'command',
      command: 'node',
      args: ['${CLAUDE_PROJECT_DIR}/.handoff/hooks/leftoff-hook.mjs', spec.mode],
      timeout: spec.timeout,
      statusMessage: spec.statusMessage,
    }
    const group = { hooks: [handler] }
    if (spec.matcher) group.matcher = spec.matcher
    groups.push(group)
  }
  return next
}

const CURSOR_HOOKS = [
  ['sessionStart', 'session-start', { timeout: 15 }],
  ['stop', 'stop', { timeout: 15, loop_limit: 1 }],
  ['preCompact', 'precompact', { timeout: 10 }],
]

export function mergeCodexHooks(settings) {
  if (settings.hooks != null && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    skip('hooks is not an object')
  }
  const next = structuredClone(settings)
  const commandFor = (mode) => `node "$(git rev-parse --show-toplevel)/.handoff/hooks/leftoff-hook.mjs" ${mode} codex`
  const specs = [
    { event: 'SessionStart', matcher: 'startup|resume|clear|compact|fork', mode: 'session-start', timeout: 15, statusMessage: 'Loading project memory', additionalContextLimit: 4000 },
    { event: 'PreCompact', matcher: 'manual|auto', mode: 'precompact', timeout: 10, statusMessage: 'Checking project memory' },
    { event: 'Stop', matcher: '', mode: 'stop', timeout: 15, statusMessage: 'Checking project memory' },
  ]
  next.hooks ??= {}
  for (const spec of specs) {
    const groups = Array.isArray(next.hooks[spec.event]) ? next.hooks[spec.event] : []
    next.hooks[spec.event] = groups
    const exists = groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((handler) => hookMode(handler, spec.mode)))
    if (exists) continue
    const handler = {
      type: 'command',
      command: commandFor(spec.mode),
      timeout: spec.timeout,
      statusMessage: spec.statusMessage,
    }
    if (spec.additionalContextLimit) handler.additionalContextLimit = spec.additionalContextLimit
    const group = { hooks: [handler] }
    if (spec.matcher) group.matcher = spec.matcher
    groups.push(group)
  }
  return next
}

export function mergeCursorHooks(settings) {
  if (settings.hooks != null && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    skip('hooks is not an object')
  }
  const next = structuredClone(settings)
  if (next.version == null) next.version = 1
  next.hooks ??= {}
  for (const [event, mode, extra] of CURSOR_HOOKS) {
    const list = Array.isArray(next.hooks[event]) ? next.hooks[event] : []
    next.hooks[event] = list
    const command = `node .handoff/hooks/leftoff-hook.mjs ${mode}`
    const index = list.findIndex((hook) => hookMode(hook, mode))
    if (index === -1) list.push({ command, ...extra })
    else list[index] = { ...list[index], command, ...extra }
  }
  return next
}

// Devin Desktop (formerly Windsurf) and Devin CLI: .devin/hooks.v1.json holds the event map at the
// top level, with no "hooks" wrapper. SessionStart can add context; Stop can ask for one more turn.
const DEVIN_HOOKS = [
  ['SessionStart', 'session-start', 15],
  ['Stop', 'stop', 15],
]

export function mergeDevinHooks(settings) {
  for (const [event] of DEVIN_HOOKS) {
    if (settings[event] != null && !Array.isArray(settings[event])) skip(`${event} is not a list`)
  }
  const next = structuredClone(settings)
  for (const [event, mode, timeout] of DEVIN_HOOKS) {
    const groups = Array.isArray(next[event]) ? next[event] : []
    next[event] = groups
    const exists = groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((handler) => hookMode(handler, mode)))
    if (exists) continue
    groups.push({
      matcher: '',
      hooks: [{ type: 'command', command: `node .handoff/hooks/leftoff-hook.mjs ${mode} devin`, timeout }],
    })
  }
  return next
}
