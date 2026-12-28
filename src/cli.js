import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { initProject } from './commands/init.js'
import {
  INIT_CMD,
  LOCAL_CMD,
  applyExport,
  applyImport,
  applySave,
  briefReport,
  buildDigest,
  digestGateFromFlags,
  formatSearch,
  formatStatus,
  inspectMemory,
  planExport,
  planImport,
  searchNotes,
  tidyMemory,
} from './hook/engine.js'
import { findProjectRoot, readSaveStdin, runMcp } from './hook/mcp.js'
import { loadLicense, pullSync, runProCommand } from './hook/pro.js'
import { runTeamCommand, teamDoctorChecks } from './hook/team.js'
import { hintsEnabled, setHints, takeHint, takeNewsletterLine } from './hook/tips.js'
import { CODEX_GLOBAL_NOTE, WINDSURF_LEGACY_NOTE, formatMcpNotes, installMcp } from './mcp/install.js'
import { detectCodex, detectWindsurf } from './lib/tools.js'
import { formatTrimMemory, trimMemory, undoTrimMemory } from './lib/memory-overflow.js'
import { formatSyncRules, inspectRulesSync, syncRules } from './lib/rules.js'
import {
  commandHelp,
  detectTools,
  formatDoctor,
  inspectDoctor,
  nextStepText,
  offerDigestSecrets,
  suggestCommand,
  suggestFlag,
  useColor,
  welcomeText,
} from './lib/guide.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const HELP = `leftoff ${pkg.version}
Living project memory for Cursor and Claude Code.

No global install is required. After init, status, save, and tidy run offline
from the repo.

Usage
  ${INIT_CMD} init [--mcp] [--codex] [--windsurf] [--digest]
  ${INIT_CMD} mcp
  ${INIT_CMD} mcp install
  ${LOCAL_CMD} status [--json]
  ${LOCAL_CMD} check [--json]
  ${LOCAL_CMD} brief [--json]
  ${LOCAL_CMD} search <query> [--json]
  ${LOCAL_CMD} import [--write]
  ${LOCAL_CMD} export [--write]
  ${LOCAL_CMD} sync-rules [--check] [--json]
  ${LOCAL_CMD} trim-memory [--dry-run] [--check] [--undo] [--file <path>] [--json]
  ${LOCAL_CMD} digest [--daily]
  ${LOCAL_CMD} doctor [--fix]
  ${LOCAL_CMD} save --did "what changed" --next "what is next"
  ${LOCAL_CMD} handoff --did "what changed" --next "what is next"
  ${LOCAL_CMD} tidy
  ${LOCAL_CMD} login <license-key> [--recovery <code>]
  ${LOCAL_CMD} logout
  ${LOCAL_CMD} sync
  ${LOCAL_CMD} sync push [--force]
  ${LOCAL_CMD} sync pull [--force]
  ${LOCAL_CMD} sync auto on|off
  ${LOCAL_CMD} sync key show
  ${LOCAL_CMD} sync key reset [--yes]
  ${LOCAL_CMD} hints [on|off]
  ${LOCAL_CMD} team status
  ${LOCAL_CMD} team claim
  ${LOCAL_CMD} team invite [--email <address>] [--expires 7d]
  ${LOCAL_CMD} team join <invite-code> [--email <address>]
  ${LOCAL_CMD} team members
  ${LOCAL_CMD} team remove <member> [--rotate]
  ${LOCAL_CMD} team revoke <invite-id>
  ${LOCAL_CMD} team transfer <member>
  ${LOCAL_CMD} team rotate-key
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

save also reads one JSON object from stdin when you pass no save flags:
  {"did":"what changed","next":["what is next"]}

init is safe to re-run. It fills in missing memory files and merges agent
wiring. It does not overwrite notes you have already edited.
init --mcp also adds the local MCP server for Claude Code, Cursor, and Codex.
init --codex sets up Codex, including its MCP server in .codex/config.toml.
init --windsurf sets up Windsurf (now Devin Desktop): .devin/hooks.v1.json and
.devin/mcp_config.json. Plain init does this on its own when it finds Windsurf.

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
      else if (body !== 'force' && argv[i + 1] != null && !argv[i + 1].startsWith('--')) pushFlag(flags, body, argv[++i])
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

function readMaybe(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

// Plain next steps for the tools Leftoff cannot finish setting up on its own.
function toolSteps({ codex, windsurf, legacy, mcpTools }) {
  const lines = []
  if (codex) {
    lines.push('')
    lines.push('Codex: one step only you can do. Codex ignores project hooks and .codex/config.toml until you trust this folder.')
    lines.push('  1. Open Codex in this repo and answer yes when it asks to trust the folder (or run `codex exec --trust` once here).')
    lines.push('  2. Type /hooks and trust the Leftoff hooks (SessionStart, PreCompact, Stop).')
    lines.push('  Leftoff did not change ~/.codex.')
  }
  if (windsurf) {
    lines.push('')
    lines.push('Windsurf (now Devin Desktop): reads AGENTS.md as an always-on rule and runs .devin/hooks.v1.json, so a new agent session starts with the notes.')
    if (mcpTools.includes('windsurf')) lines.push('  The Leftoff MCP server is in .devin/mcp_config.json. Devin asks before it runs an MCP tool unless you allow it.')
    else lines.push('  For the Leftoff MCP tools too, run `npx leftoff-ai init --windsurf`.')
    if (legacy) lines.push(`  ${WINDSURF_LEGACY_NOTE}`)
  }
  if (lines.length) lines.push('')
  return lines
}

function printInit(root, result, log, warn) {
  const created = []
  const changed = []
  const skipped = []
  const backups = []
  for (const item of result.actions) {
    const label = rel(root, item.file)
    if (item.action === 'created') created.push(label)
    else if (item.action === 'skipped') skipped.push(label)
    else if (item.action === 'backup') backups.push(label)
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
  if (backups.length) {
    log('Backed up first (the file as it was before Leftoff changed it)')
    for (const line of backups) log(`  ${line}`)
    log('')
  }
  if (skipped.length) {
    log('Left alone')
    for (const line of skipped) log(`  ${line}`)
    log('')
  }
  if (!created.length && !changed.length) log('Already set up. Memory files were left as they are.')
  else log('Commit the .handoff markdown. Hook bookkeeping stays in .handoff/state/.')
  for (const warning of result.warnings) warn(warning)
}

// One quiet upgrade hint, only for a person at a terminal, at most once a day. Never used by hooks
// or the installed script. See src/hook/tips.js for the rules.
function showHint(cwd, options, log, trigger, extra = {}) {
  const hint = takeHint(cwd, { trigger, env: options.env, isTTY: options.isTTY, now: options.tipNow, ...extra })
  if (hint) log(hint)
}

function hasLicense(cwd) {
  try {
    return Boolean(loadLicense(cwd))
  } catch {
    return true
  }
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
      if (/^(pulled|merged|kept|saved) /.test(note)) log(note)
    }
  } catch (error) {
    if (error.code === 'KEY_MISMATCH' || error.guard) {
      log(error.message)
      return
    }
    log('Could not download Pro notes. They will sync the next time you open the project.')
  }
}

const KNOWN_FLAGS = new Set([
  'help', 'h', 'version', 'v', 'json', 'yes', 'fix', 'mcp', 'digest', 'write', 'daily',
  'did', 'title', 'next', 'now', 'blocked', 'dont', 'files', 'decision', 'why', 'rejected',
  'recovery', 'agents', 'claude', 'email', 'claude-mem', 'no-color', 'color',
  'body', 'status', 'no-license', 'network-error', 'force', 'codex', 'windsurf', 'check', 'dry-run', 'undo', 'file',
])

function unknownFlag(flags) {
  return Object.keys(flags).find((key) => key !== '_' && !KNOWN_FLAGS.has(key)) || null
}

// Team invite flags: `team invite --expires 7d`, `team remove <member> --rotate`.
for (const flag of ['expires', 'rotate']) KNOWN_FLAGS.add(flag)

export async function main(argv = [], options = {}) {
  const log = options.log || ((message) => process.stdout.write(`${message}\n`))
  const warn = options.warn || ((message) => process.stderr.write(`${message}\n`))
  const nodeMajor = Number(String(process.versions.node).split('.')[0])
  if (nodeMajor < 18) {
    warn(`Leftoff needs Node 18 or newer. This is Node ${process.versions.node}. Install it from https://nodejs.org and run this again.`)
    return 1
  }
  const extracted = extractCwd(argv)
  const start = path.resolve(options.cwd || extracted.cwd || process.cwd())
  const flags = parseArgs(extracted.argv)
  if (flags.version || flags.v) {
    log(pkg.version)
    return 0
  }
  const tty = options.isTTY != null ? Boolean(options.isTTY) : Boolean(process.stdin.isTTY)
  const command = flags._[0]
  if ((flags.help || flags.h) && command && commandHelp(command)) {
    log(commandHelp(command).trimEnd())
    return 0
  }
  if (flags.help || flags.h) {
    log(HELP.trimEnd())
    return 0
  }
  const badFlag = unknownFlag(flags)
  if (badFlag) {
    const guess = suggestFlag(badFlag)
    const dashed = `${badFlag.length === 1 ? '-' : '--'}${badFlag}`
    const example = command ? `${INIT_CMD} ${command} --help` : `${INIT_CMD} --help`
    warn(guess
      ? `Unknown flag \`${dashed}\`. Did you mean \`--${guess}\`?\nRun \`${example}\`.`
      : `Unknown flag \`${dashed}\`. Run \`${example}\` to see the flags.`)
    return 1
  }
  const mcpServer = command === 'mcp' && !flags._[1]
  const located = path.resolve(findProjectRoot(start))
  const cwd = located
  if (!mcpServer && located !== start) {
    log(`Using ${located}`)
    log('That is the git root, where Leftoff keeps the notes.')
  }
  if (!command) {
    if (!fs.existsSync(path.join(cwd, '.handoff', 'NEXT.md'))) {
      log(welcomeText().trimEnd())
      return 0
    }
    log(formatStatus(inspectMemory(cwd, options.now)).trimEnd())
    log(nextStepText().trimEnd())
    return 0
  }
  try {
    if (command === 'hints') {
      const choice = flags._[1] || 'status'
      if (choice === 'off' || choice === 'on') {
        setHints(cwd, choice === 'on', { env: options.env })
        log(choice === 'on'
          ? 'Upgrade hints are on. They show at most once a day, only in a terminal.'
          : 'Upgrade hints are off. Turn them back on with `npx leftoff-ai hints on`.')
        return 0
      }
      if (choice !== 'status') {
        warn('Usage: hints [on|off]')
        return 1
      }
      log(hintsEnabled(cwd, options.env)
        ? 'Upgrade hints are on. They show at most once a day, only in a terminal. Turn them off with `npx leftoff-ai hints off`, or set LEFTOFF_NO_TIPS=1.'
        : 'Upgrade hints are off. Turn them back on with `npx leftoff-ai hints on`.')
      return 0
    }
    if (command === 'login' || command === 'logout' || command === 'sync') {
      const code = await runProCommand(cwd, command, flags, {
        log,
        warn,
        isTTY: Boolean(process.stdin.isTTY),
        prompt: (question) => new Promise((resolve) => {
          const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
          rl.question(`${question} `, (answer) => {
            rl.close()
            resolve(answer)
          })
        }),
      })
      // `sync` with no key: say what sync is and what it costs, once a day at most.
      if (command === 'sync' && code === 1 && ['both', 'push', 'pull'].includes(flags._[1] || 'both') && !hasLicense(cwd)) {
        showHint(cwd, options, log, 'sync')
      }
      return code
    }
    if (command === 'team') {
      return await runTeamCommand(cwd, flags, { log, warn })
    }
    if (command === 'init') {
      const found = detectTools(cwd)
      const env = options.env || process.env
      const codex = detectCodex(cwd, env)
      const windsurf = detectWindsurf(cwd, env)
      const wantWindsurf = Boolean(flags.windsurf) || windsurf.found
      printInit(cwd, initProject(cwd, {
        mcp: Boolean(flags.mcp),
        digest: Boolean(flags.digest),
        codex: Boolean(flags.codex),
        windsurf: wantWindsurf,
      }), log, warn)
      const mcpTools = flags.mcp ? ['claude', 'cursor', 'codex'] : []
      if (flags.codex && !mcpTools.includes('codex')) mcpTools.push('codex')
      if (flags.windsurf || (flags.mcp && wantWindsurf)) mcpTools.push('windsurf')
      // Refresh a Codex or Windsurf MCP entry Leftoff wrote before, so an upgrade fixes it in place.
      const refresh = []
      if (!mcpTools.includes('codex') && readMaybe(path.join(cwd, '.codex', 'config.toml')).includes('# leftoff:start')) refresh.push('codex')
      if (!mcpTools.includes('windsurf') && readMaybe(path.join(cwd, '.devin', 'mcp_config.json')).includes('leftoff.mjs')) refresh.push('windsurf')
      if (mcpTools.length || refresh.length) {
        const notes = installMcp(cwd, { tools: [...mcpTools, ...refresh] })
        const shown = notes.filter((note) => mcpTools.length || note.action !== 'unchanged')
        if (shown.length) {
          log('MCP server')
          for (const line of formatMcpNotes(shown)) log(`  ${line}`)
        }
        if (mcpTools.includes('codex')) log(CODEX_GLOBAL_NOTE)
      }
      await restoreOnInit(cwd, options, log)
      for (const line of toolSteps({ codex: Boolean(flags.codex) || codex.found, windsurf: wantWindsurf, legacy: windsurf.legacy, mcpTools })) log(line)
      const wired = wantWindsurf ? 'Claude Code, Cursor, Codex, and Windsurf' : 'Claude Code, Cursor, and Codex'
      log(found.length
        ? `Found ${found.join(', ')} here. Leftoff wired ${wired}.`
        : `No agent tool config was here yet. Leftoff wired ${wired}, so whichever you open next will see the notes.`)
      log(nextStepText().trimEnd())
      if (flags.digest) {
        await offerDigestSecrets({
          tty,
          yes: Boolean(flags.yes),
          prompt: (question) => new Promise((resolve) => {
            const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
            rl.question(`${question} `, (answer) => {
              rl.close()
              resolve(answer)
            })
          }),
          gh: tty && !flags.yes ? ghSecretSetter(warn) : null,
          fetchImpl: options.fetchImpl,
          log,
        })
      }
      showHint(cwd, options, log, 'init', { mcpHint: !flags.mcp })
      // One line, once per person, terminal only. See takeNewsletterLine in src/hook/tips.js.
      const newsletter = takeNewsletterLine(cwd, { env: options.env, isTTY: options.isTTY })
      if (newsletter) log(newsletter)
      return 0
    }
    if (command === 'doctor') {
      const color = useColor(tty, options.env || process.env)
      if (flags.fix) {
        initProject(cwd, {})
        if (inspectRulesSync(cwd).anySynced) syncRules(cwd)
      }
      const checks = inspectDoctor(cwd, { version: pkg.version })
      checks.push(...await teamDoctorChecks(cwd, { fetchImpl: options.fetchImpl }))
      if (flags.json) log(JSON.stringify(checks, null, 2))
      else log(formatDoctor(checks, { color }).trimEnd())
      return checks.some((check) => !check.ok && check.level !== 'info') ? 1 : 0
    }
    if (command === 'mcp') {
      if (flags._[1] === 'install') {
        const wantWindsurf = Boolean(flags.windsurf) || detectWindsurf(cwd, options.env || process.env).found
        printInit(cwd, initProject(cwd, { mcp: true, windsurf: wantWindsurf }), log, warn)
        const tools = ['claude', 'cursor', 'codex', ...(wantWindsurf ? ['windsurf'] : [])]
        for (const line of formatMcpNotes(installMcp(cwd, { tools }))) log(line)
        log(CODEX_GLOBAL_NOTE)
        return 0
      }
      if (flags._[1]) {
        warn('Usage: mcp [install]')
        return 1
      }
      return runMcp(findProjectRoot(options.cwd || extracted.cwd || cwd))
    }
    if (command === 'status' || command === 'check') {
      const report = inspectMemory(cwd, options.now)
      if (command === 'check') {
        if (!report.initialized) {
          warn(`No project memory in this directory. Run \`${INIT_CMD} init\` to create it.`)
          return 1
        }
        if (flags.json) log(JSON.stringify({ warnings: report.drift }, null, 2))
        else if (report.drift.length) for (const warning of report.drift) log(warning)
        else log('Notes match the repo.')
        return 0
      }
      if (flags.json) log(JSON.stringify(report, null, 2))
      else {
        log(formatStatus(report).trimEnd())
        if (report.initialized) showHint(cwd, options, log, 'status')
      }
      return report.initialized ? 0 : 1
    }
    if (command === 'brief') {
      const report = briefReport(cwd)
      if (flags.json) log(JSON.stringify(report, null, 2))
      else log(report.text.trimEnd())
      return 0
    }
    if (command === 'search') {
      const result = searchNotes(cwd, flags._.slice(1).join(' '))
      if (flags.json) log(JSON.stringify(result, null, 2))
      else log(formatSearch(result).trimEnd())
      return 0
    }
    if (command === 'import') {
      const plan = planImport(cwd, { claudeMem: typeof flags['claude-mem'] === 'string' ? flags['claude-mem'] : undefined })
      for (const line of plan.warnings) warn(line)
      if (!plan.sources.length) {
        log('No local memory found to import.')
        return 0
      }
      if (!flags.write) {
        log('Dry run. Pass --write to add these notes.')
        for (const source of plan.sources) log(`${source.kind}  ${source.file}${source.parts ? ` (part ${source.part} of ${source.parts})` : ''}`)
        log('')
        log(plan.block.trimEnd())
        return 0
      }
      const result = applyImport(cwd, plan)
      log(result.changed
        ? `Imported ${plan.count} source${plan.count === 1 ? '' : 's'}.`
        : 'Nothing changed.')
      return 0
    }
    if (command === 'sync-rules') {
      const report = syncRules(cwd, { check: Boolean(flags.check) })
      if (flags.json) log(JSON.stringify(report, null, 2))
      else log(formatSyncRules(report, { fixCommand: `${INIT_CMD} sync-rules` }).trimEnd())
      return report.inSync ? 0 : 1
    }
    if (command === 'trim-memory') {
      const home = options.env && 'HOME' in options.env ? options.env.HOME : undefined
      const file = typeof flags.file === 'string' ? flags.file : undefined
      const cmdLabel = `${INIT_CMD} trim-memory`
      const searchLabel = `${INIT_CMD} search`
      if (flags.undo) {
        const report = undoTrimMemory(cwd, { file, home })
        if (flags.json) log(JSON.stringify(report, null, 2))
        else log(formatTrimMemory(report, { command: cmdLabel, searchCommand: searchLabel }).trimEnd())
        return report.restored ? 0 : 1
      }
      const report = trimMemory(cwd, {
        file,
        home,
        dryRun: Boolean(flags['dry-run']),
        check: Boolean(flags.check),
        now: options.now,
      })
      if (flags.json) log(JSON.stringify(report, null, 2))
      else if (report.status === 'missing' && report.explicit) warn(formatTrimMemory(report, { command: cmdLabel, searchCommand: searchLabel }).trimEnd())
      else log(formatTrimMemory(report, { command: cmdLabel, searchCommand: searchLabel }).trimEnd())
      if (report.status === 'missing' && report.explicit) return 1
      if (report.status === 'check-failed') return 1
      return 0
    }
    if (command === 'export') {
      const targets = []
      if (flags.agents || !flags.claude) targets.push('AGENTS.md')
      if (flags.claude || !flags.agents) targets.push('CLAUDE.md')
      if (!flags.write) {
        log('Dry run. Pass --write to update the marked notes block.')
        log(planExport(cwd).block.trimEnd())
        return 0
      }
      const result = applyExport(cwd, targets)
      if (!result.written.length) log('Notes blocks already match.')
      else for (const file of result.written) log(`updated ${file}`)
      return 0
    }
    if (command === 'digest') {
      const result = buildDigest(cwd, { daily: Boolean(flags.daily), now: options.now })
      log(result.text.trimEnd())
      return 0
    }
    if (command === 'digest-gate') {
      log(JSON.stringify(digestGateFromFlags(flags)))
      return 0
    }
    if (command === 'tidy') {
      const notes = tidyMemory(cwd)
      if (!notes.length) log('Memory is already within the caps.')
      else for (const note of notes) log(note)
      return 0
    }
    if (command === 'save' || command === 'handoff') {
      const hasFlags = flags.did || flags.next || flags.now || flags.decision || flags.blocked || flags.dont
      let stdinSave = {}
      if (!hasFlags && options.cwd == null && options.readStdin !== false && !process.stdin.isTTY) {
        stdinSave = await readSaveStdin(process.stdin)
      }
      const pick = (flag, fromStdin) => (typeof flag === 'string' ? flag : fromStdin || '')
      const result = applySave(cwd, {
        did: pick(flags.did, stdinSave.did),
        title: pick(flags.title, stdinSave.title),
        next: asList(flags.next).length ? asList(flags.next) : asList(stdinSave.next),
        plan: asList(flags.now).length ? asList(flags.now) : asList(stdinSave.now),
        blocked: asList(flags.blocked).length ? asList(flags.blocked) : asList(stdinSave.blocked),
        dont: asList(flags.dont).length ? asList(flags.dont) : asList(stdinSave.dont),
        files: asList(flags.files).length ? asList(flags.files) : asList(stdinSave.files),
        decision: pick(flags.decision, stdinSave.decision),
        why: pick(flags.why, stdinSave.why),
        rejected: pick(flags.rejected, stdinSave.rejected),
        now: options.now,
      })
      for (const note of result.notes) log(note)
      return 0
    }
  } catch (error) {
    const debug = options.env?.LEFTOFF_DEBUG || options.env?.DEBUG || process.env.LEFTOFF_DEBUG || process.env.DEBUG
    if (error.code === 'NOT_INIT') {
      warn(`${error.message}\nFix: run \`${INIT_CMD} init\` in this project.`)
      return 1
    }
    if (error.code === 'USAGE') {
      warn(`${error.message}\nRun \`${INIT_CMD} ${command} --help\` for an example.`)
      return 1
    }
    warn(error.message || 'Leftoff hit a problem.')
    if (debug) warn(error.stack || '')
    else warn('Run it again with LEFTOFF_DEBUG=1 if you need the details.')
    return 1
  }

  const guess = suggestCommand(command)
  warn(guess
    ? `Unknown command \`${command}\`. Did you mean \`${guess}\`?\nRun \`${INIT_CMD} ${guess} --help\`.`
    : `Unknown command \`${command}\`. Run \`${INIT_CMD} --help\` to see the commands.`)
  return 1
}

function ghSecretSetter(warn) {
  return (value) => new Promise((resolve, reject) => {
    let child
    try {
      child = spawn('gh', ['secret', 'set', 'SLACK_WEBHOOK_URL'], { stdio: ['pipe', 'ignore', 'ignore'] })
    } catch (error) {
      warn('gh is not available. Run: gh secret set SLACK_WEBHOOK_URL')
      reject(error)
      return
    }
    child.stdin.end(String(value))
    child.on('error', (error) => {
      warn('gh is not available. Run: gh secret set SLACK_WEBHOOK_URL')
      reject(error)
    })
    child.on('close', (code) => {
      if (code !== 0) {
        warn('gh secret set did not succeed. Run it yourself. The webhook was not printed.')
        reject(new Error('gh'))
        return
      }
      resolve()
    })
  })
}
