// one quiet upgrade hint for people at a terminal. Local only, no network.
// Never call this from a hook or from anything an AI agent reads. Hook output goes into the
// model's context, so the hint lives only in the npx entry (`init`, `status`) and is gated on a TTY.
// It is not copied into .handoff/ and the installed leftoff.mjs does not import it.
import fs from 'node:fs'
import path from 'node:path'
import { loadLicense } from './pro.js'

export const TIP_TEXT = 'Tip: Leftoff Pro syncs these notes between machines, and Team shares them. https://leftoffai.com'
export const TIP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

function tipsPath(root) {
  return path.join(root, '.handoff', 'state', 'tips.json')
}

function lastShown(root) {
  try {
    const value = Date.parse(JSON.parse(fs.readFileSync(tipsPath(root), 'utf8')).lastShown)
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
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
    fs.mkdirSync(path.dirname(tipsPath(root)), { recursive: true })
    fs.writeFileSync(tipsPath(root), `${JSON.stringify({ lastShown: new Date(now).toISOString() })}\n`)
    return TIP_TEXT
  } catch {
    return null
  }
}
