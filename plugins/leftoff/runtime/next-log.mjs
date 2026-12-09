// LEFTOFF_MANAGED. One file per plan save so two sessions can merge without losing a list.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const EMPTY = /^\(nothing( yet)?\)$/i

function cleanList(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => String(item).replace(/\s+/g, ' ').trim())
    .filter((item) => item && !EMPTY.test(item))
}

function sectionItems(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index === -1) return []
  const items = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].startsWith('## ')) break
    const text = lines[cursor].trim()
    if (text.startsWith('- ')) items.push(text.slice(2).trim())
  }
  return cleanList(items)
}

export function nextDir(root) {
  return path.join(root, '.handoff', 'next')
}

export function readPlanItems(root) {
  const dir = nextDir(root)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => parseItem(fs.readFileSync(path.join(dir, name), 'utf8'), name))
    .filter(Boolean)
}

function parseItem(text, name) {
  const source = String(text || '').replace(/\r\n/g, '\n')
  const atMatch = source.match(/^at:\s*(.+)$/m)
  const at = atMatch ? atMatch[1].trim() : '1970-01-01T00:00:00.000Z'
  return {
    name,
    at,
    now: sectionItems(source, '## Now'),
    blocked: sectionItems(source, '## Blocked'),
    dont: sectionItems(source, "## Don't redo"),
  }
}

function itemBody({ id, at, now, blocked, dont }) {
  const lines = ['---', `id: ${id}`, `at: ${at}`, '---', '']
  const write = (heading, items) => {
    lines.push(heading, '')
    if (!items.length) lines.push('- (nothing)')
    else for (const item of items) lines.push(`- ${item}`)
    lines.push('')
  }
  write('## Now', now)
  write('## Blocked', blocked)
  write("## Don't redo", dont)
  return `${lines.join('\n').trim()}\n`
}

function uniqueNewest(items, key, limit) {
  const sorted = [...items].sort((left, right) => String(right.at).localeCompare(String(left.at)))
  const seen = new Set()
  const out = []
  for (const item of sorted) {
    for (const bullet of item[key]) {
      const stamp = bullet.toLowerCase()
      if (seen.has(stamp)) continue
      seen.add(stamp)
      out.push(bullet)
      if (out.length >= limit) return out
    }
  }
  return out
}

export function rollupMarkdown(items) {
  const now = uniqueNewest(items, 'now', 12)
  const blocked = uniqueNewest(items, 'blocked', 8)
  const dont = uniqueNewest(items, 'dont', 8)
  const block = (heading, list) => [heading, '', ...(list.length ? list.map((item) => `- ${item}`) : ['- (nothing)']), '']
  return [
    '# Next',
    '',
    'Current plan. Each save is also a file in `.handoff/next/`, so two sessions can land together.',
    '',
    '<!-- leftoff:rollup -->',
    '',
    ...block('## Now', now),
    ...block('## Blocked', blocked),
    ...block("## Don't redo", dont),
  ].join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n')
}

function writeIfChanged(file, text) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (current === text) return text
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return text
}

export function refreshNext(root) {
  const items = readPlanItems(root)
  if (!items.length) return null
  const next = path.join(root, '.handoff', 'NEXT.md')
  return writeIfChanged(next, rollupMarkdown(items))
}

export function writeStablePlan(root, id, { now = [], blocked = [], dont = [], at = '1970-01-02T00:00:00.000Z' } = {}) {
  const dir = nextDir(root)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `00000000T000001Z-${id}.md`), itemBody({
    id,
    at,
    now: cleanList(now),
    blocked: cleanList(blocked),
    dont: cleanList(dont),
  }))
  return refreshNext(root)
}

export function appendPlan(root, { now = [], blocked = [], dont = [], at = new Date() } = {}) {
  const when = at instanceof Date ? at : new Date(at)
  const iso = Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString()
  const dir = nextDir(root)
  fs.mkdirSync(dir, { recursive: true })
  const existing = readPlanItems(root)
  if (!existing.length) {
    const current = fs.existsSync(path.join(root, '.handoff', 'NEXT.md'))
      ? fs.readFileSync(path.join(root, '.handoff', 'NEXT.md'), 'utf8')
      : ''
    if (!current.includes('<<<<<<<')) {
      const imported = {
        now: sectionItems(current, '## Now'),
        blocked: sectionItems(current, '## Blocked'),
        dont: sectionItems(current, "## Don't redo"),
      }
      if (imported.now.length || imported.blocked.length || imported.dont.length) {
        fs.writeFileSync(path.join(dir, '00000000T000000Z-imported.md'), itemBody({
          id: 'imported',
          at: '1970-01-01T00:00:00.000Z',
          ...imported,
        }))
      }
    }
  }
  const id = randomBytes(4).toString('hex')
  const stamp = iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  fs.writeFileSync(path.join(dir, `${stamp}-${id}.md`), itemBody({
    id,
    at: iso,
    now: cleanList(now),
    blocked: cleanList(blocked),
    dont: cleanList(dont),
  }))
  return refreshNext(root)
}
