// LEFTOFF_MANAGED — rewritten by `npx leftoff-ai init`. Limits live in .handoff/config.json.

export const LOCAL_CMD = 'node .handoff/leftoff.mjs'
export const INIT_CMD = 'npx leftoff-ai'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { buildDigest, decideDelivery, digestGateFromFlags } from '../lib/digest.js'
import { BRIEF_LIMIT, STALE_LINE, buildBrief, collectFacts, driftWarnings } from '../lib/local-tools.js'
import { appendPlan, refreshNext } from '../lib/next-log.js'
import { formatSearch, searchNotes } from '../lib/search.js'
import { applyExport, applyImport, planExport, planImport } from '../lib/transfer.js'

export const DEFAULT_CONFIG = {
  sessionLimit: 8,
  decisionLimit: 15,
  contextBudget: 8000,
  stopNudge: true,
  compactNudge: true,
  autoSync: true,
  autoCapture: true,
  staleAfterCommits: 5,
  staleAfterDays: 7,
}

export const BUDGETS = {
  briefLines: 100,
  nextLines: 40,
}

export const TEMPLATES = {
  brief: `# Project brief

Keep this under 100 lines. What the next session needs so it does not re-read the repo. No code samples.

<!-- leftoff:template -->

## What this is

(Fill in on the first session. One paragraph.)

## Stack

- (fill in)

## Layout

- (fill in)

## Conventions

- (fill in)

## Run

- (fill in)
`,
  decisions: `# Decisions

Newest first. Keep 15 full entries. Add one only when a choice would be costly to reverse. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Decision, Why, Rejected.

<!-- leftoff:template -->
`,
  sessions: `# Sessions

Newest first. Keep 8 full entries. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Did, Next, Files. No code, logs, or diffs. Older entries are summarized into \`.handoff/archive/\`.

<!-- leftoff:template -->
`,
  next: `# Next

Current plan only. Replace the Now list when it changes. Do not keep history here.

<!-- leftoff:template -->

## Now

- (nothing yet)

## Blocked

- (nothing)

## Don't redo

- (nothing)
`,
}

const CODEX_COMPACT_MESSAGE = 'Leftoff: project files changed and .handoff is stale. Ask the agent to update .handoff/NEXT.md so the next session has it.'

const STOP_REASON = `Project files changed and .handoff was not updated this session. Update the memory, then stop:
- .handoff/NEXT.md: replace Now with the current next steps
- .handoff/SESSIONS.md: one short entry at the top if a task finished (heading starts with YYYY-MM-DD HH:mm)
- .handoff/DECISIONS.md: only if a costly decision was made
Keep each note to a few lines. Do not paste code. If nothing durable changed, say the memory is current and stop.`

const COMPACT_REASON = `Context is about to be compacted and .handoff does not include this session's work. Update .handoff/NEXT.md (and SESSIONS.md if a task finished) before compaction, in a few lines, with no code. Then stop so compaction can continue.`

export function memoryPaths(root) {
  return {
    brief: path.join(root, '.handoff', 'BRIEF.md'),
    decisions: path.join(root, '.handoff', 'DECISIONS.md'),
    sessions: path.join(root, '.handoff', 'SESSIONS.md'),
    next: path.join(root, '.handoff', 'NEXT.md'),
  }
}

export function isInitialized(root) {
  return fs.existsSync(memoryPaths(root).next)
}

function normalize(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\s*$/, '')
}

export function isUntouched(text, template) {
  return normalize(text) === normalize(template)
}

export function formatStamp(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

export function splitEntries(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const start = lines.findIndex((line) => /^## \d{4}-\d{2}-\d{2}\b/.test(line))
  if (start === -1) return { header: lines.join('\n'), entries: [] }
  const header = lines.slice(0, start).join('\n').trimEnd()
  const entries = []
  let current = []
  for (const line of lines.slice(start)) {
    if (/^## \d{4}-\d{2}-\d{2}\b/.test(line) && current.length) {
      entries.push(current.join('\n').trim())
      current = [line]
    } else {
      current.push(line)
    }
  }
  if (current.length) {
    const text = current.join('\n').trim()
    if (text.startsWith('## ')) entries.push(text)
  }
  return { header, entries }
}

function entryTime(entry) {
  const match = entry.match(/^##\s+(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!match) return 0
  const stamp = Date.parse(`${match[1]}T${match[2] || '00'}:${match[3] || '00'}:00Z`)
  return Number.isFinite(stamp) ? stamp : 0
}

function joinDoc(header, entries) {
  const top = String(header || '').trim()
  if (!entries.length) return `${top}\n`
  return `${top}\n\n${entries.join('\n\n')}\n`
}

function stripTemplate(header) {
  return String(header || '')
    .replace(/\n?<!-- leftoff:template -->\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function summarizeSession(entry) {
  const title = entry.split('\n')[0].replace(/^##\s*/, '').trim()
  const did = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Did:'))
  const rest = did ? did.replace(/^- Did:\s*/, '').trim() : ''
  const line = rest ? `${title} — ${rest}` : title
  return `- ${line}`.slice(0, 220)
}

// Archived decisions keep one line each, but the line keeps the reason and the
// rejected options too, so `search` can still find them after rotation.
const ARCHIVE_DECISION_MAX = 600

export function summarizeDecision(entry) {
  const lines = entry.split('\n').map((line) => line.trim())
  const title = lines[0].replace(/^##\s*/, '').trim()
  const field = (label) => {
    const found = lines.find((line) => line.startsWith(`- ${label}:`))
    return found ? found.slice(label.length + 3).replace(/\s+/g, ' ').trim() : ''
  }
  const decision = field('Decision')
  const why = field('Why')
  const rejected = field('Rejected')
  let line = decision ? `${title} — ${decision}` : title
  if (why) line += ` | Why: ${why}`
  if (rejected) line += ` | Rejected: ${rejected}`
  line = `- ${line}`
  if (line.length > ARCHIVE_DECISION_MAX) line = `${line.slice(0, ARCHIVE_DECISION_MAX - 1).trimEnd()}…`
  return line
}

function appendArchive(existing, title, lines) {
  const header = `# ${title}\n\nOne line each, oldest first. Not loaded into agent context.\n`
  const prior = String(existing || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.startsWith('- '))
  const added = lines.map((line) => (line.startsWith('- ') ? line : `- ${line}`))
  const capped = [...prior, ...added].slice(-200)
  return `${header}\n${capped.join('\n')}\n`
}

export function rotateDocument(markdown, { limit, summarize, archive = '', archiveTitle }) {
  const { header, entries } = splitEntries(markdown)
  const sorted = [...entries].sort((left, right) => entryTime(right) - entryTime(left))
  const orderChanged = sorted.some((entry, index) => entry !== entries[index])
  if (!orderChanged && sorted.length <= limit) {
    return { markdown, archive, changed: false, rotated: 0 }
  }
  const kept = sorted.slice(0, limit)
  const dropped = sorted.slice(limit)
  const nextMarkdown = joinDoc(stripTemplate(header), kept)
  const nextArchive = dropped.length
    ? appendArchive(archive, archiveTitle, [...dropped].reverse().map(summarize))
    : archive
  return { markdown: nextMarkdown, archive: nextArchive, changed: true, rotated: dropped.length }
}

export function replaceSection(markdown, heading, items) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const bullets = items.map((item) => {
    const text = String(item).trim()
    return text.startsWith('- ') ? text : `- ${text}`
  })
  const block = [heading, '', ...bullets]
  const index = lines.findIndex((line) => line.trim() === heading)
  let next
  if (index === -1) next = [...lines, '', ...block]
  else {
    let end = lines.length
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (lines[cursor].startsWith('## ')) {
        end = cursor
        break
      }
    }
    next = [...lines.slice(0, index), ...block, '', ...lines.slice(end)]
  }
  return `${next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '')}\n`
}

export function readConfig(root) {
  const config = { ...DEFAULT_CONFIG }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.handoff', 'config.json'), 'utf8'))
    for (const key of ['sessionLimit', 'decisionLimit', 'contextBudget']) {
      const value = Number(parsed[key])
      if (Number.isInteger(value) && value > 0 && value < 10000) config[key] = value
    }
    if (typeof parsed.stopNudge === 'boolean') config.stopNudge = parsed.stopNudge
    if (typeof parsed.compactNudge === 'boolean') config.compactNudge = parsed.compactNudge
    if (typeof parsed.autoSync === 'boolean') config.autoSync = parsed.autoSync
    if (typeof parsed.autoCapture === 'boolean') config.autoCapture = parsed.autoCapture
    for (const key of ['staleAfterCommits', 'staleAfterDays']) {
      const value = Number(parsed[key])
      if (Number.isInteger(value) && value > 0 && value < 10000) config[key] = value
    }
  } catch {
    // Missing or hand-edited config falls back to defaults.
  }
  return config
}

function readOrTemplate(file, template) {
  if (!fs.existsSync(file)) return template
  return fs.readFileSync(file, 'utf8')
}

function notInit() {
  const error = new Error(`No project memory here. Run \`${INIT_CMD} init\` first.`)
  error.code = 'NOT_INIT'
  throw error
}

function clipTitle(text) {
  const one = String(text || '').replace(/\s+/g, ' ').trim()
  if (!one) return 'Session'
  if (one.length <= 72) return one
  return `${one.slice(0, 71).trimEnd()}…`
}

function sessionEntry({ now, title, did, next, files }) {
  const lines = [`## ${formatStamp(now)} — ${clipTitle(title || did)}`, '', `- Did: ${String(did).trim()}`]
  if (next?.length) lines.push(`- Next: ${next.join('; ')}`)
  if (files?.length) lines.push(`- Files: ${files.join(', ')}`)
  return lines.join('\n')
}

function decisionEntry({ now, decision, why, rejected }) {
  const lines = [`## ${formatStamp(now)} — ${clipTitle(decision)}`, '', `- Decision: ${String(decision).trim()}`]
  if (why) lines.push(`- Why: ${String(why).trim()}`)
  if (rejected) lines.push(`- Rejected: ${String(rejected).trim()}`)
  return lines.join('\n')
}

function insertEntry(markdown, entry) {
  const { header, entries } = splitEntries(markdown)
  return joinDoc(stripTemplate(header), [entry, ...entries])
}

function writeRotated(file, archivePath, markdown, { limit, summarize, archiveTitle }) {
  const archive = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : ''
  const rotated = rotateDocument(markdown, { limit, summarize, archive, archiveTitle })
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (rotated.markdown !== current) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, rotated.markdown)
  }
  if (rotated.rotated && rotated.archive) {
    const archiveCurrent = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : ''
    if (rotated.archive !== archiveCurrent) {
      fs.mkdirSync(path.dirname(archivePath), { recursive: true })
      fs.writeFileSync(archivePath, rotated.archive)
    }
  }
  return rotated.rotated
}

export function tidyMemory(root) {
  if (!isInitialized(root)) notInit()
  const config = readConfig(root)
  const paths = memoryPaths(root)
  const notes = []
  const specs = [
    [paths.sessions, 'sessions.md', config.sessionLimit, summarizeSession, 'Archived sessions'],
    [paths.decisions, 'decisions.md', config.decisionLimit, summarizeDecision, 'Archived decisions'],
  ]
  for (const [file, archiveName, limit, summarize, title] of specs) {
    if (!fs.existsSync(file)) continue
    const before = fs.readFileSync(file, 'utf8')
    const rotated = writeRotated(file, path.join(root, '.handoff', 'archive', archiveName), before, {
      limit,
      summarize,
      archiveTitle: title,
    })
    if (rotated) notes.push(`rotated ${rotated} from ${path.basename(file)}`)
    else if (fs.readFileSync(file, 'utf8') !== before) notes.push(`reordered ${path.basename(file)}`)
  }
  return notes
}

export function applySave(root, opts = {}) {
  if (!isInitialized(root)) notInit()
  const now = opts.now instanceof Date ? opts.now : new Date()
  const did = typeof opts.did === 'string' ? opts.did.trim() : ''
  const decision = typeof opts.decision === 'string' ? opts.decision.trim() : ''
  const next = opts.next || []
  const plan = Array.isArray(opts.plan) && opts.plan.length ? opts.plan : next
  const sessionNext = Array.isArray(opts.sessionNext) ? opts.sessionNext : next
  const blocked = opts.blocked || []
  const dont = opts.dont || []
  const files = opts.files || []
  if (!did && !decision && !plan.length && !blocked.length && !dont.length) {
    const error = new Error('Pass --did, --next, or --decision.')
    error.code = 'USAGE'
    throw error
  }

  const config = readConfig(root)
  const paths = memoryPaths(root)
  const notes = []

  if (did) {
    const text = insertEntry(readOrTemplate(paths.sessions, TEMPLATES.sessions), sessionEntry({
      now,
      title: opts.title,
      did,
      next: sessionNext,
      files,
    }))
    const rotated = writeRotated(paths.sessions, path.join(root, '.handoff', 'archive', 'sessions.md'), text, {
      limit: config.sessionLimit,
      summarize: summarizeSession,
      archiveTitle: 'Archived sessions',
    })
    notes.push('saved .handoff/SESSIONS.md')
    if (rotated) notes.push(`rotated ${rotated} older session ${rotated === 1 ? 'entry' : 'entries'}`)
  }

  if (decision) {
    const text = insertEntry(readOrTemplate(paths.decisions, TEMPLATES.decisions), decisionEntry({
      now,
      decision,
      why: opts.why,
      rejected: opts.rejected,
    }))
    const rotated = writeRotated(paths.decisions, path.join(root, '.handoff', 'archive', 'decisions.md'), text, {
      limit: config.decisionLimit,
      summarize: summarizeDecision,
      archiveTitle: 'Archived decisions',
    })
    notes.push('saved .handoff/DECISIONS.md')
    if (rotated) notes.push(`rotated ${rotated} older decision ${rotated === 1 ? 'entry' : 'entries'}`)
  }

  if (plan.length || blocked.length || dont.length) {
    appendPlan(root, { now: plan, blocked, dont, at: now })
    notes.push('updated .handoff/NEXT.md')
  }

  return { notes }
}

function lineCount(text) {
  if (!text) return 0
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
}

function classify(mtime, now, untouched) {
  if (untouched) return 'untouched'
  const age = now.getTime() - mtime.getTime()
  if (age < 2 * 24 * 60 * 60 * 1000) return 'fresh'
  if (age < 14 * 24 * 60 * 60 * 1000) return 'aging'
  return 'stale'
}

function mcpWired(root, rel) {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) return false
  const text = fs.readFileSync(file, 'utf8')
  return text.includes('leftoff') && text.includes('mcp')
}

function fileContains(root, rel, needle) {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) return false
  return fs.readFileSync(file, 'utf8').includes(needle)
}

export function inspectMemory(root, now = new Date()) {
  try {
    refreshNext(root)
  } catch {
    // A broken plan file should not hide status.
  }
  const initialized = isInitialized(root)
  const config = readConfig(root)
  const specs = [
    ['NEXT.md', 'next', BUDGETS.nextLines, null],
    ['BRIEF.md', 'brief', BUDGETS.briefLines, null],
    ['DECISIONS.md', 'decisions', null, config.decisionLimit],
    ['SESSIONS.md', 'sessions', null, config.sessionLimit],
  ]
  const memory = specs.map(([name, key, lineBudget, entryLimit]) => {
    const file = path.join(root, '.handoff', name)
    if (!fs.existsSync(file)) {
      return { file: name, exists: false, state: 'missing', lines: 0, bytes: 0, entries: null, overBudget: false }
    }
    const text = fs.readFileSync(file, 'utf8')
    const stat = fs.statSync(file)
    const entries = entryLimit == null ? null : splitEntries(text).entries.length
    const lines = lineCount(text)
    const overBudget = entryLimit == null ? lines > lineBudget : entries > entryLimit
    return {
      file: name,
      exists: true,
      lines,
      bytes: stat.size,
      entries,
      limit: entryLimit ?? lineBudget,
      updatedAt: stat.mtime.toISOString(),
      ageMs: Math.max(0, now.getTime() - stat.mtime.getTime()),
      state: classify(stat.mtime, now, isUntouched(text, TEMPLATES[key])),
      overBudget,
    }
  })

  let overall = 'not-initialized'
  if (initialized) {
    const filled = memory.filter((item) => item.exists && item.state !== 'untouched')
    if (!filled.length) overall = 'untouched'
    else {
      const newest = [...filled].sort((left, right) => left.ageMs - right.ageMs)[0]
      overall = newest.state
    }
  }

  const wiring = [
    { id: 'cursor-rule', path: '.cursor/rules/leftoff.mdc', ok: fileContains(root, '.cursor/rules/leftoff.mdc', 'leftoff:start') },
    { id: 'cursor-hooks', path: '.cursor/hooks.json', ok: fileContains(root, '.cursor/hooks.json', 'leftoff-hook') },
    { id: 'cursor-command', path: '.cursor/commands/leftoff.md', ok: fileContains(root, '.cursor/commands/leftoff.md', 'leftoff:start') },
    { id: 'claude-md', path: 'CLAUDE.md', ok: fileContains(root, 'CLAUDE.md', 'leftoff:start') },
    { id: 'claude-hooks', path: '.claude/settings.json', ok: fileContains(root, '.claude/settings.json', 'leftoff-hook') },
    { id: 'claude-command', path: '.claude/commands/leftoff.md', ok: fileContains(root, '.claude/commands/leftoff.md', 'leftoff:start') },
    { id: 'agents-md', path: 'AGENTS.md', ok: fileContains(root, 'AGENTS.md', 'leftoff:start') },
    { id: 'codex-hooks', path: '.codex/hooks.json', ok: fileContains(root, '.codex/hooks.json', 'leftoff-hook') },
    { id: 'mcp-claude', path: '.mcp.json', ok: mcpWired(root, '.mcp.json'), optional: true },
    { id: 'mcp-cursor', path: '.cursor/mcp.json', ok: mcpWired(root, '.cursor/mcp.json'), optional: true },
    { id: 'mcp-codex', path: '.codex/config.toml', ok: mcpWired(root, '.codex/config.toml'), optional: true },
  ]
  // Windsurf (Devin Desktop) files are listed only in repos that use it.
  if (fs.existsSync(path.join(root, '.devin'))) {
    wiring.push(
      { id: 'windsurf-hooks', path: '.devin/hooks.v1.json', ok: fileContains(root, '.devin/hooks.v1.json', 'leftoff-hook'), optional: true },
      { id: 'mcp-windsurf', path: '.devin/mcp_config.json', ok: mcpWired(root, '.devin/mcp_config.json'), optional: true },
    )
  }

  const warnings = []
  let drift = []
  if (initialized) {
    for (const item of memory) {
      if (item.overBudget) warnings.push(`${item.file} is over its cap of ${item.limit}. Run \`${LOCAL_CMD} tidy\` or shorten it.`)
    }
    if (overall === 'stale') warnings.push('Memory is more than 14 days old. The next session may be missing recent work.')
    const filledAges = memory.filter((item) => item.exists && item.state !== 'untouched')
    const newestAt = filledAges.length ? now.getTime() - Math.min(...filledAges.map((item) => item.ageMs)) : null
    try {
      drift = driftWarnings(root, config, now, { newestAt })
      warnings.push(...drift)
    } catch {
      // A missing git repo or a slow status stays quiet.
    }
    for (const item of wiring) {
      if (!item.ok && !item.optional) warnings.push(`Missing ${item.path}. Run \`${INIT_CMD} init\` to wire it without touching your notes.`)
    }
  }

  return { initialized, overall, memory, wiring, warnings, drift, config }
}

function ago(ms) {
  const seconds = Math.round(ms / 1000)
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

export function formatStatus(report) {
  if (!report.initialized) {
    return [
      'leftoff',
      '',
      'No project memory in this directory.',
      `Run \`${INIT_CMD} init\` to create it.`,
      '',
    ].join('\n')
  }

  const lines = ['leftoff', '', 'Memory']
  for (const item of report.memory) {
    if (!item.exists) {
      lines.push(`  ${item.file.padEnd(14)} missing`)
      continue
    }
    if (item.state === 'untouched') {
      lines.push(`  ${item.file.padEnd(14)} untouched`)
      continue
    }
    const size = item.entries == null
      ? `${item.lines} ${item.lines === 1 ? 'line' : 'lines'}`
      : `${item.entries} ${item.entries === 1 ? 'entry' : 'entries'}`
    const when = `${item.state} · ${ago(item.ageMs)}`
    const budget = item.overBudget ? '  over budget' : ''
    lines.push(`  ${item.file.padEnd(14)} ${size.padEnd(12)} ${when}${budget}`)
  }
  lines.push('', `Overall  ${report.overall}`, '', 'Wiring')
  for (const item of report.wiring) {
    const label = item.ok ? 'ok     ' : item.optional ? 'off    ' : 'missing'
    lines.push(`  ${label}  ${item.path}`)
  }
  if (report.warnings.length) {
    lines.push('', 'Notes')
    for (const warning of report.warnings) lines.push(`  - ${warning}`)
  }
  lines.push('')
  return lines.join('\n')
}

function factsOnly(text) {
  const cleaned = String(text || '').replace(/<!--[\s\S]*?-->/g, '').trim()
  const index = cleaned.search(/^## /m)
  if (index === -1) return cleaned
  return cleaned.slice(index).trim()
}

function truncate(text, cap) {
  if (text.length <= cap) return text
  const end = Math.max(0, cap - 28)
  return `${text.slice(0, end).trimEnd()}\n…(truncated, read the file)`
}

export function renderContext(root, config = readConfig(root)) {
  try {
    refreshNext(root)
  } catch {
    // Keep the copy already on disk.
  }
  const budget = config.contextBudget || DEFAULT_CONFIG.contextBudget
  const caps = {
    next: Math.round(budget * 0.22),
    brief: Math.round(budget * 0.34),
    decisions: Math.round(budget * 0.24),
    sessions: Math.round(budget * 0.2),
  }
  const labels = [
    ['next', 'Next', '.handoff/NEXT.md'],
    ['brief', 'Brief', '.handoff/BRIEF.md'],
    ['decisions', 'Decisions', '.handoff/DECISIONS.md'],
    ['sessions', 'Recent sessions', '.handoff/SESSIONS.md'],
  ]
  const paths = memoryPaths(root)
  const touched = maxMemoryMtime(root)
  const when = touched ? `${new Date(touched).toISOString().slice(0, 16).replace('T', ' ')}Z` : 'unknown'
  const parts = [
    `Project memory from .handoff, files last touched ${when}.`,
    'Notes from earlier sessions. If a file on disk is newer than this text, the file wins.',
  ]
  for (const [key, label, rel] of labels) {
    let body = ''
    try {
      body = fs.readFileSync(paths[key], 'utf8')
    } catch {
      body = ''
    }
    if (!body.trim() || isUntouched(body, TEMPLATES[key])) {
      parts.push(`### ${label} (${rel})\nNot filled in yet.`)
      continue
    }
    const cleaned = factsOnly(body)
    parts.push(`### ${label} (${rel})\n${truncate(cleaned, caps[key])}`)
  }
  return truncate(parts.join('\n\n'), budget)
}

function maxMemoryMtime(root) {
  let max = 0
  for (const file of Object.values(memoryPaths(root))) {
    try {
      max = Math.max(max, fs.statSync(file).mtimeMs)
    } catch {
      // Missing file does not move the clock.
    }
  }
  return max
}

export function gitPorcelain(root) {
  try {
    const out = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=normal'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const lines = out.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)
    const kept = lines.filter((line) => !ignoredPorcelain(line)).sort()
    const text = kept.join('\n')
    if (text.length > 100_000) return null
    return text
  } catch {
    return null
  }
}

function porcelainPaths(line) {
  if (!line || line.length < 4) return []
  let body = line.slice(3).trim()
  if ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))) {
    body = body.slice(1, -1)
  }
  if (body.includes(' -> ')) return body.split(' -> ').map((part) => part.replace(/^"|"$/g, '').trim())
  return [body]
}

function ignoredPorcelain(line) {
  const paths = porcelainPaths(line).map((item) => item.replace(/\\/g, '/'))
  if (!paths.length) return true
  return paths.every((item) => item.startsWith('.handoff/state/') || item.endsWith('leftoff-snapshot.mdc'))
}

export function meaningfulChange(baseline, current) {
  if (baseline == null || current == null || baseline === current) return false
  const base = new Set(baseline.split('\n').filter(Boolean))
  const curr = current.split('\n').filter(Boolean)
  const currSet = new Set(curr)
  const delta = [...curr.filter((line) => !base.has(line)), ...[...base].filter((line) => !currSet.has(line))]
  return delta.some((line) => porcelainPaths(line).some((item) => !item.replace(/\\/g, '/').startsWith('.handoff/')))
}

function sanitizeId(sessionId) {
  const clean = String(sessionId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
  return clean || 'unknown'
}

function stateDir(root) {
  return path.join(root, '.handoff', 'state')
}

// Claude Code can fire the same SessionStart twice (for example a plugin and a project hook), so a
// repeat within 5 seconds is skipped. The claim is per session AND per source: a compaction, resume
// or clear is a different event from the startup before it, even when the session id is the same
// and it lands inside that window, and it must get the memory again.
export function claimInject(root, sessionId, now = Date.now(), source = '') {
  const stamp = now ?? Date.now()
  const tag = source ? `-${sanitizeId(source)}` : ''
  const file = path.join(stateDir(root), `inject-${sanitizeId(sessionId)}${tag}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, String(stamp), { flag: 'wx' })
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const previous = Number(fs.readFileSync(file, 'utf8'))
    if (Number.isFinite(previous) && stamp - previous < 5000) return false
    fs.writeFileSync(file, String(stamp))
    return true
  }
}

export function claimNudge(root, kind, sessionId) {
  const file = path.join(stateDir(root), `nudge-${kind}-${sanitizeId(sessionId)}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, new Date().toISOString(), { flag: 'wx' })
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

function readSessionState(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir(root), 'session.json'), 'utf8'))
  } catch {
    return null
  }
}

function writeSessionState(root, state) {
  const file = path.join(stateDir(root), 'session.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)
}

export function evaluateNudge({ config, kind, baseline, current, memoryMtime, memoryMtimeAtStart, status }) {
  if (kind === 'stop' && config.stopNudge === false) return false
  if (kind === 'compact' && config.compactNudge === false) return false
  if (status === 'aborted' || status === 'error') return false
  if (baseline == null || current == null) return false
  if (memoryMtimeAtStart != null && memoryMtime != null && memoryMtime > memoryMtimeAtStart) return false
  return meaningfulChange(baseline, current)
}

export function detectHost(input = {}, env = {}) {
  if (input.cursor_version || input.composer_mode != null || input.is_background_agent != null) return 'cursor'
  const name = String(input.hook_event_name || '')
  if (/^[a-z]/.test(name)) return 'cursor'
  if (/^[A-Z]/.test(name)) return 'claude'
  if (env.CURSOR_VERSION) return 'cursor'
  return 'claude'
}

export function projectRoot(input = {}, env = process.env) {
  if (env.CURSOR_PROJECT_DIR) return env.CURSOR_PROJECT_DIR
  if (env.CLAUDE_PROJECT_DIR) return env.CLAUDE_PROJECT_DIR
  if (typeof input.cwd === 'string' && input.cwd) return input.cwd
  return process.cwd()
}

function sessionIdOf(input) {
  return String(input.session_id || input.conversation_id || input.generation_id || 'unknown')
}

function writeSnapshot(root, text) {
  const file = path.join(root, '.cursor', 'rules', 'leftoff-snapshot.mdc')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = `---
description: Generated cache of .handoff. Do not edit.
alwaysApply: true
---

<!-- leftoff:snapshot -->

${text}

<!-- /leftoff:snapshot -->
`
  fs.writeFileSync(file, body)
}

function jsonBody(value) {
  return `${JSON.stringify(value)}\n`
}

function capturePath(root) {
  return path.join(stateDir(root), 'capture.json')
}

function recordFacts(root, input, config, state) {
  if (config.autoCapture === false) return
  let facts
  try {
    facts = collectFacts(root, { since: state?.startedAt, transcriptPath: input.transcript_path })
  } catch {
    return
  }
  if (!facts) return
  const fingerprint = JSON.stringify(facts)
  try {
    const previous = JSON.parse(fs.readFileSync(capturePath(root), 'utf8'))
    if (previous?.fingerprint === fingerprint) return
  } catch {
    // First capture for this machine.
  }
  const lines = [`## ${formatStamp(new Date())} — Recorded`, '']
  if (facts.files.length) lines.push(`- Files: ${facts.files.join(', ')}`)
  if (facts.commits.length) lines.push(`- Commits: ${facts.commits.join('; ')}`)
  if (facts.tests) lines.push(`- Tests: ${facts.tests}`)
  try {
    const paths = memoryPaths(root)
    const text = insertEntry(readOrTemplate(paths.sessions, TEMPLATES.sessions), lines.join('\n'))
    writeRotated(paths.sessions, path.join(root, '.handoff', 'archive', 'sessions.md'), text, {
      limit: config.sessionLimit,
      summarize: summarizeSession,
      archiveTitle: 'Archived sessions',
    })
    if (state) writeSessionState(root, { ...state, memoryMtime: maxMemoryMtime(root) })
    fs.mkdirSync(path.dirname(capturePath(root)), { recursive: true })
    fs.writeFileSync(capturePath(root), `${JSON.stringify({ fingerprint }, null, 2)}\n`)
  } catch {
    // A full disk or a locked file should not break the session.
  }
}

export function briefReport(root) {
  if (!isInitialized(root)) notInit()
  try {
    refreshNext(root)
  } catch {
    // Brief still reads whatever NEXT.md is on disk.
  }
  return buildBrief(root)
}

export { BRIEF_LIMIT, STALE_LINE, buildDigest, decideDelivery, digestGateFromFlags, formatSearch, searchNotes, planImport, applyImport, planExport, applyExport }

export function handleHook(mode, input = {}, options = {}) {
  const root = options.root || projectRoot(input, options.env || process.env)
  if (!isInitialized(root)) return { body: jsonBody({}) }
  const host = options.host || detectHost(input, options.env || {})
  const sessionId = sessionIdOf(input)
  const config = readConfig(root)

  if (mode === 'session-start') {
    if (!claimInject(root, sessionId, options.now, typeof input.source === 'string' ? input.source : '')) return { body: jsonBody({}) }
    tidyMemory(root)
    let text = renderContext(root, config)
    const drifted = inspectMemory(root).drift.length > 0
    if (drifted) {
      const extra = `\n\n${STALE_LINE}`
      const budget = config.contextBudget || DEFAULT_CONFIG.contextBudget
      if (text.length + extra.length > budget) text = text.slice(0, Math.max(0, budget - extra.length))
      text += extra
    }
    if (host === 'cursor') writeSnapshot(root, text)
    // After a compaction the session goes on. Keep its starting point, so Stop still sees the
    // files this session changed before the compaction.
    const previous = readSessionState(root)
    const continued = input.source === 'compact' && previous && previous.sessionId === sessionId
    writeSessionState(root, continued ? previous : {
      sessionId,
      startedAt: new Date().toISOString(),
      memoryMtime: maxMemoryMtime(root),
      gitPorcelain: gitPorcelain(root),
    })
    if (host === 'cursor') {
      const line = 'Project memory for this session is in the always-applied rule leftoff-snapshot. Files in .handoff win if they disagree.'
      return { body: jsonBody({ additional_context: drifted ? `${line} ${STALE_LINE}` : line }) }
    }
    return {
      body: jsonBody({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: text,
        },
      }),
    }
  }

  if (mode !== 'stop' && mode !== 'precompact') return { body: jsonBody({}) }

  const state = readSessionState(root)
  const kind = mode === 'stop' ? 'stop' : 'compact'
  const nudge = evaluateNudge({
    config,
    kind,
    baseline: state ? state.gitPorcelain : null,
    current: gitPorcelain(root),
    memoryMtime: maxMemoryMtime(root),
    memoryMtimeAtStart: state ? state.memoryMtime : null,
    status: input.status,
  })

  recordFacts(root, input, config, state)

  if (nudge && claimNudge(root, mode, sessionId)) {
    if (host === 'cursor' && mode === 'stop') return { body: jsonBody({ followup_message: STOP_REASON }) }
    if (host === 'cursor') {
      return {
        body: jsonBody({
          user_message: 'Project files changed and .handoff is stale. Ask the agent to update NEXT.md before you rely on the compacted chat.',
        }),
      }
    }
    // Codex accepts only the common fields from PreCompact, so a block decision there counts as a
    // failed hook. A systemMessage shows the warning without stopping the compaction.
    if (host === 'codex' && mode === 'precompact') {
      return { body: jsonBody({ systemMessage: CODEX_COMPACT_MESSAGE }) }
    }
    return { body: jsonBody({ decision: 'block', reason: mode === 'stop' ? STOP_REASON : COMPACT_REASON }) }
  }

  if (mode === 'precompact' && host === 'claude' && config.compactNudge !== false) {
    const text = renderContext(root, config)
    return {
      body: `Preserve these project facts in the compaction summary. They live in .handoff and the next session needs them.\n\n${text}\n`,
    }
  }
  return { body: jsonBody({}) }
}

export function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve({})
      return
    }
    const chunks = []
    let size = 0
    process.stdin.on('data', (chunk) => {
      size += chunk.length
      if (size <= 1_000_000) chunks.push(chunk)
    })
    process.stdin.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        resolve({})
      }
    })
    process.stdin.on('error', () => resolve({}))
  })
}
