// Upgrade hints for people at a terminal. Local only, no network.
// Never call this from a hook or from anything an AI agent reads. Hook output goes into the
// model's context, so hints live only in the npx entry (`init`, `status`, `sync`) and are gated
// on a real terminal. They are not copied into .handoff/ and the installed leftoff.mjs does not
// import this file.
//
// Rules: one hint per day at most, never in an agent or CI, never when hints are turned off
// (`npx leftoff-ai hints off`, or LEFTOFF_NO_TIPS=1), and each one names the moment that
// triggered it. Wording only claims what works today.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { loadLicense } from './pro.js'

export const HINT_INTERVAL_MS = 24 * 60 * 60 * 1000
export const TEAM_MIN_COMMITTERS = 3
export const RECENT_DAYS = 30
export const OPT_OUT_LINE = 'Hide these hints: npx leftoff-ai hints off'

export const PRO_SYNC_HINT = 'Sync between machines is Leftoff Pro: end-to-end encrypted, $6/month, $60/year, or $49 once as a Founding member (first 100). Get a key at https://leftoffai.com/#pro, then run `npx leftoff-ai login <key>`.'
export const PRO_MACHINES_HINT = 'This project looks like it is used from more than one machine. Leftoff Pro syncs these notes between your machines, end-to-end encrypted: $6/month, $60/year, or $49 once as a Founding member (first 100). https://leftoffai.com/#pro'
export const MCP_HINT = 'Tip: `npx leftoff-ai init --mcp` adds Leftoff tools for Claude Code, Cursor, and Codex.'

export function teamHint(count) {
  return `${count} people committed to this repo in the last ${RECENT_DAYS} days. Leftoff Team shares one end-to-end encrypted project memory across a team: $10 per seat per month. https://leftoffai.com/#pricing`
}

// Best effort: coding agents run commands in terminals too. Stay quiet there.
const AGENT_ENV = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_CI', 'GEMINI_CLI', 'GOOSE_TERMINAL', 'OPENCODE', 'CLINE_ACTIVE', 'AGENT', 'AI_AGENT',
]

function flag(value) {
  return Boolean(value) && value !== '0' && value !== 'false'
}

export function quietEnvironment(env = process.env) {
  if (flag(env.LEFTOFF_NO_TIPS)) return true
  if (flag(env.CI)) return true
  return AGENT_ENV.some((name) => flag(env[name]))
}

function defaultTTY() {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY)
}

function tipsPath(root) {
  return path.join(root, '.handoff', 'state', 'tips.json')
}

// Per-person settings live outside the repo so one opt-out covers every project. When the
// environment names no home folder (tests, odd sandboxes) only the project file is used.
function userPath(env) {
  let dir = null
  if (env.LEFTOFF_CONFIG_DIR) dir = env.LEFTOFF_CONFIG_DIR
  else if (env.XDG_CONFIG_HOME) dir = path.join(env.XDG_CONFIG_HOME, 'leftoff')
  else if (env.HOME) dir = path.join(env.HOME, '.config', 'leftoff')
  else if (env.USERPROFILE) dir = path.join(env.USERPROFILE, '.config', 'leftoff')
  return dir ? path.join(dir, 'hints.json') : null
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
  } catch {
    // A read-only checkout or home folder just means the hint can repeat. Never fail a command for it.
  }
}

function readState(root, env) {
  const project = readJson(tipsPath(root))
  const userFile = userPath(env)
  const user = userFile ? readJson(userFile) : {}
  return { project, user, userFile }
}

function stamp(value) {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

export function hintsEnabled(root, env = process.env) {
  const { project, user } = readState(root, env)
  return project.hintsOff !== true && user.hintsOff !== true
}

// `hints off` turns hints off for this person (and, as a backstop, for this project).
export function setHints(root, enabled, { env = process.env } = {}) {
  const project = readJson(tipsPath(root))
  if (enabled) delete project.hintsOff
  else project.hintsOff = true
  writeJson(tipsPath(root), project)
  const userFile = userPath(env)
  if (userFile) {
    const user = readJson(userFile)
    if (enabled) delete user.hintsOff
    else user.hintsOff = true
    writeJson(userFile, user)
  }
}

function loggedInPlan(root) {
  try {
    const license = loadLicense(root)
    return license?.payload?.plan === 'pro' || license?.payload?.plan === 'team' ? license.payload.plan : null
  } catch {
    // A broken key file still means someone set up Pro. Stay quiet.
    return 'pro'
  }
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 * 1024 * 1024 })
  } catch {
    return null
  }
}

const BOT = /\[bot\]|dependabot|renovate|github-actions|leftoff-action|^bot@|[-_.]bot@/i

// People who committed to this repo in the last 30 days, bots left out. Uses the .mailmap.
export function recentCommitters(root, now = Date.now()) {
  const since = Math.floor((now - RECENT_DAYS * 24 * 3600 * 1000) / 1000)
  // Filter by date here instead of `git log --since`, which stops at the first old commit it meets.
  const out = git(root, ['log', '-n', '3000', '--no-merges', '--format=%at%x09%aE%x09%aN'])
  if (out == null) return 0
  const people = new Set()
  for (const line of out.split('\n')) {
    const [at, email, name] = line.split('\t')
    if (!email || Number(at) < since) continue
    if (BOT.test(email) || BOT.test(name || '')) continue
    people.add(email.trim().toLowerCase())
  }
  return people.size
}

// Several commits to .handoff in the last 30 days, written by you (same git email), that did
// not come from a commit made in this clone. That is what a second machine looks like: the notes
// reached this clone by pull or clone, not by saving here. Local only; nothing leaves this machine.
export function otherMachineSignal(root, now = Date.now()) {
  const email = (git(root, ['config', 'user.email']) || '').trim().toLowerCase()
  if (!email) return false
  const since = Math.floor((now - RECENT_DAYS * 24 * 3600 * 1000) / 1000)
  const log = git(root, ['log', '-n', '3000', '--format=%H%x09%ae%x09%at', '--', '.handoff', ':(exclude).handoff/state'])
  if (!log) return false
  const mine = log.split('\n').map((line) => line.split('\t'))
    .filter(([hash, author, at]) => hash && Number(at) >= since && (author || '').trim().toLowerCase() === email)
    .map(([hash]) => hash)
  if (mine.length < 2) return false
  const reflog = git(root, ['reflog', 'show', '--format=%H%x09%gs', 'HEAD']) || ''
  const madeHere = new Set()
  for (const line of reflog.split('\n')) {
    const [hash, subject] = line.split('\t')
    if (hash && /^(commit|rebase|cherry-pick|revert|am)\b/.test(subject || '')) madeHere.add(hash)
  }
  return mine.filter((hash) => !madeHere.has(hash)).length >= 2
}

// Returns the hint text (with the opt-out line) when one should be shown now, and records that it
// was shown. Otherwise returns null.
//   trigger 'sync'            sync was attempted without a Pro key (the caller checks that)
//   trigger 'init' | 'status' a quiet moment: look for a team, or a second machine
//   mcpHint                   also allow the one-time MCP setup tip (init only)
export function takeHint(root, { trigger, env = process.env, isTTY = defaultTTY(), now = Date.now(), mcpHint = false } = {}) {
  try {
    if (!isTTY) return null
    if (quietEnvironment(env)) return null
    const state = readState(root, env)
    if (state.project.hintsOff === true || state.user.hintsOff === true) return null
    const previous = Math.max(stamp(state.project.lastShown), stamp(state.user.lastShown))
    if (previous && now >= previous && now - previous < HINT_INTERVAL_MS) return null

    const plan = loggedInPlan(root)
    let text = null
    let kind = null
    if (trigger === 'sync') {
      if (!plan) {
        text = PRO_SYNC_HINT
        kind = 'pro-sync'
      }
    } else {
      if (plan !== 'team') {
        const people = recentCommitters(root, now)
        if (people >= TEAM_MIN_COMMITTERS) {
          text = teamHint(people)
          kind = 'team'
        }
      }
      if (!text && !plan && otherMachineSignal(root, now)) {
        text = PRO_MACHINES_HINT
        kind = 'pro-machines'
      }
      if (!text && mcpHint && state.project.mcpHintShown !== true) {
        text = MCP_HINT
        kind = 'mcp'
      }
    }
    if (!text) return null

    const iso = new Date(now).toISOString()
    const project = { ...state.project, lastShown: iso, lastKind: kind }
    if (kind === 'mcp') project.mcpHintShown = true
    writeJson(tipsPath(root), project)
    if (state.userFile) writeJson(state.userFile, { ...state.user, lastShown: iso })
    return `${text}\n${OPT_OUT_LINE}`
  } catch {
    return null
  }
}

export const NEWSLETTER_LINE = 'Weekly notes on Claude Code, Cursor and Codex changes, free: https://leftoffai.com/newsletter (hide hints: npx leftoff-ai hints off)'

// One line after a successful `init`, shown once per person. Same rules as every other hint: only
// in a real terminal, never in CI or an agent, never when hints are off, and it never fails a
// command. It does not use up the daily hint, so callers show it only when no other hint printed.
export function takeNewsletterLine(root, { env = process.env, isTTY = defaultTTY() } = {}) {
  try {
    if (!isTTY) return null
    if (quietEnvironment(env)) return null
    const state = readState(root, env)
    if (state.project.hintsOff === true || state.user.hintsOff === true) return null
    if (state.project.newsletterShown === true || state.user.newsletterShown === true) return null
    writeJson(tipsPath(root), { ...state.project, newsletterShown: true })
    if (state.userFile) writeJson(state.userFile, { ...state.user, newsletterShown: true })
    return NEWSLETTER_LINE
  } catch {
    return null
  }
}
