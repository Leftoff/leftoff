import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  agentsSection,
  CLAUDE_COMMAND,
  CLAUDE_SECTION,
  CURSOR_COMMAND,
  GITIGNORE_BLOCK,
  RULE_MDC,
} from '../lib/copy.js'
import { mergeClaudeHooks, mergeCodexHooks, mergeCursorHooks, mergeDevinHooks, mergeHashBlock, mergeJsonFile, mergeMarked, removeMarked } from '../lib/merge.js'
import { mcpAlreadyInstalled } from '../mcp/install.js'
import { DEFAULT_CONFIG, TEMPLATES } from '../hook/engine.js'
import { RULES_TEMPLATE } from '../lib/rules.js'

const HOOK_SOURCE = fileURLToPath(new URL('../hook/', import.meta.url))

function packageVersion() {
  try {
    const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
    return /^[0-9A-Za-z.+-]+$/.test(String(version)) ? String(version) : '0.0.0-dev'
  } catch {
    return '0.0.0-dev'
  }
}

function ensureNewline(text) {
  return text.endsWith('\n') ? text : `${text}\n`
}

function writeIfMissing(file, contents) {
  if (fs.existsSync(file)) return 'unchanged'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ensureNewline(contents))
  return 'created'
}

function writeManaged(file, contents) {
  const text = ensureNewline(contents)
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return 'created'
  }
  const current = fs.readFileSync(file, 'utf8')
  const managed = current.includes('LEFTOFF_MANAGED') || current.includes('<!-- leftoff:start -->')
  if (!managed) return 'skipped'
  if (current === text) return 'unchanged'
  fs.writeFileSync(file, text)
  return 'updated'
}

function mergeText(file, produce) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const next = produce(current)
  if (!current) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, ensureNewline(next))
    return 'created'
  }
  if (current === next) return 'unchanged'
  fs.writeFileSync(file, next.endsWith('\n') ? next : `${next}\n`)
  return 'merged'
}

function installHooks(root, actions, warnings) {
  const destDir = path.join(root, '.handoff', 'hooks')
  const hookFile = path.join(destDir, 'leftoff-hook.mjs')
  const engineFile = path.join(destDir, 'engine.mjs')
  const hookOwned = fs.existsSync(hookFile) && !fs.readFileSync(hookFile, 'utf8').includes('LEFTOFF_MANAGED')
  const engineOwned = fs.existsSync(engineFile) && !fs.readFileSync(engineFile, 'utf8').includes('LEFTOFF_MANAGED')
  const localFile = path.join(root, '.handoff', 'leftoff.mjs')
  const localCli = fs.readFileSync(path.join(HOOK_SOURCE, 'project-cli.js'), 'utf8')
  actions.push({ file: localFile, action: writeManaged(localFile, localCli) })
  const coreSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'pro-core.js'), 'utf8')
  const proSrc = fs.readFileSync(path.join(HOOK_SOURCE, 'pro.js'), 'utf8')
    .replaceAll("from '../lib/pro-core.js'", "from './pro-core.mjs'")
    .replaceAll("from '../lib/sync-key.js'", "from './sync-key.mjs'")
    .replaceAll("from '../lib/team-keys.js'", "from './team-keys.mjs'")
    .replaceAll("from './engine.js'", "from './engine.mjs'")
  const syncKeySrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'sync-key.js'), 'utf8')
  const teamSrc = fs.readFileSync(path.join(HOOK_SOURCE, 'team.js'), 'utf8')
    .replaceAll("from './pro.js'", "from './pro.mjs'")
    .replaceAll("from '../lib/sync-key.js'", "from './sync-key.mjs'")
    .replaceAll("from '../lib/team-keys.js'", "from './team-keys.mjs'")
  const teamKeysSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'team-keys.js'), 'utf8')
  actions.push({ file: path.join(destDir, 'team-keys.mjs'), action: writeManaged(path.join(destDir, 'team-keys.mjs'), teamKeysSrc) })
  actions.push({ file: path.join(destDir, 'pro-core.mjs'), action: writeManaged(path.join(destDir, 'pro-core.mjs'), coreSrc) })
  actions.push({ file: path.join(destDir, 'sync-key.mjs'), action: writeManaged(path.join(destDir, 'sync-key.mjs'), syncKeySrc) })
  actions.push({ file: path.join(destDir, 'pro.mjs'), action: writeManaged(path.join(destDir, 'pro.mjs'), proSrc) })
  actions.push({ file: path.join(destDir, 'team.mjs'), action: writeManaged(path.join(destDir, 'team.mjs'), teamSrc) })
  const mcpSrc = fs.readFileSync(path.join(HOOK_SOURCE, 'mcp.js'), 'utf8')
    .replaceAll("from './engine.js'", "from './engine.mjs'")
    .replaceAll("from './pro.js'", "from './pro.mjs'")
    .replaceAll("from '../lib/sync-key.js'", "from './sync-key.mjs'")
    .replace("const BUNDLED_VERSION = '0.0.0-dev'", `const BUNDLED_VERSION = '${packageVersion()}'`)
  actions.push({ file: path.join(destDir, 'mcp.mjs'), action: writeManaged(path.join(destDir, 'mcp.mjs'), mcpSrc) })
  const rulesSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'rules.js'), 'utf8')
  actions.push({ file: path.join(destDir, 'rules.mjs'), action: writeManaged(path.join(destDir, 'rules.mjs'), rulesSrc) })
  const memoryOverflowSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'memory-overflow.js'), 'utf8')
  actions.push({ file: path.join(destDir, 'memory-overflow.mjs'), action: writeManaged(path.join(destDir, 'memory-overflow.mjs'), memoryOverflowSrc) })
  const guideSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'guide.js'), 'utf8')
    .replaceAll("from './rules.js'", "from './rules.mjs'")
    .replaceAll("from './memory-overflow.js'", "from './memory-overflow.mjs'")
  actions.push({ file: path.join(destDir, 'guide.mjs'), action: writeManaged(path.join(destDir, 'guide.mjs'), guideSrc) })
  if (hookOwned || engineOwned) {
    actions.push({ file: hookFile, action: 'skipped' }, { file: engineFile, action: 'skipped' })
    warnings.push('Left .handoff/hooks alone. Those scripts are not marked LEFTOFF_MANAGED.')
    return
  }
  const engineSrc = fs.readFileSync(path.join(HOOK_SOURCE, 'engine.js'), 'utf8')
    .replaceAll("from '../lib/local-tools.js'", "from './local-tools.mjs'")
    .replaceAll("from '../lib/next-log.js'", "from './next-log.mjs'")
    .replaceAll("from '../lib/search.js'", "from './search.mjs'")
    .replaceAll("from '../lib/transfer.js'", "from './transfer.mjs'")
    .replaceAll("from '../lib/digest.js'", "from './digest.mjs'")
  const localToolsSrc = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', 'local-tools.js'), 'utf8')
  const bundled = ['next-log.js', 'search.js', 'transfer.js', 'digest.js']
  const hookSrc = fs.readFileSync(path.join(HOOK_SOURCE, 'leftoff-hook.js'), 'utf8')
    .replaceAll("from './engine.js'", "from './engine.mjs'")
    .replaceAll("from './pro.js'", "from './pro.mjs'")
  actions.push({ file: path.join(destDir, 'local-tools.mjs'), action: writeManaged(path.join(destDir, 'local-tools.mjs'), localToolsSrc) })
  for (const name of bundled) {
    const src = fs.readFileSync(path.join(HOOK_SOURCE, '..', 'lib', name), 'utf8')
      .replaceAll("from './next-log.js'", "from './next-log.mjs'")
    const dest = path.join(destDir, name.replace(/\.js$/, '.mjs'))
    actions.push({ file: dest, action: writeManaged(dest, src) })
  }
  actions.push({ file: engineFile, action: writeManaged(engineFile, engineSrc) })
  actions.push({ file: hookFile, action: writeManaged(hookFile, hookSrc) })
}

const JSON_FIX = {
  'invalid JSON': 'it is invalid JSON. Fix the JSON (a missing comma or quote is the usual cause) or delete the file',
  'JSON root is not an object': 'its top level is not a JSON object. Make it start with { and end with }, or delete the file',
}

function recordJson(root, file, mergeFn, actions, warnings, rerun = 'npx leftoff-ai init') {
  const result = mergeJsonFile(file, mergeFn)
  const name = path.relative(root, file).split(path.sep).join('/')
  actions.push({ file, action: result.action === 'merged' ? 'merged' : result.action })
  if (result.backup) actions.push({ file: result.backup, action: 'backup' })
  if (result.action === 'skipped') {
    const why = JSON_FIX[result.reason] || `${result.reason}. Fix that value or delete the file`
    warnings.push(`Left ${name} alone: ${why}, then run \`${rerun}\` again.`)
  } else if (result.lossy) {
    warnings.push(`Rewrote ${name} and kept the original next to it as ${name}.leftoff-backup. Comments in that file are not preserved.`)
  }
}

export function initProject(root, options = {}) {
  const actions = []
  const warnings = []
  fs.mkdirSync(path.join(root, '.handoff'), { recursive: true })

  const memory = [
    [path.join(root, '.handoff', 'BRIEF.md'), TEMPLATES.brief],
    [path.join(root, '.handoff', 'DECISIONS.md'), TEMPLATES.decisions],
    [path.join(root, '.handoff', 'SESSIONS.md'), TEMPLATES.sessions],
    [path.join(root, '.handoff', 'NEXT.md'), TEMPLATES.next],
    [path.join(root, '.handoff', 'RULES.md'), RULES_TEMPLATE],
    [path.join(root, '.handoff', 'config.json'), `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`],
  ]
  for (const [file, contents] of memory) {
    actions.push({ file, action: writeIfMissing(file, contents) })
  }

  installHooks(root, actions, warnings)
  const versionFile = path.join(root, '.handoff', 'version')
  const version = `${JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version}\n`
  const versionAction = !fs.existsSync(versionFile) ? 'created' : fs.readFileSync(versionFile, 'utf8') === version ? 'unchanged' : 'updated'
  if (versionAction !== 'unchanged') fs.writeFileSync(versionFile, version)
  actions.push({ file: versionFile, action: versionAction })

  const managed = [
    [path.join(root, '.cursor', 'rules', 'leftoff.mdc'), RULE_MDC],
    [path.join(root, '.cursor', 'commands', 'leftoff.md'), CURSOR_COMMAND],
    [path.join(root, '.claude', 'commands', 'leftoff.md'), CLAUDE_COMMAND],
  ]
  for (const [file, contents] of managed) {
    const action = writeManaged(file, contents)
    actions.push({ file, action })
    if (action === 'skipped') {
      warnings.push(`Left ${path.relative(root, file).split(path.sep).join('/')} alone. It has no leftoff marker, so init will not replace it.`)
    }
  }

  actions.push({
    file: path.join(root, 'CLAUDE.md'),
    action: mergeText(path.join(root, 'CLAUDE.md'), (current) => mergeMarked(current, CLAUDE_SECTION)),
  })
  actions.push({
    file: path.join(root, 'AGENTS.md'),
    action: mergeText(path.join(root, 'AGENTS.md'), (current) => mergeMarked(current, agentsSection(Boolean(options.mcp) || mcpAlreadyInstalled(root)))),
  })
  actions.push({
    file: path.join(root, '.gitignore'),
    action: mergeText(path.join(root, '.gitignore'), (current) => mergeHashBlock(current, GITIGNORE_BLOCK)),
  })

  recordJson(root, path.join(root, '.claude', 'settings.json'), mergeClaudeHooks, actions, warnings)
  recordJson(root, path.join(root, '.cursor', 'hooks.json'), mergeCursorHooks, actions, warnings)
  recordJson(root, path.join(root, '.codex', 'hooks.json'), mergeCodexHooks, actions, warnings, options.codex ? 'npx leftoff-ai init --codex' : 'npx leftoff-ai init')
  // Windsurf (now Devin Desktop) hooks only when Windsurf is in use or asked for, so other repos get no .devin folder.
  if (options.windsurf) {
    recordJson(root, path.join(root, '.devin', 'hooks.v1.json'), mergeDevinHooks, actions, warnings, 'npx leftoff-ai init --windsurf')
  }

  if (options.digest) {
    const dest = path.join(root, '.github', 'workflows', 'leftoff-digest.yml')
    const template = fs.readFileSync(new URL('../../github/leftoff-digest.yml', import.meta.url), 'utf8')
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, template)
      actions.push({ file: dest, action: 'created' })
    } else {
      const current = fs.readFileSync(dest, 'utf8')
      if (!current.includes('leftoff:digest')) {
        actions.push({ file: dest, action: 'skipped' })
        warnings.push('Left .github/workflows/leftoff-digest.yml alone. It has no leftoff:digest marker.')
      } else if (current !== template) {
        fs.writeFileSync(dest, template)
        actions.push({ file: dest, action: 'updated' })
      } else {
        actions.push({ file: dest, action: 'unchanged' })
      }
    }
  }

  return { actions, warnings }
}

// Leftoff has no uninstall command. This is the AGENTS.md half of one:
// drop only the marked section, and delete the file when nothing else remains.
export function removeAgentsFile(root) {
  const file = path.join(root, 'AGENTS.md')
  if (!fs.existsSync(file)) return 'missing'
  const current = fs.readFileSync(file, 'utf8')
  if (!current.includes('<!-- leftoff:start -->')) return 'unchanged'
  const next = removeMarked(current)
  if (!next.trim()) {
    fs.rmSync(file)
    return 'deleted'
  }
  if (next === current) return 'unchanged'
  fs.writeFileSync(file, next.endsWith('\n') ? next : `${next}\n`)
  return 'stripped'
}
