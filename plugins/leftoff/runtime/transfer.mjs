// LEFTOFF_MANAGED. Bring local notes in, and write a marked section back out. No network.
import fs from 'node:fs'
import path from 'node:path'
import { writeStablePlan } from './next-log.mjs'

const NOTES_START = '<!-- leftoff:notes -->'
const NOTES_END = '<!-- /leftoff:notes -->'
const IMPORT_START = '<!-- leftoff:import -->'
const IMPORT_END = '<!-- /leftoff:import -->'

function readIf(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function claudeSlug(root) {
  return path.resolve(root).replace(/^[A-Za-z]:/, '').replace(/[\\/]/g, '-')
}

function stripFrontmatter(text) {
  return String(text || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
}

function outsideLeftoff(text) {
  return String(text || '')
    .replace(/<!-- leftoff:start -->[\s\S]*?<!-- leftoff:end -->/g, '')
    .replace(/<!-- leftoff:notes -->[\s\S]*?<!-- \/leftoff:notes -->/g, '')
}

function memorySections(markdown) {
  const lines = outsideLeftoff(markdown).replace(/\r\n/g, '\n').split('\n')
  const chunks = []
  let current = null
  for (const line of lines) {
    if (/^#{1,3} .*memory/i.test(line)) {
      if (current) chunks.push(current)
      current = [line]
    } else if (current && /^#{1,3} /.test(line)) {
      chunks.push(current)
      current = null
    } else if (current) current.push(line)
  }
  if (current) chunks.push(current)
  return chunks.map((chunk) => chunk.join('\n').trim()).filter(Boolean)
}

function listMarkdown(dir) {
  if (!dir || !fs.existsSync(dir)) return []
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.md') || name.endsWith('.mdc'))
    .map((name) => path.join(dir, name))
}

export const IMPORT_CHUNK = 4000
export const BIG_IMPORT = 100_000

// Splits text into pieces of at most `limit` characters, at a blank line if it can, else at a
// line break, else anywhere. Nothing is dropped.
export function splitText(text, limit = IMPORT_CHUNK) {
  const pieces = []
  let rest = String(text || '').trim()
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    let cut = window.lastIndexOf('\n\n')
    if (cut < limit * 0.3) cut = window.lastIndexOf('\n')
    if (cut < limit * 0.3) cut = limit
    pieces.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) pieces.push(rest)
  return pieces.filter(Boolean)
}

// Packs rows into chunks of at most `limit` characters. A row longer than that is split.
function packRows(rows, limit = IMPORT_CHUNK) {
  const chunks = []
  let current = ''
  for (const row of rows) {
    for (const piece of splitText(row, limit)) {
      if (current && current.length + 2 + piece.length > limit) {
        chunks.push(current)
        current = ''
      }
      current = current ? `${current}\n\n${piece}` : piece
    }
  }
  if (current) chunks.push(current)
  return chunks
}

export function findImportSources(root, options = {}) {
  const home = options.home || process.env.HOME || ''
  const sources = []
  const warnings = options.warnings || []
  const push = (kind, file, chunks) => {
    chunks.forEach((text, index) => {
      sources.push({ kind, file, text, ...(chunks.length > 1 ? { part: index + 1, parts: chunks.length } : {}) })
    })
  }
  const add = (kind, file, text) => {
    const body = stripFrontmatter(text).trim()
    if (body) push(kind, file, splitText(body))
  }

  const claudeMd = path.join(root, 'CLAUDE.md')
  for (const section of memorySections(readIf(claudeMd))) add('claude-md', 'CLAUDE.md', section)

  const settings = readIf(path.join(root, '.claude', 'settings.json'))
  let memoryDir = ''
  try {
    const parsed = JSON.parse(settings)
    if (typeof parsed.autoMemoryDirectory === 'string' && parsed.autoMemoryDirectory.startsWith('/')) {
      memoryDir = parsed.autoMemoryDirectory
    }
  } catch {
    memoryDir = ''
  }
  if (!memoryDir && home) memoryDir = path.join(home, '.claude', 'projects', claudeSlug(root), 'memory')
  for (const file of listMarkdown(memoryDir)) add('claude-memory', file, readIf(file))

  const bank = path.join(root, 'memory-bank')
  for (const name of ['projectbrief.md', 'productContext.md', 'activeContext.md', 'systemPatterns.md', 'techContext.md', 'progress.md']) {
    const file = path.join(bank, name)
    if (fs.existsSync(file)) add('cline', file, readIf(file))
  }

  const rules = path.join(root, '.cursorrules')
  if (fs.existsSync(rules)) add('cursor', rules, readIf(rules))
  const ruleDir = path.join(root, '.cursor', 'rules')
  for (const file of listMarkdown(ruleDir)) {
    const base = path.basename(file)
    if (base === 'leftoff.mdc' || base === 'leftoff-snapshot.mdc') continue
    add('cursor', file, readIf(file))
  }

  const memFile = options.claudeMem || path.join(root, 'claude-mem-export.json')
  if (fs.existsSync(memFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(memFile, 'utf8'))
      const rows = []
      let seen = 0
      let empty = 0
      for (const key of ['observations', 'summaries', 'sessions']) {
        if (!Array.isArray(parsed?.[key])) continue
        for (const row of parsed[key]) {
          seen += 1
          const text = [row?.title, row?.narrative, row?.summary, row?.text].filter((part) => typeof part === 'string').join('\n')
          if (text.trim()) rows.push(text.trim())
          else empty += 1
        }
      }
      if (rows.length) push('claude-mem', memFile, packRows(rows))
      if (empty) warnings.push(`${path.basename(memFile)}: ${empty} of ${seen} rows had no title, narrative, summary or text, so there was nothing to import from them.`)
      if (!seen) warnings.push(`${path.basename(memFile)} has no observations, summaries or sessions arrays, so nothing was imported from it. Export again from claude-mem as JSON.`)
    } catch {
      warnings.push(`${path.basename(memFile)} is not valid JSON, so nothing was imported from it. Export it again from claude-mem as JSON, or pass the file with --claude-mem <path>.`)
    }
  }
  return sources
}

function importBlock(sources) {
  const parts = sources.map((source) => {
    const name = path.basename(source.file)
    const part = source.parts ? ` (part ${source.part} of ${source.parts})` : ''
    return `### ${source.kind}: ${name}${part}\n\n${source.text.trim()}`
  })
  return `${IMPORT_START}\n## Brought in\n\n${parts.join('\n\n')}\n${IMPORT_END}\n`
}

function placeBlock(existing, start, end, block) {
  const source = String(existing || '').replace(/\r\n/g, '\n')
  const pattern = new RegExp(`${start}[\\s\\S]*?${end}\\n?`)
  if (pattern.test(source)) return source.replace(pattern, block)
  if (!source.trim()) return block
  return `${source.replace(/\s*$/, '')}\n\n${block}`
}

export function planImport(root, options = {}) {
  const warnings = []
  const sources = findImportSources(root, { ...options, warnings })
  const block = sources.length ? importBlock(sources) : ''
  const count = new Set(sources.map((source) => `${source.kind}\u0000${source.file}`)).size
  if (block.length > BIG_IMPORT) {
    warnings.push(`This import is ${block.length.toLocaleString('en-US')} characters. Agents read BRIEF.md at the start of a session, and Pro sync skips a file over about 150,000 characters. Trim .handoff/BRIEF.md after you import, or import a smaller export.`)
  }
  return { sources, block, count, warnings }
}

export function applyImport(root, plan) {
  if (!plan.sources.length) return { wrote: false, changed: false }
  const brief = path.join(root, '.handoff', 'BRIEF.md')
  fs.mkdirSync(path.dirname(brief), { recursive: true })
  const current = readIf(brief) || '# Project brief\n\n'
  const nextBrief = placeBlock(current, IMPORT_START, IMPORT_END, plan.block)
  let changed = nextBrief !== current.replace(/\r\n/g, '\n')
  if (changed) fs.writeFileSync(brief, nextBrief.endsWith('\n') ? nextBrief : `${nextBrief}\n`)
  const nextBits = plan.sources
    .filter((source) => source.kind === 'cline' && /activeContext|progress/.test(path.basename(source.file)))
    .map((source) => `${path.basename(source.file)}: ${source.text.split('\n').find((line) => line.trim() && !line.startsWith('#')) || path.basename(source.file)}`)
  if (nextBits.length) {
    const stable = path.join(root, '.handoff', 'next', '00000000T000001Z-imported-cline.md')
    const before = readIf(stable)
    writeStablePlan(root, 'imported-cline', { now: nextBits.slice(0, 6) })
    if (readIf(stable) !== before) changed = true
  }
  return { wrote: true, changed }
}

function bulletList(markdown, heading, limit) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index === -1) return []
  const items = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].startsWith('## ')) break
    const text = lines[cursor].trim()
    if (text.startsWith('- ') && !/^\(nothing/i.test(text.slice(2).trim())) items.push(text.slice(2).trim())
  }
  return items.slice(0, limit)
}

export function notesSection(root) {
  const read = (name) => readIf(path.join(root, '.handoff', name))
  const goal = read('BRIEF.md').split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('#') && !line.startsWith('<!--') && !line.startsWith('Keep this'))
  const now = bulletList(read('NEXT.md'), '## Now', 5)
  const decisions = read('DECISIONS.md').split('\n').filter((line) => line.trim().startsWith('- Decision:')).slice(0, 3)
  const lines = ['## Where we left off', '']
  if (goal) lines.push(goal, '')
  if (now.length) lines.push('Next:', ...now.map((item) => `- ${item}`), '')
  if (decisions.length) lines.push('Decisions:', ...decisions, '')
  if (lines.length === 2) lines.push('No filled-in notes yet.', '')
  return `${NOTES_START}\n${lines.join('\n').trim()}\n${NOTES_END}\n`
}

export function planExport(root) {
  return { block: notesSection(root) }
}

export function applyExport(root, targets) {
  const block = notesSection(root)
  const written = []
  for (const rel of targets) {
    const file = path.join(root, rel)
    const current = readIf(file)
    const next = placeBlock(current, NOTES_START, NOTES_END, block)
    if (next !== current.replace(/\r\n/g, '\n')) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, next.endsWith('\n') ? next : `${next}\n`)
      written.push(rel)
    }
  }
  return { block, written }
}
