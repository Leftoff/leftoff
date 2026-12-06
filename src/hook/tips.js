// one quiet upgrade hint for people at a terminal. Local only, no network.
// Never call this from a hook or from anything an AI agent reads. Hook output goes into the
// model's context, so the hint lives only in the npx entry (`init`, `status`) and is gated on a TTY.
// It is not copied into .handoff/ and the installed leftoff.mjs does not import it.
import fs from 'node:fs'
import path from 'node:path'
import { isUntouched, memoryPaths, TEMPLATES } from './engine.js'
import { loadLicense } from './pro.js'

export const TIP_TEXT = 'Tip: Leftoff Pro syncs these notes between machines, and Team shares them. https://leftoffai.com'
export const FREE_TIP_TEXT = 'Tip: commit .handoff with your code, or keep the repo in a synced folder such as Dropbox. Pro syncs the notes for you: https://leftoffai.com/#pro'
export const MCP_HINT = 'Tip: `npx leftoff-ai init --mcp` adds Leftoff tools for Claude Code, Cursor, and Codex.'
export const TIP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

function tipsPath(root) {
  return path.join(root, '.handoff', 'state', 'tips.json')
}

function readTips(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(tipsPath(root), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeTips(root, data) {
  fs.mkdirSync(path.dirname(tipsPath(root)), { recursive: true })
  fs.writeFileSync(tipsPath(root), `${JSON.stringify(data, null, 2)}\n`)
}

function lastShown(root) {
  const value = Date.parse(readTips(root).lastShown)
  return Number.isFinite(value) ? value : 0
}

function memoryLooksEmpty(root) {
  const paths = memoryPaths(root)
  const templates = {
    brief: TEMPLATES.brief,
    decisions: TEMPLATES.decisions,
    sessions: TEMPLATES.sessions,
    next: TEMPLATES.next,
  }
  return Object.entries(paths).every(([key, file]) => {
    if (!fs.existsSync(file)) return true
    const text = fs.readFileSync(file, 'utf8')
    return text.trim() === '' || isUntouched(text, templates[key])
  })
}

function loggedIn(root) {
  try {
    const license = loadLicense(root)
    return Boolean(license && (license.payload?.plan === 'pro' || license.payload?.plan === 'team'))
  } catch {
    // A broken key file still means someone set up Pro. Stay quiet.
    return true
  }
}

// Returns the hint text when it should be shown, and records the time. Otherwise returns null.
export function takeTip(root, { env = process.env, isTTY = Boolean(process.stdout.isTTY), now = Date.now() } = {}) {
  try {
    if (!isTTY) return null
    if (env.LEFTOFF_NO_TIPS && env.LEFTOFF_NO_TIPS !== '0') return null
    if (env.CI) return null
    // Best effort: coding agents run commands in terminals too. Stay quiet there.
    if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CURSOR_AGENT) return null
    if (loggedIn(root)) return null
    const previous = lastShown(root)
    if (previous && now - previous < TIP_INTERVAL_MS && now >= previous) return null
    writeTips(root, { ...readTips(root), lastShown: new Date(now).toISOString() })
    return TIP_TEXT
  } catch {
    return null
  }
}

// One time, for a person at a terminal, when the handoff is still empty.
export function takeFreeTip(root, { env = process.env, isTTY = Boolean(process.stdout.isTTY), now = Date.now() } = {}) {
  try {
    if (!isTTY) return null
    if (env.LEFTOFF_NO_TIPS && env.LEFTOFF_NO_TIPS !== '0') return null
    if (env.CI) return null
    if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CURSOR_AGENT) return null
    if (loggedIn(root)) return null
    if (!memoryLooksEmpty(root)) return null
    if (readTips(root).freeShown === true) return null
    writeTips(root, { ...readTips(root), freeShown: true, lastShown: new Date(now).toISOString() })
    return FREE_TIP_TEXT
  } catch {
    return null
  }
}

export function takeMcpHint(root, { env = process.env, isTTY = Boolean(process.stdout.isTTY) } = {}) {
  try {
    if (!isTTY) return null
    if (env.LEFTOFF_NO_TIPS && env.LEFTOFF_NO_TIPS !== '0') return null
    if (env.CI) return null
    if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CURSOR_AGENT) return null
    if (readTips(root).mcpHintShown === true) return null
    writeTips(root, { ...readTips(root), mcpHintShown: true })
    return MCP_HINT
  } catch {
    return null
  }
}
