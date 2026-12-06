import fs from 'node:fs'
import path from 'node:path'
import { initProject } from './commands/init.js'
import { INIT_CMD, LOCAL_CMD, applySave, formatStatus, inspectMemory, tidyMemory } from './hook/engine.js'
import { loadLicense, pullSync, runProCommand } from './hook/pro.js'
import { runTeamCommand } from './hook/team.js'
import { takeFreeTip, takeTip } from './hook/tips.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const HELP = `leftoff ${pkg.version}
Living project memory for Cursor and Claude Code.

No global install is required. After init, status, save, and tidy run offline
from the repo.

Usage
  ${INIT_CMD} init
  ${LOCAL_CMD} status [--json]
  ${LOCAL_CMD} save --did "what changed" --next "what is next"
  ${LOCAL_CMD} handoff --did "what changed" --next "what is next"
  ${LOCAL_CMD} tidy
  ${LOCAL_CMD} login <license-key>
  ${LOCAL_CMD} logout
  ${LOCAL_CMD} sync
  ${LOCAL_CMD} sync push
  ${LOCAL_CMD} sync pull
  ${LOCAL_CMD} sync auto on|off
  ${LOCAL_CMD} team status
  ${LOCAL_CMD} team claim
  ${LOCAL_CMD} team invite
  ${LOCAL_CMD} team join <invite-code>
  ${LOCAL_CMD} team portal

The same commands work as \`${INIT_CMD.split(' ')[1]}\` or \`leftoff\` when that
bin is on your PATH. status, save, and tidy make no network calls.
Sync runs only after login. A logged-in session pulls at the start and pushes
after .handoff changes, unless auto-sync is off.

save flags
  --did <text>         session note (required unless you only update the plan or a decision)
  --title <text>       short heading; defaults to --did
  --next <text>        repeatable; replaces the Now list
  --blocked <text>     repeatable; replaces Blocked
  --dont <text>        repeatable; replaces Don't redo
  --files <text>       repeatable; files touched, stored on the session entry
  --decision <text>    decision title
  --why <text>         why that decision
  --rejected <text>    what you did not pick
  --cwd <dir>          project directory (defaults to the current directory)

init is safe to re-run. It fills in missing memory files and merges agent
wiring. It does not overwrite notes you have already edited.

Times written by save are UTC.
`

function extractCwd(argv) {
  const rest = []
  let cwd = null
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--cwd' && argv[i + 1]) {
      cwd = argv[i + 1]
      i += 1
      continue
    }
    if (argv[i].startsWith('--cwd=')) {
      cwd = argv[i].slice(6)
      continue
    }
    rest.push(argv[i])
  }
  return { cwd, argv: rest }
}

function parseArgs(argv) {
  const flags = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') {
      flags._.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2)
      const eq = body.indexOf('=')
      if (eq !== -1) pushFlag(flags, body.slice(0, eq), body.slice(eq + 1))
      else if (argv[i + 1] != null && !argv[i + 1].startsWith('--')) pushFlag(flags, body, argv[++i])
      else flags[body] = true
    } else if (arg.startsWith('-') && arg.length === 2) flags[arg.slice(1)] = true
    else flags._.push(arg)
  }
  return flags
}

function pushFlag(flags, key, value) {
  if (flags[key] == null) flags[key] = value
  else if (Array.isArray(flags[key])) flags[key].push(value)
  else flags[key] = [flags[key], value]
}

function asList(value) {
  if (value == null || value === true) return []
  return Array.isArray(value) ? value.map(String) : [String(value)]
}

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

function printInit(root, result, log, warn) {
  const created = []
  const changed = []
  const skipped = []
  for (const item of result.actions) {
    const label = rel(root, item.file)
    if (item.action === 'created') created.push(label)
    else if (item.action === 'skipped') skipped.push(label)
    else if (item.action !== 'unchanged') changed.push(label)
  }
  log('leftoff')
  log('')
  if (created.length) {
    log('Created')
    for (const line of created) log(`  ${line}`)
    log('')
  }
  if (changed.length) {
    log('Updated')
    for (const line of changed) log(`  ${line}`)
    log('')
  }
  if (skipped.length) {
    log('Left alone')
    for (const line of skipped) log(`  ${line}`)
    log('')
  }
  if (!created.length && !changed.length) log('Already set up. Memory files were left as they are.')
  else log('Commit the .handoff markdown. Hook bookkeeping stays in .handoff/state/.')
  log('Next session: open the repo in Cursor or Claude Code.')
  log(`Check freshness any time with \`${LOCAL_CMD} status\`.`)
  for (const warning of result.warnings) warn(warning)
}

// One quiet line, only for a person at a terminal. Never used by hooks or the installed script.
function showTip(cwd, options, log) {
  const free = takeFreeTip(cwd, { env: options.env, isTTY: options.isTTY, now: options.tipNow })
  if (free) {
    log(free)
    return
  }
  const tip = takeTip(cwd, { env: options.env, isTTY: options.isTTY, now: options.tipNow })
  if (tip) log(tip)
}

async function restoreOnInit(cwd, options, log) {
  try {
    if (!loadLicense(cwd)) return
  } catch {
    return
  }
  try {
    const result = await pullSync(cwd, {
      fetchImpl: options.fetchImpl,
      endpoint: options.endpoint,
      timeout: options.timeout || 2000,
      pushMerges: true,
    })
    for (const note of result.notes) {
      if (/^(pulled|merged|kept) /.test(note)) log(note)
    }
  } catch {
    log('Could not download Pro notes. They will sync the next time you open the project.')
  }
}

export async function main(argv = [], options = {}) {
  const log = options.log || ((message) => process.stdout.write(`${message}\n`))
  const warn = options.warn || ((message) => process.stderr.write(`${message}\n`))
  const extracted = extractCwd(argv)
  const cwd = path.resolve(options.cwd || extracted.cwd || process.cwd())
  const flags = parseArgs(extracted.argv)
  if (flags.version || flags.v) {
    log(pkg.version)
    return 0
  }
  if (flags.help || flags.h || flags._.length === 0) {
    log(HELP.trimEnd())
    return flags._.length === 0 && !flags.help && !flags.h ? 0 : 0
  }

  const command = flags._[0]
  try {
    if (command === 'login' || command === 'logout' || command === 'sync') {
      return await runProCommand(cwd, command, flags, { log, warn })
    }
    if (command === 'team') {
      return await runTeamCommand(cwd, flags, { log, warn })
    }
    if (command === 'init') {
      printInit(cwd, initProject(cwd), log, warn)
      await restoreOnInit(cwd, options, log)
      showTip(cwd, options, log)
      return 0
    }
    if (command === 'status') {
      const report = inspectMemory(cwd, options.now)
      if (flags.json) log(JSON.stringify(report, null, 2))
      else {
        log(formatStatus(report).trimEnd())
        if (report.initialized) showTip(cwd, options, log)
      }
      return report.initialized ? 0 : 1
    }
    if (command === 'tidy') {
      const notes = tidyMemory(cwd)
      if (!notes.length) log('Memory is already within the caps.')
      else for (const note of notes) log(note)
      return 0
    }
    if (command === 'save' || command === 'handoff') {
      const result = applySave(cwd, {
        did: typeof flags.did === 'string' ? flags.did : '',
        title: typeof flags.title === 'string' ? flags.title : '',
        next: asList(flags.next),
        blocked: asList(flags.blocked),
        dont: asList(flags.dont),
        files: asList(flags.files),
        decision: typeof flags.decision === 'string' ? flags.decision : '',
        why: typeof flags.why === 'string' ? flags.why : '',
        rejected: typeof flags.rejected === 'string' ? flags.rejected : '',
        now: options.now,
      })
      for (const note of result.notes) log(note)
      return 0
    }
  } catch (error) {
    if (error.code === 'NOT_INIT' || error.code === 'USAGE') {
      warn(error.message)
      return 1
    }
    throw error
  }

  warn(`Unknown command \`${command}\`. See \`${INIT_CMD} --help\`.`)
  return 1
}
