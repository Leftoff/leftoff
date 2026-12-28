// LEFTOFF_MANAGED. Plain-language help, command guesses, and doctor checks. No network.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { inspectMemoryOverflow, formatBytes } from './memory-overflow.js'
import { inspectRulesSync } from './rules.js'

function isInitialized(dir) {
  return fs.existsSync(path.join(dir, '.handoff', 'NEXT.md'))
}

export const COMMANDS = [
  'init', 'mcp', 'status', 'check', 'brief', 'search', 'import', 'export',
  'digest', 'save', 'handoff', 'tidy', 'trim-memory', 'login', 'logout', 'sync', 'sync-rules', 'team', 'doctor',
]

const HELP = {
  init: `Set up Leftoff in this repo. Safe to run again. It does not overwrite notes.

  npx leftoff-ai init
  npx leftoff-ai init --mcp
  npx leftoff-ai init --codex      # Codex hooks plus its MCP server
  npx leftoff-ai init --windsurf   # Windsurf (Devin Desktop) hooks plus its MCP server
  npx leftoff-ai init --digest`,
  save: `Write what changed and what is next.

  npx leftoff-ai save --did "Added login" --next "Cover the error case"
  node .handoff/leftoff.mjs save --decision "Use sqlite" --why "One file"`,
  brief: `Print a short handoff for the next tool.

  npx leftoff-ai brief
  npx leftoff-ai brief --json`,
  check: `Warn when the notes have drifted from the repo.

  npx leftoff-ai check
  npx leftoff-ai status`,
  search: `Search notes and commits that touched them.

  npx leftoff-ai search sqlite
  npx leftoff-ai search "ship the receipt"`,
  import: `Preview memory from Claude Code, Cline, or Cursor. Nothing is written until --write.

  npx leftoff-ai import
  npx leftoff-ai import --write`,
  export: `Preview a notes block for AGENTS.md and CLAUDE.md.

  npx leftoff-ai export
  npx leftoff-ai export --write`,
  'sync-rules': `Sync shared rules from .handoff/RULES.md into CLAUDE.md, AGENTS.md, and .cursor/rules/leftoff-rules.mdc.

  npx leftoff-ai sync-rules
  npx leftoff-ai sync-rules --check   # exit non-zero if any rule file has drifted`,
  'trim-memory': `Move Claude Code MEMORY.md overflow (over 200 lines or 25 KB) into .handoff/archive/claude-memory.md so notes stay searchable with \`leftoff search\` and \`leftoff_search\`. Saves a backup before writing.

  npx leftoff-ai trim-memory
  npx leftoff-ai trim-memory --dry-run
  npx leftoff-ai trim-memory --check
  npx leftoff-ai trim-memory --undo
  npx leftoff-ai trim-memory --file /path/to/MEMORY.md`,
  digest: `Print a weekly brief from notes already in the repo.

  npx leftoff-ai digest
  npx leftoff-ai init --digest`,
  doctor: `Say what is wrong and the exact fix.

  npx leftoff-ai doctor
  npx leftoff-ai doctor --fix`,
  login: `Save a Pro or Team license on this machine.

  npx leftoff-ai login <license-key>
  npx leftoff-ai login <license-key> --recovery <code>`,
  hints: `Show, hide, or bring back the upgrade hints. They show at most once a day, only in a terminal.

  npx leftoff-ai hints
  npx leftoff-ai hints off
  npx leftoff-ai hints on`,
  sync: `Push or pull Pro notes. You need a license and a sync key.

  npx leftoff-ai sync
  npx leftoff-ai sync pull --force   # the server copy replaces this machine's notes
  npx leftoff-ai sync key show`,
}

export function commandHelp(name) {
  const body = HELP[name]
  if (!body) return null
  return `${name}\n\n${body}\n`
}

const FLAGS = [
  'help', 'json', 'yes', 'fix', 'mcp', 'digest', 'write', 'daily', 'did', 'title',
  'next', 'now', 'blocked', 'dont', 'files', 'decision', 'why', 'rejected', 'recovery', 'force',
  'codex', 'windsurf', 'check', 'dry-run', 'undo', 'file',
]

export function suggestCommand(input) {
  return closest(String(input || '').toLowerCase(), COMMANDS)
}

export function suggestFlag(input) {
  return closest(String(input || '').replace(/^-+/, '').toLowerCase(), FLAGS)
}

function closest(typed, names) {
  if (!typed || names.includes(typed)) return null
  let best = null
  let bestScore = 3
  for (const name of names) {
    const score = distance(typed, name)
    if (score < bestScore) {
      best = name
      bestScore = score
    }
  }
  return best
}

function distance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i += 1) {
    let previous = i - 1
    row[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j]
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + cost)
      previous = current
    }
  }
  return row[right.length]
}

export function useColor(tty, env = process.env) {
  if (!tty) return false
  if (env.NO_COLOR || env.LEFTOFF_NO_COLOR) return false
  return true
}

function mark(label, color) {
  if (!color) return label.padEnd(4)
  if (label === 'ok') return '\x1b[32mok\x1b[0m  '
  if (label === 'fix') return '\x1b[33mfix\x1b[0m '
  return 'note'
}

export function formatDoctor(checks, { color = false } = {}) {
  const lines = ['leftoff doctor', '']
  for (const check of checks) {
    const label = check.level === 'info' ? 'note' : check.ok ? 'ok' : 'fix'
    lines.push(`${mark(label, color)} ${check.title}`)
    if (!check.ok || check.level === 'info') lines.push(`     ${check.detail}`)
  }
  const fixes = checks.filter((check) => !check.ok && check.level !== 'info')
  if (!fixes.length) lines.push('', 'Nothing needs a fix.')
  else lines.push('', 'Apply the safe fixes with: npx leftoff-ai doctor --fix')
  return `${lines.join('\n')}\n`
}

function gitRoot(cwd) {
  try {
    return execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

export function detectTools(root) {
  const found = []
  if (fs.existsSync(path.join(root, '.claude')) || fs.existsSync(path.join(root, 'CLAUDE.md'))) found.push('Claude Code')
  if (fs.existsSync(path.join(root, '.cursor')) || fs.existsSync(path.join(root, '.cursorrules'))) found.push('Cursor')
  if (fs.existsSync(path.join(root, '.codex')) || fs.existsSync(path.join(root, 'AGENTS.md'))) found.push('Codex')
  if (['.windsurf', '.windsurfrules', '.devin'].some((name) => fs.existsSync(path.join(root, name)))) found.push('Windsurf')
  return found
}

export function welcomeText() {
  return `Leftoff keeps a short project memory in the repo, so the next session can continue without a recap.

Set it up:
  npx leftoff-ai init

That adds the notes and the Claude Code, Cursor, and Codex hooks. It does not change your code.
`
}

export function nextStepText() {
  return `Next:
  node .handoff/leftoff.mjs save --did "what changed" --next "what is next"

Check it with:
  node .handoff/leftoff.mjs status

Codex runs hooks only after you trust the project and approve them with /hooks.
`
}

export function digestSetupText() {
  return `The digest workflow is in .github/workflows/leftoff-digest.yml.
It posts to Slack or email only after a Team license check. Leftoff never sees the notes or the webhook.

Set the secrets in this repo. gh will ask for each value so it is not stored in the shell history:

  gh secret set LEFTOFF_LICENSE
  gh secret set SLACK_WEBHOOK_URL

Email is optional, through your own Resend account:

  gh secret set RESEND_API_KEY
  gh secret set DIGEST_EMAIL_FROM
  gh secret set DIGEST_EMAIL_TO
`
}

export function inspectDoctor(dir, { version, nodeVersion = process.versions.node, home } = {}) {
  const checks = []
  const major = Number(String(nodeVersion).split('.')[0])
  checks.push(major >= 18
    ? { id: 'node', ok: true, title: `Node ${nodeVersion}` }
    : { id: 'node', ok: false, title: `Node ${nodeVersion} is too old`, detail: 'Leftoff needs Node 18 or newer. Install it from https://nodejs.org and run this again.' })

  let gitOk = false
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 1500 })
    gitOk = true
  } catch {
    gitOk = false
  }
  checks.push(gitOk
    ? { id: 'git', ok: true, title: 'git is installed' }
    : { id: 'git', ok: false, title: 'git is not installed', detail: 'Install git, then run npx leftoff-ai doctor again. Notes still work without it. Search and digest need git.' })

  const repoRoot = gitRoot(dir)
  if (gitOk && !repoRoot) {
    checks.push({ id: 'repo', ok: true, level: 'info', title: 'This folder is not a git repo', detail: 'Run git init if you want commit search and the digest. Leftoff notes still work without git.' })
  }
  if (repoRoot && path.resolve(repoRoot) !== path.resolve(dir) && isInitialized(repoRoot)) {
    checks.push({ id: 'root', ok: false, title: 'Leftoff is set up in the repo root, not here', detail: `cd ${repoRoot} and run the command again.` })
  }

  const project = repoRoot && isInitialized(repoRoot) ? repoRoot : dir
  const ready = isInitialized(project)
  checks.push(ready
    ? { id: 'init', ok: true, title: 'Project memory is set up' }
    : { id: 'init', ok: false, title: 'Leftoff is not set up here', detail: 'Run npx leftoff-ai init' })

  if (ready) {
    const installed = readText(path.join(project, '.handoff', 'version')).trim()
    if (!version || installed === version) checks.push({ id: 'version', ok: true, title: `Installed scripts are ${installed || version}` })
    else checks.push({ id: 'version', ok: false, title: `Installed scripts are ${installed || 'unversioned'}, this Leftoff is ${version}`, detail: 'Run npx leftoff-ai doctor --fix' })

    const hookFile = path.join(project, '.handoff', 'hooks', 'leftoff-hook.mjs')
    checks.push(readText(hookFile).includes('leftoff')
      ? { id: 'hooks', ok: true, title: 'Hook script is installed' }
      : { id: 'hooks', ok: false, title: 'Hook script is missing', detail: 'Run npx leftoff-ai init' })

    for (const [file, label] of [
      ['.claude/settings.json', 'Claude Code hooks'],
      ['.cursor/hooks.json', 'Cursor hooks'],
      ['.codex/hooks.json', 'Codex hooks'],
    ]) {
      const text = readText(path.join(project, file))
      checks.push(text.includes('leftoff-hook')
        ? { id: file, ok: true, title: `${label} are wired` }
        : { id: file, ok: false, title: `${label} are missing`, detail: 'Run npx leftoff-ai init' })
    }
    if (readText(path.join(project, '.codex', 'hooks.json')).includes('leftoff-hook')) {
      checks.push({ id: 'codex-trust', ok: true, level: 'info', title: 'Codex still needs you to trust the hooks', detail: 'Trust the project, open /hooks, and approve the Leftoff hooks. Leftoff cannot do that step for you.' })
    }
    if (fs.existsSync(path.join(project, '.devin')) || fs.existsSync(path.join(project, '.windsurf'))) {
      const text = readText(path.join(project, '.devin', 'hooks.v1.json'))
      checks.push(text.includes('leftoff-hook')
        ? { id: '.devin/hooks.v1.json', ok: true, title: 'Windsurf (Devin Desktop) hooks are wired' }
        : { id: '.devin/hooks.v1.json', ok: false, title: 'Windsurf (Devin Desktop) hooks are missing', detail: 'Run npx leftoff-ai init --windsurf' })
    }
    const mcpFiles = [
      ['.mcp.json', 'Claude Code MCP', '"leftoff"'],
      ['.cursor/mcp.json', 'Cursor MCP', '"leftoff"'],
      ['.codex/config.toml', 'Codex MCP', 'mcp_servers.leftoff'],
    ]
    if (fs.existsSync(path.join(project, '.devin'))) mcpFiles.push(['.devin/mcp_config.json', 'Windsurf (Devin Desktop) MCP', '"leftoff"'])
    for (const [rel, label, marker] of mcpFiles) {
      const text = readText(path.join(project, rel))
      const wired = text.includes(marker) && text.includes('leftoff.mjs')
      if (wired) checks.push({ id: `mcp:${rel}`, ok: true, title: `${label} is wired` })
      else checks.push({
        id: `mcp:${rel}`,
        ok: true,
        level: 'info',
        title: text ? `${label} has no Leftoff server` : `${label} is not installed`,
        detail: 'Optional. Run npx leftoff-ai mcp install. Other servers in that file stay.',
      })
    }

    const rulesCheck = inspectRulesSync(project)
    if (rulesCheck.sourceExists) {
      if (rulesCheck.inSync) {
        checks.push({ id: 'rules', ok: true, title: 'Rules are synced across CLAUDE.md, AGENTS.md, and .cursor/rules/leftoff-rules.mdc' })
      } else if (rulesCheck.anySynced) {
        const drifted = rulesCheck.results.filter((r) => r.status !== 'in-sync').map((r) => r.file).join(', ')
        checks.push({ id: 'rules', ok: false, title: `Synced rules have drifted (${drifted})`, detail: 'Run npx leftoff-ai sync-rules' })
      } else {
        checks.push({ id: 'rules', ok: true, level: 'info', title: 'Rules in .handoff/RULES.md are not synced yet', detail: 'Edit .handoff/RULES.md and run npx leftoff-ai sync-rules to update CLAUDE.md, AGENTS.md, and .cursor/rules/leftoff-rules.mdc.' })
      }
    }

    const memCheck = inspectMemoryOverflow(project, home !== undefined ? { home } : {})
    if (memCheck.status === 'over-limit') {
      checks.push({
        id: 'claude-memory',
        ok: true,
        level: 'info',
        title: `Claude Code MEMORY.md is over the 200-line / 25 KB limit (${memCheck.before.lines} lines, ${formatBytes(memCheck.before.bytes)})`,
        detail: 'Run npx leftoff-ai trim-memory to move overflow into .handoff/archive/claude-memory.md with a backup.',
      })
    }

    const digest = readText(path.join(project, '.github', 'workflows', 'leftoff-digest.yml'))
    if (!digest) checks.push({ id: 'digest', ok: true, level: 'info', title: 'No digest workflow', detail: 'Optional. Run npx leftoff-ai init --digest when you want a weekly Team brief in Slack.' })
    else if (!digest.includes('digest-gate')) checks.push({ id: 'digest', ok: false, title: 'The digest workflow is out of date', detail: 'Run npx leftoff-ai init --digest' })
    else checks.push({ id: 'digest', ok: true, title: 'Digest workflow matches this Leftoff' })

    const licensePath = path.join(project, '.handoff', 'state', 'license.json')
    if (!fs.existsSync(licensePath)) {
      checks.push({ id: 'license', ok: true, level: 'info', title: 'Pro sync is off', detail: 'That is normal. To turn it on, run npx leftoff-ai login <license-key>' })
    } else {
      let ok = false
      try {
        const parsed = JSON.parse(fs.readFileSync(licensePath, 'utf8'))
        ok = typeof parsed.key === 'string' && parsed.key.split('.').length >= 2
      } catch {
        ok = false
      }
      checks.push(ok
        ? { id: 'license', ok: true, title: 'A license is saved on this machine' }
        : { id: 'license', ok: false, title: 'The saved license is not a Leftoff key', detail: 'Run npx leftoff-ai login <license-key>' })
    }
  }
  return checks
}

export async function offerDigestSecrets({ tty, yes, prompt, gh, fetchImpl, log }) {
  log(digestSetupText().trimEnd())
  if (!tty || yes || typeof prompt !== 'function') return { stored: false, tested: false }
  const webhook = String(await prompt('Slack webhook URL, or enter to skip:') || '').trim()
  if (!webhook) return { stored: false, tested: false }
  if (typeof gh !== 'function') {
    log('gh is not logged in. Run: gh secret set SLACK_WEBHOOK_URL')
    log('Paste the webhook when gh asks. Do not put it in the repo.')
    return { stored: false, tested: false }
  }
  try {
    await gh(webhook)
  } catch {
    log('Could not store the webhook with gh. Run: gh secret set SLACK_WEBHOOK_URL')
    return { stored: false, tested: false }
  }
  log('Stored SLACK_WEBHOOK_URL with gh. The value was not printed.')
  const answer = String(await prompt('Send a test message to Slack? Type yes:') || '').trim()
  if (answer !== 'yes' || typeof fetchImpl !== 'function') return { stored: true, tested: false }
  await fetchImpl(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Leftoff test. The digest workflow can post here.' }),
  })
  log('Sent a test message.')
  return { stored: true, tested: true }
}
