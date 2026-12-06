// LEFTOFF_MANAGED — rewritten by `npx leftoff-ai init`. Runs offline. No global install.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
} from './hooks/engine.mjs'
import { readSaveStdin, runMcp } from './hooks/mcp.mjs'
import { runProCommand } from './hooks/pro.mjs'
import { runTeamCommand } from './hooks/team.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const HELP = `leftoff
Project memory for this repo. No global install and no network.

Usage
  ${LOCAL_CMD} status [--json]
  ${LOCAL_CMD} check [--json]
  ${LOCAL_CMD} brief [--json]
  ${LOCAL_CMD} search <query> [--json]
  ${LOCAL_CMD} import [--write]
  ${LOCAL_CMD} export [--write]
  ${LOCAL_CMD} digest [--daily]
  ${LOCAL_CMD} save --did "what changed" --next "what is next"
  ${LOCAL_CMD} mcp
  ${LOCAL_CMD} handoff --did "what changed"
  ${LOCAL_CMD} tidy
  ${LOCAL_CMD} login <license-key> [--recovery <code>]
  ${LOCAL_CMD} logout
  ${LOCAL_CMD} sync
  ${LOCAL_CMD} sync push
  ${LOCAL_CMD} sync pull
  ${LOCAL_CMD} sync auto on
  ${LOCAL_CMD} sync auto off
  ${LOCAL_CMD} sync key show
  ${LOCAL_CMD} sync key reset [--yes]
  ${LOCAL_CMD} team status
  ${LOCAL_CMD} team claim
  ${LOCAL_CMD} team invite
  ${LOCAL_CMD} team join <invite-code>
  ${LOCAL_CMD} team portal

Pro sync talks to the network only after login. status, save, and tidy never do. Team commands talk to the network.

save flags
  --did <text>         session note
  --title <text>       short heading; defaults to --did
  --next <text>        repeatable; replaces the Now list
  --blocked <text>     repeatable; replaces Blocked
  --dont <text>        repeatable; replaces Don't redo
  --files <text>       repeatable; files touched
  --decision <text>    decision title
  --why <text>         why that decision
  --rejected <text>    what you did not pick

Refresh the wiring with \`${INIT_CMD} init\`.
`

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

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const log = (message) => process.stdout.write(`${message}\n`)
  const warn = (message) => process.stderr.write(`${message}\n`)
  if (flags.help || flags.h || flags._.length === 0) {
    log(HELP.trimEnd())
    return 0
  }
  const command = flags._[0]
  try {
    if (command === 'login' || command === 'logout' || command === 'sync') {
      return await runProCommand(root, command, flags, { log, warn })
    }
    if (command === 'team') {
      return await runTeamCommand(root, flags, { log, warn })
    }
    if (command === 'init') {
      warn(`Wiring comes from the package. Run \`${INIT_CMD} init\`.`)
      return 1
    }
    if (command === 'status' || command === 'check') {
      const report = inspectMemory(root)
      if (command === 'check') {
        if (!report.initialized) {
          warn('No project memory in this directory.')
          return 1
        }
        if (flags.json) log(JSON.stringify({ warnings: report.drift }, null, 2))
        else if (report.drift.length) for (const warning of report.drift) log(warning)
        else log('Notes match the repo.')
        return 0
      }
      if (flags.json) log(JSON.stringify(report, null, 2))
      else log(formatStatus(report).trimEnd())
      return report.initialized ? 0 : 1
    }
    if (command === 'brief') {
      const report = briefReport(root)
      if (flags.json) log(JSON.stringify(report, null, 2))
      else log(report.text.trimEnd())
      return 0
    }
    if (command === 'search') {
      const result = searchNotes(root, flags._.slice(1).join(' '))
      if (flags.json) log(JSON.stringify(result, null, 2))
      else log(formatSearch(result).trimEnd())
      return 0
    }
    if (command === 'import') {
      const plan = planImport(root, { claudeMem: typeof flags['claude-mem'] === 'string' ? flags['claude-mem'] : undefined })
      if (!plan.sources.length) {
        log('No local memory found to import.')
        return 0
      }
      if (!flags.write) {
        log('Dry run. Pass --write to add these notes.')
        for (const source of plan.sources) log(`${source.kind}  ${source.file}`)
        log('')
        log(plan.block.trimEnd())
        return 0
      }
      const result = applyImport(root, plan)
      log(result.changed
        ? `Imported ${plan.sources.length} source${plan.sources.length === 1 ? '' : 's'}.`
        : 'Nothing changed.')
      return 0
    }
    if (command === 'export') {
      const targets = []
      if (flags.agents || !flags.claude) targets.push('AGENTS.md')
      if (flags.claude || !flags.agents) targets.push('CLAUDE.md')
      if (!flags.write) {
        log('Dry run. Pass --write to update the marked notes block.')
        log(planExport(root).block.trimEnd())
        return 0
      }
      const result = applyExport(root, targets)
      if (!result.written.length) log('Notes blocks already match.')
      else for (const file of result.written) log(`updated ${file}`)
      return 0
    }
    if (command === 'digest') {
      log(buildDigest(root, { daily: Boolean(flags.daily) }).text.trimEnd())
      return 0
    }
    if (command === 'digest-gate') {
      log(JSON.stringify(digestGateFromFlags(flags)))
      return 0
    }
    if (command === 'tidy') {
      const notes = tidyMemory(root)
      if (!notes.length) log('Memory is already within the caps.')
      else for (const note of notes) log(note)
      return 0
    }
    if (command === 'mcp') {
      if (flags._[1]) {
        warn(`Usage: ${LOCAL_CMD} mcp`)
        return 1
      }
      return runMcp(root)
    }
    if (command === 'save' || command === 'handoff') {
      const hasFlags = flags.did || flags.next || flags.decision || flags.blocked || flags.dont
      let stdinSave = {}
      if (!hasFlags && !process.stdin.isTTY) stdinSave = await readSaveStdin(process.stdin)
      const pick = (flag, fromStdin) => (typeof flag === 'string' ? flag : fromStdin || '')
      const result = applySave(root, {
        did: pick(flags.did, stdinSave.did),
        title: pick(flags.title, stdinSave.title),
        next: asList(flags.next).length ? asList(flags.next) : asList(stdinSave.next),
        blocked: asList(flags.blocked).length ? asList(flags.blocked) : asList(stdinSave.blocked),
        dont: asList(flags.dont).length ? asList(flags.dont) : asList(stdinSave.dont),
        plan: asList(flags.now).length ? asList(flags.now) : asList(stdinSave.now),
        files: asList(flags.files).length ? asList(flags.files) : asList(stdinSave.files),
        decision: pick(flags.decision, stdinSave.decision),
        why: pick(flags.why, stdinSave.why),
        rejected: pick(flags.rejected, stdinSave.rejected),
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
  warn(`Unknown command \`${command}\`. See \`${LOCAL_CMD} --help\`.`)
  return 1
}

main().then((code) => {
  process.exit(code)
}).catch((error) => {
  process.stderr.write(`leftoff: ${error.message}\n`)
  process.exit(1)
})
