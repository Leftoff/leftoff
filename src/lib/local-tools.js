// LEFTOFF_MANAGED. Free local helpers: brief, drift warnings, and auto-capture facts.
// No network. Git commands are short and fail closed.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const BRIEF_LIMIT = 2500
export const STALE_LINE = 'Notes look stale. Refresh .handoff before you build on them.'

const NOTE_FILES = ['BRIEF.md', 'DECISIONS.md', 'SESSIONS.md', 'NEXT.md']
const TEST_COMMANDS = ['npm test', 'npm run test', 'pnpm test', 'yarn test', 'bun test', 'pytest', 'cargo test', 'go test', 'npx vitest', 'jest']

function gitOut(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 1500,
      maxBuffer: 200_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return ''
  }
}

function gitOk(root, args) {
  try {
    execFileSync('git', args, { cwd: root, stdio: 'ignore', timeout: 1500 })
    return true
  } catch {
    return false
  }
}

function readNote(root, name) {
  try {
    return fs.readFileSync(path.join(root, '.handoff', name), 'utf8')
  } catch {
    return ''
  }
}

export function sectionItems(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index === -1) return []
  const items = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].startsWith('## ')) break
    const text = lines[cursor].trim()
    if (text.startsWith('- ')) items.push(text.slice(2).trim())
  }
  return items.filter((item) => item && !/^\(nothing( yet)?\)$/i.test(item) && !/^\(fill in/i.test(item))
}

function sectionBody(markdown, heading) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index === -1) return ''
  const body = []
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].startsWith('## ')) break
    body.push(lines[cursor])
  }
  return body.join('\n').replace(/<!--[\s\S]*?-->/g, '').trim()
}

function datedEntries(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((line) => /^## \d{4}-\d{2}-\d{2}\b/.test(line))
  if (start === -1) return []
  const entries = []
  let current = []
  for (const line of lines.slice(start)) {
    if (/^## \d{4}-\d{2}-\d{2}\b/.test(line) && current.length) {
      entries.push(current.join('\n').trim())
      current = [line]
    } else current.push(line)
  }
  if (current.length && current.join('\n').trim().startsWith('## ')) entries.push(current.join('\n').trim())
  return entries
}

function oneLine(text, max = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

function decisionLines(markdown, limit = 3) {
  return datedEntries(markdown).slice(0, limit).map((entry) => {
    const title = entry.split('\n')[0].replace(/^##\s*/, '').replace(/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+[—-]\s*/, '').trim()
    const decision = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Decision:'))
    const rest = decision ? decision.replace(/^- Decision:\s*/, '').trim() : title
    return oneLine(rest || title, 140)
  }).filter(Boolean)
}

function recentFiles(markdown, limit = 8) {
  const found = []
  for (const entry of datedEntries(markdown).slice(0, 3)) {
    const line = entry.split('\n').map((item) => item.trim()).find((item) => item.startsWith('- Files:'))
    if (!line) continue
    for (const part of line.replace(/^- Files:\s*/, '').split(',')) {
      const name = part.trim()
      if (name && !found.includes(name)) found.push(name)
    }
  }
  return found.slice(0, limit)
}

function porcelainPaths(line) {
  if (!line || line.length < 4) return []
  let body = line.slice(3).trim()
  if ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))) body = body.slice(1, -1)
  if (body.includes(' -> ')) return body.split(' -> ').map((part) => part.replace(/^"|"$/g, '').trim())
  return [body]
}

function workTree(root) {
  const status = gitOut(root, ['status', '--porcelain=v1', '--untracked-files=normal'])
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .filter((line) => porcelainPaths(line).some((item) => !item.replace(/\\/g, '/').startsWith('.handoff/')))
    .slice(0, 10)
  const diffStat = gitOut(root, ['diff', '--stat'])
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(0, 8)
    .join('\n')
  return { status, diffStat }
}

export function buildBrief(root) {
  const brief = readNote(root, 'BRIEF.md')
  const goalSource = sectionBody(brief, '## What this is')
  const goal = /\(Fill in/i.test(goalSource) ? '' : oneLine(goalSource.replace(/\n+/g, ' '), 400)
  const decisions = decisionLines(readNote(root, 'DECISIONS.md'))
  const ruledOut = sectionItems(readNote(root, 'NEXT.md'), "## Don't redo").slice(0, 6).map((item) => oneLine(item, 140))
  const next = sectionItems(readNote(root, 'NEXT.md'), '## Now').slice(0, 5).map((item) => oneLine(item, 140))
  const files = recentFiles(readNote(root, 'SESSIONS.md'))
  const changes = workTree(root)
  const lines = []
  if (goal) lines.push('Goal', goal, '')
  if (decisions.length) lines.push('Decisions', ...decisions.map((item) => `- ${item}`), '')
  if (ruledOut.length) lines.push('Ruled out', ...ruledOut.map((item) => `- ${item}`), '')
  if (next.length) lines.push('Next', ...next.map((item) => `- ${item}`), '')
  if (files.length) lines.push('Files', ...files.map((item) => `- ${item}`), '')
  if (changes.status.length || changes.diffStat) {
    lines.push('Working tree')
    for (const line of changes.status) lines.push(line)
    if (changes.diffStat) lines.push(changes.diffStat)
    lines.push('')
  }
  let text = `${lines.join('\n').trim()}\n`
  if (!text.trim()) text = 'No handoff notes yet.\n'
  if (text.length > BRIEF_LIMIT) text = `${text.slice(0, BRIEF_LIMIT - 16).trimEnd()}\n…(shortened)\n`
  return { goal, decisions, ruledOut, next, files, changes, text }
}

function countAfter(root, ms) {
  const count = Number(gitOut(root, ['rev-list', '--count', `--after=${Math.floor(ms / 1000)}`, 'HEAD']).trim())
  return Number.isFinite(count) ? count : 0
}

function commitsSince(root, rel) {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) return 0
  const sha = gitOut(root, ['log', '-1', '--format=%H', '--', rel]).trim()
  const mtime = fs.statSync(file).mtimeMs
  if (!sha) return countAfter(root, mtime)
  const committed = Number(gitOut(root, ['log', '-1', '--format=%ct', sha]).trim()) * 1000
  if (Number.isFinite(committed) && mtime > committed + 2000) return countAfter(root, mtime)
  const count = Number(gitOut(root, ['rev-list', '--count', `${sha}..HEAD`]).trim())
  return Number.isFinite(count) ? count : 0
}

function namedPaths(text) {
  const found = []
  const add = (raw) => {
    const value = String(raw || '').trim().replace(/\\/g, '/')
    if (!value || value.length > 140 || /\s/.test(value)) return
    if (value.includes('://') || value.startsWith('/') || value.startsWith('.handoff/') || value.includes('*')) return
    if (!value.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(value)) return
    if (!found.includes(value)) found.push(value)
  }
  for (const match of text.matchAll(/`([^`\n]+)`/g)) add(match[1])
  for (const match of text.matchAll(/(?:^|[\s(])((?:[\w.@+-]+\/)+[\w.@+-]+\.[\w]{1,8})\b/g)) add(match[1])
  return found.slice(0, 20)
}

function namedBranches(text) {
  const found = []
  for (const match of text.matchAll(/\bbranch\s+[`']?([A-Za-z0-9][\w./-]{0,80})/gi)) {
    const name = match[1].replace(/[.,:;)]+$/, '')
    if (name && !found.includes(name)) found.push(name)
  }
  return found.slice(0, 6)
}

function branchExists(root, name) {
  if (gitOk(root, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`])) return true
  return gitOk(root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`])
}

function defaultBranch(root) {
  const remote = gitOut(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim()
  if (remote.startsWith('origin/')) return remote.slice('origin/'.length)
  if (gitOk(root, ['show-ref', '--verify', '--quiet', 'refs/heads/main'])) return 'main'
  if (gitOk(root, ['show-ref', '--verify', '--quiet', 'refs/heads/master'])) return 'master'
  return ''
}

export function driftWarnings(root, config, now = new Date(), extras = {}) {
  const warnings = []
  const notes = NOTE_FILES.map((name) => readNote(root, name)).join('\n')
  if (!gitOk(root, ['rev-parse', '--is-inside-work-tree'])) {
    return pathWarnings(root, notes)
  }

  const behind = commitsSince(root, '.handoff/NEXT.md')
  const commitCap = config.staleAfterCommits || 5
  if (behind >= commitCap) warnings.push(`NEXT.md is ${behind} commit${behind === 1 ? '' : 's'} behind.`)

  warnings.push(...pathWarnings(root, notes))

  const base = defaultBranch(root)
  for (const name of namedBranches(notes)) {
    if (!branchExists(root, name)) {
      warnings.push(`Branch ${name} is gone.`)
      continue
    }
    if (!base || name === base) continue
    if (gitOk(root, ['merge-base', '--is-ancestor', name, base])) warnings.push(`Branch ${name} is already merged.`)
  }

  const newestAt = extras.newestAt
  const dayCap = config.staleAfterDays || 7
  if (typeof newestAt === 'number' && now.getTime() - newestAt >= dayCap * 24 * 60 * 60 * 1000) {
    const moved = countAfter(root, newestAt) > 0 || workTree(root).status.length > 0
    if (moved) {
      const days = Math.max(1, Math.round((now.getTime() - newestAt) / (24 * 60 * 60 * 1000)))
      warnings.push(`Notes are ${days} days old and the repo has changed since.`)
    }
  }
  return warnings
}

function pathWarnings(root, notes) {
  const missing = namedPaths(notes).filter((rel) => !fs.existsSync(path.resolve(root, rel))).slice(0, 3)
  if (!missing.length) return []
  return [`Notes name missing files: ${missing.join(', ')}.`]
}

export function changedFiles(root) {
  return gitOut(root, ['status', '--porcelain=v1', '--untracked-files=normal'])
    .split(/\r?\n/)
    .flatMap(porcelainPaths)
    .map((item) => item.replace(/\\/g, '/'))
    .filter((item) => item && !item.startsWith('.handoff/'))
    .filter((item, index, list) => list.indexOf(item) === index)
    .slice(0, 12)
}

export function commitSubjects(root, since) {
  if (!since) return []
  const parsed = new Date(since)
  const stamp = Number.isNaN(parsed.getTime()) ? since : new Date(parsed.getTime() - 1000).toISOString()
  return gitOut(root, ['log', `--since=${stamp}`, '--format=%s', '-n', '5'])
    .split(/\r?\n/)
    .map((line) => oneLine(line, 72))
    .filter(Boolean)
}

export function testResultFromText(text) {
  const lines = String(text || '').split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const command = TEST_COMMANDS.find((name) => lines[index].includes(name))
    if (!command) continue
    const window = lines.slice(index, index + 40).join('\n')
    if (/\b(failed|FAIL|[1-9]\d* failing|not ok)\b/.test(window)) return `${command} failed`
    if (/\b(passed|PASS|\d+ passing)\b/.test(window)) return `${command} passed`
    return ''
  }
  return ''
}

function transcriptTail(file) {
  if (!file || typeof file !== 'string') return ''
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 8_000_000) return ''
    const length = Math.min(stat.size, 48_000)
    const fd = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      fs.readSync(fd, buffer, 0, length, Math.max(0, stat.size - length))
      return buffer.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

export function collectFacts(root, { since, transcriptPath } = {}) {
  const files = changedFiles(root)
  const commits = commitSubjects(root, since)
  const tests = testResultFromText(transcriptTail(transcriptPath))
  if (!files.length && !commits.length && !tests) return null
  return { files, commits, tests }
}
