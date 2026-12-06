// LEFTOFF_MANAGED. Bring local notes in, and write a marked section back out. No network.
import fs from 'node:fs'
import path from 'node:path'
import { writeStablePlan } from './next-log.js'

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

export function findImportSources(root, options = {}) {
  const home = options.home || process.env.HOME || ''
  const sources = []
  const add = (kind, file, text) => {
    const body = stripFrontmatter(text).trim()
    if (body) sources.push({ kind, file, text: body.slice(0, 4000) })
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
      for (const key of ['observations', 'summaries', 'sessions']) {
        if (!Array.isArray(parsed[key])) continue
        for (const row of parsed[key]) {
          const text = [row.title, row.narrative, row.summary, row.text].filter((part) => typeof part === 'string').join('\n')
          if (text.trim()) rows.push(text.trim())
        }
      }
      if (rows.length) add('claude-mem', memFile, rows.slice(0, 30).join('\n\n'))
    } catch {
      // Not the documented JSON export. Leave it.
    }
  }
  return sources
}

function importBlock(sources) {
  const parts = sources.map((source) => {
    const name = path.basename(source.file)
    return `### ${source.kind}: ${name}\n\n${source.text.trim()}`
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
  const sources = findImportSources(root, options)
  return { sources, block: sources.length ? importBlock(sources) : '' }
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
