// LEFTOFF_MANAGED. Keyword search over notes, the archive, and commits that touched them.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const SKIP = new Set(['state', 'hooks'])

function termsOf(query) {
  const text = String(query || '').trim()
  if (!text) return []
  const phrase = text.match(/^"([^"]+)"$/) || text.match(/^'([^']+)'$/)
  if (phrase) return [phrase[1].toLowerCase()]
  return text.toLowerCase().split(/\s+/).filter(Boolean)
}

function matches(line, terms) {
  const lower = line.toLowerCase()
  return terms.every((term) => lower.includes(term))
}

const SNIPPET_MAX = 600

// Show the whole line when it fits. A longer line is cut around the first match,
// so the part that matched (for example a Rejected note) is still visible.
function snippet(line, terms) {
  if (line.length <= SNIPPET_MAX) return line
  const lower = line.toLowerCase()
  const found = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0)
  const at = found.length ? Math.min(...found) : 0
  let start = Math.max(0, at - 120)
  if (start + SNIPPET_MAX > line.length) start = Math.max(0, line.length - SNIPPET_MAX)
  const end = Math.min(line.length, start + SNIPPET_MAX)
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
}

function walk(dir, hits, terms, root, limit) {
  if (hits.length >= limit || !fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (hits.length >= limit) return
    if (SKIP.has(entry.name) || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full, hits, terms, root, limit)
      continue
    }
    if (!entry.name.endsWith('.md')) continue
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      if (hits.length >= limit) return
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('<!--')) return
      if (!matches(trimmed, terms)) return
      hits.push({
        where: path.relative(root, full).split(path.sep).join('/'),
        line: index + 1,
        text: snippet(trimmed, terms),
      })
    })
  }
}

function gitHits(root, terms, limit) {
  let out = ''
  try {
    out = execFileSync('git', ['log', '--all', '-n', '80', '--pretty=format:%h%x09%s', '--', '.handoff'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return []
  }
  const hits = []
  for (const row of out.split(/\r?\n/)) {
    if (hits.length >= limit) break
    const tab = row.indexOf('\t')
    if (tab === -1) continue
    const sha = row.slice(0, tab)
    const subject = row.slice(tab + 1).trim()
    if (!subject || !matches(subject, terms)) continue
    hits.push({ where: `git ${sha}`, line: 0, text: subject.slice(0, 200) })
  }
  return hits
}

export function searchNotes(root, query, limit = 40) {
  const terms = termsOf(query)
  if (!terms.length) {
    const error = new Error('Usage: search <query>')
    error.code = 'USAGE'
    throw error
  }
  const hits = []
  walk(path.join(root, '.handoff'), hits, terms, root, limit)
  if (hits.length < limit) hits.push(...gitHits(root, terms, limit - hits.length))
  return { query: String(query).trim(), hits }
}

export function formatSearch(result) {
  if (!result.hits.length) return `No notes or note commits match "${result.query}".\n`
  const lines = [`${result.hits.length} match${result.hits.length === 1 ? '' : 'es'} for "${result.query}"`, '']
  for (const hit of result.hits) {
    lines.push(hit.line ? `${hit.where}:${hit.line}` : hit.where)
    lines.push(`  ${hit.text}`)
  }
  return `${lines.join('\n')}\n`
}
