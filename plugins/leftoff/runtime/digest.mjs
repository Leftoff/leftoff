// LEFTOFF_MANAGED. A fixed template over notes already in the repo. No model, no network.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readPlanItems } from './next-log.mjs'

const TOOLS = ['Claude', 'Cursor', 'Codex', 'Grok', 'Leftoff']

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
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

function entryDate(entry) {
  const match = entry.match(/^##\s+(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!match) return null
  return new Date(`${match[1]}T${match[2] || '00'}:${match[3] || '00'}:00Z`)
}

function inRange(date, start, end) {
  return date instanceof Date && !Number.isNaN(date.getTime()) && date >= start && date <= end
}

function gitSubjects(root, start, end) {
  try {
    const out = execFileSync('git', ['log', `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, '--pretty=format:%an%x09%s', '--', '.handoff'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.split(/\r?\n/).map((row) => {
      const tab = row.indexOf('\t')
      if (tab === -1) return null
      return { author: row.slice(0, tab).trim(), subject: row.slice(tab + 1).trim() }
    }).filter((row) => row && row.subject)
  } catch {
    return []
  }
}

export function buildDigest(root, { now = new Date(), daily = false } = {}) {
  const end = now instanceof Date ? now : new Date(now)
  const start = new Date(end.getTime() - (daily ? 1 : 7) * 24 * 60 * 60 * 1000)
  const period = daily ? 'day' : 'week'
  const moved = []
  const decisions = []
  const blocked = []
  const next = []
  const people = new Set()
  const tools = new Set()

  const note = (text) => {
    for (const name of TOOLS) if (text.includes(name)) tools.add(name)
  }

  for (const entry of datedEntries(read(path.join(root, '.handoff', 'SESSIONS.md')))) {
    const when = entryDate(entry)
    if (!inRange(when, start, end)) continue
    const did = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Did:'))
    if (did) moved.push(did.replace(/^- Did:\s*/, '').trim())
    note(entry)
  }
  for (const entry of datedEntries(read(path.join(root, '.handoff', 'DECISIONS.md')))) {
    const when = entryDate(entry)
    if (!inRange(when, start, end)) continue
    const title = entry.split('\n')[0].replace(/^##\s*/, '').trim()
    const decision = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Decision:'))
    decisions.push(`${title}: ${(decision || '').replace(/^- Decision:\s*/, '').trim()}`.replace(/:\s*$/, ''))
    note(entry)
  }
  for (const item of readPlanItems(root)) {
    const when = new Date(item.at)
    if (!inRange(when, start, end)) continue
    next.push(...item.now)
    blocked.push(...item.blocked)
    note([...item.now, ...item.blocked, ...item.dont].join('\n'))
  }
  for (const row of gitSubjects(root, start, end)) {
    moved.push(row.subject)
    if (row.author) people.add(row.author)
    note(row.subject)
  }

  const unique = (list) => [...new Set(list.map((item) => item.trim()).filter(Boolean))].slice(0, 8)
  const what = unique(moved)
  const decided = unique(decisions)
  const open = unique(blocked)
  const suggested = unique(next)
  const empty = !what.length && !decided.length && !open.length && !suggested.length
  if (empty) {
    return { empty: true, period, text: 'No notes in this period.\n' }
  }
  const section = (title, lines) => [title, '', ...(lines.length ? lines.map((line) => `- ${line}`) : ['- None']), '']
  const text = [
    `# Leftoff digest, last ${period}`,
    '',
    ...section('What moved', what),
    ...section('Decisions recorded', decided),
    ...section('Open or blocked', open),
    ...section('Suggested next', suggested),
    `People named: ${people.size}. Tools named: ${tools.size}.`,
    '',
  ].join('\n')
  return { empty: false, period, people: people.size, tools: tools.size, text }
}

export const PRICING_URL = 'https://leftoffai.com/#pricing'

function teamIsActive(team, now) {
  if (!team || typeof team !== 'object') return false
  if (team.status === 'active' || team.status === 'trialing') return true
  if (team.status === 'comp' && Date.parse(team.compUntil) > now) return true
  if (team.graceUntil && Date.parse(team.graceUntil) > now) return true
  return false
}

// Delivery of a scheduled digest is the Team feature. Rendering stays local.
// A network failure or a 5xx still delivers, so an outage does not stop a paying team.
export function digestGateFromFlags(flags = {}) {
  let body = null
  if (typeof flags.body === 'string') {
    try {
      body = fs.readFileSync(flags.body, 'utf8')
    } catch {
      body = null
    }
  }
  const status = flags.status
  return decideDelivery({
    hasLicense: !flags['no-license'],
    networkError: Boolean(flags['network-error']),
    httpStatus: status == null || status === true ? null : Number(status),
    body,
  })
}

export function decideDelivery({ hasLicense = true, httpStatus = null, body = null, networkError = false, now = Date.now() } = {}) {
  if (!hasLicense) {
    return {
      deliver: false,
      warn: false,
      message: `Automatic Slack and email delivery is part of Leftoff Team. The digest is in the log above and was not posted. ${PRICING_URL}`,
    }
  }
  const status = Number(httpStatus)
  const unreachable = Boolean(networkError) || !Number.isFinite(status) || status === 0 || status >= 500
  if (unreachable) {
    return {
      deliver: true,
      warn: true,
      message: 'Could not reach Leftoff to confirm the Team plan. Delivering anyway so an outage does not stop a paying team. This request sends only the license key.',
    }
  }
  let parsed = body
  if (typeof body === 'string' && body.trim()) {
    try {
      parsed = JSON.parse(body)
    } catch {
      parsed = null
    }
  }
  if (status === 200 && parsed?.plan === 'team' && teamIsActive(parsed.team, now)) {
    return {
      deliver: true,
      warn: false,
      message: 'Team plan confirmed. Delivering the digest.',
    }
  }
  return {
    deliver: false,
    warn: false,
    message: `This license is not an active Team plan, so Slack and email were not sent. The digest is in the log above. ${PRICING_URL}`,
  }
}
