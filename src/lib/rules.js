// LEFTOFF_MANAGED. Sync shared project rules from .handoff/RULES.md to agent rule files. No network.
import fs from 'node:fs'
import path from 'node:path'

export const RULES_SOURCE = '.handoff/RULES.md'
export const RULES_MARK_START = '<!-- leftoff:rules:start -->'
export const RULES_MARK_END = '<!-- leftoff:rules:end -->'

export const RULES_TARGETS = [
  { path: 'CLAUDE.md', kind: 'markdown' },
  { path: 'AGENTS.md', kind: 'markdown' },
  { path: '.cursor/rules/leftoff-rules.mdc', kind: 'mdc' },
]

export const RULES_TEMPLATE = `# Project Rules

Shared rules for every coding agent in this repo.
Edit this file, then run \`npx leftoff-ai sync-rules\` to update CLAUDE.md, AGENTS.md, and .cursor/rules/leftoff-rules.mdc.

## Conventions
- Keep changes focused and well tested.
- Run the test suite before finishing a task.
`

const MDC_FRONTMATTER = `---
description: Project rules synced by Leftoff from .handoff/RULES.md
alwaysApply: true
---`

function matchNewlines(original, output) {
  const lf = output.replace(/\r\n/g, '\n')
  if (original && original.includes('\r\n')) return lf.replace(/\n/g, '\r\n')
  return lf
}

function stripKnownManagedBlocks(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/<!-- leftoff:start -->[\s\S]*?<!-- leftoff:end -->/g, '')
    .replace(/<!-- leftoff:notes:start -->[\s\S]*?<!-- leftoff:notes:end -->/g, '')
    .replace(/<!-- leftoff:rules:start -->[\s\S]*?<!-- leftoff:rules:end -->/g, '')
    .replace(/^---\n[\s\S]*?\n---\n*/m, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function findSeedSource(root) {
  for (const rel of ['CLAUDE.md', 'AGENTS.md', '.cursor/rules/leftoff-rules.mdc']) {
    const file = path.join(root, rel)
    if (!fs.existsSync(file)) continue
    const raw = fs.readFileSync(file, 'utf8')
    const cleaned = stripKnownManagedBlocks(raw)
    if (cleaned) return { from: rel, content: `${cleaned}\n` }
  }
  return null
}

export function buildRulesBlock(rulesContent) {
  const body = String(rulesContent || '').replace(/\r\n/g, '\n').trim()
  return `${RULES_MARK_START}\n${body}\n${RULES_MARK_END}`
}

export function mergeRulesBlock(existing, rulesContent, { kind = 'markdown' } = {}) {
  const block = buildRulesBlock(rulesContent)
  if (!existing || !String(existing).trim()) {
    if (kind === 'mdc') return `${MDC_FRONTMATTER}\n\n${block}\n`
    return `${block}\n`
  }

  const source = String(existing).replace(/\r\n/g, '\n')
  const startIdx = source.indexOf(RULES_MARK_START)
  const endIdx = source.indexOf(RULES_MARK_END)

  if (startIdx !== -1 && (endIdx === -1 || endIdx < startIdx)) {
    const error = new Error(`Found an unclosed ${RULES_MARK_START} marker without a matching ${RULES_MARK_END}.`)
    error.code = 'UNCLOSED_MARKER'
    throw error
  }

  if (startIdx !== -1 && endIdx !== -1) {
    const before = source.slice(0, startIdx)
    const after = source.slice(endIdx + RULES_MARK_END.length)
    const replaced = `${before}${block}${after}`
    const normalized = replaced.endsWith('\n') ? replaced : `${replaced}\n`
    return matchNewlines(existing, normalized)
  }

  const trimmed = source.replace(/\s+$/, '')
  const appended = `${trimmed}\n\n${block}\n`
  return matchNewlines(existing, appended)
}

export function inspectRulesSync(root) {
  const sourcePath = path.join(root, RULES_SOURCE)
  if (!fs.existsSync(sourcePath)) {
    return {
      source: RULES_SOURCE,
      sourceExists: false,
      inSync: false,
      anySynced: false,
      results: RULES_TARGETS.map((target) => ({
        file: target.path,
        status: 'missing-source',
        reason: `${RULES_SOURCE} does not exist yet`,
      })),
    }
  }

  const rulesContent = fs.readFileSync(sourcePath, 'utf8')
  if (!rulesContent.trim()) {
    return {
      source: RULES_SOURCE,
      sourceExists: true,
      sourceEmpty: true,
      inSync: false,
      anySynced: false,
      results: RULES_TARGETS.map((target) => ({
        file: target.path,
        status: 'empty-source',
        reason: `${RULES_SOURCE} is empty`,
      })),
    }
  }

  let anySynced = false
  const results = []
  for (const target of RULES_TARGETS) {
    const filePath = path.join(root, target.path)
    if (!fs.existsSync(filePath)) {
      results.push({ file: target.path, status: 'missing', reason: 'file does not exist' })
      continue
    }
    const current = fs.readFileSync(filePath, 'utf8')
    if (current.includes(RULES_MARK_START)) anySynced = true
    try {
      const expected = mergeRulesBlock(current, rulesContent, { kind: target.kind })
      if (current === expected) {
        results.push({ file: target.path, status: 'in-sync' })
      } else if (!current.includes(RULES_MARK_START)) {
        results.push({ file: target.path, status: 'drifted', reason: 'missing managed rules block' })
      } else {
        results.push({ file: target.path, status: 'drifted', reason: 'managed rules block is out of date' })
      }
    } catch (error) {
      results.push({ file: target.path, status: 'error', reason: error.message })
    }
  }

  const inSync = results.every((item) => item.status === 'in-sync')
  return {
    source: RULES_SOURCE,
    sourceExists: true,
    sourceEmpty: false,
    inSync,
    anySynced,
    results,
  }
}

export function syncRules(root, { check = false } = {}) {
  const sourcePath = path.join(root, RULES_SOURCE)
  let sourceAction = 'existing'
  let seededFrom = null

  if (!fs.existsSync(sourcePath)) {
    if (check) {
      const inspection = inspectRulesSync(root)
      return {
        ...inspection,
        check: true,
        sourceAction: 'missing',
        seededFrom: null,
      }
    }
    const seed = findSeedSource(root)
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true })
    if (seed) {
      fs.writeFileSync(sourcePath, seed.content)
      sourceAction = 'seeded'
      seededFrom = seed.from
    } else {
      fs.writeFileSync(sourcePath, RULES_TEMPLATE.endsWith('\n') ? RULES_TEMPLATE : `${RULES_TEMPLATE}\n`)
      sourceAction = 'created'
    }
  }

  const rulesContent = fs.readFileSync(sourcePath, 'utf8')
  if (!rulesContent.trim()) {
    const error = new Error(`${RULES_SOURCE} is empty. Add your shared project rules there, then run \`npx leftoff-ai sync-rules\`.`)
    error.code = 'USAGE'
    throw error
  }

  if (check) {
    const inspection = inspectRulesSync(root)
    return {
      ...inspection,
      check: true,
      sourceAction,
      seededFrom,
    }
  }

  const results = []
  for (const target of RULES_TARGETS) {
    const filePath = path.join(root, target.path)
    const existed = fs.existsSync(filePath)
    const current = existed ? fs.readFileSync(filePath, 'utf8') : ''
    let next
    try {
      next = mergeRulesBlock(current, rulesContent, { kind: target.kind })
    } catch (error) {
      const wrapped = new Error(`Could not update ${target.path}: ${error.message} Fix the marker in ${target.path}, then run \`npx leftoff-ai sync-rules\` again.`)
      wrapped.code = 'USAGE'
      throw wrapped
    }
    if (!existed) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, next)
      results.push({ file: target.path, status: 'created' })
    } else if (current === next) {
      results.push({ file: target.path, status: 'unchanged' })
    } else {
      fs.writeFileSync(filePath, next)
      results.push({ file: target.path, status: 'updated' })
    }
  }

  return {
    source: RULES_SOURCE,
    sourceExists: true,
    sourceEmpty: false,
    sourceAction,
    seededFrom,
    check: false,
    inSync: true,
    results,
  }
}

export function formatSyncRules(report, { fixCommand = 'npx leftoff-ai sync-rules' } = {}) {
  const lines = []
  if (report.check) {
    if (!report.sourceExists) {
      lines.push(`Rules file ${report.source} does not exist yet.`)
      lines.push(`Fix: run \`${fixCommand}\` to create it and sync CLAUDE.md, AGENTS.md, and .cursor/rules/leftoff-rules.mdc.`)
      return `${lines.join('\n')}\n`
    }
    if (report.inSync) {
      const names = report.results.map((r) => r.file).join(', ')
      lines.push(`Rules are in sync (${names}).`)
      return `${lines.join('\n')}\n`
    }
    lines.push(`Rules have drifted from ${report.source}:`)
    for (const item of report.results) {
      if (item.status !== 'in-sync') {
        lines.push(`  out of sync  ${item.file} (${item.reason})`)
      }
    }
    lines.push(`Fix: run \`${fixCommand}\`.`)
    return `${lines.join('\n')}\n`
  }

  if (report.sourceAction === 'seeded') {
    lines.push(`seeded   ${report.source} (from ${report.seededFrom})`)
  } else if (report.sourceAction === 'created') {
    lines.push(`created  ${report.source}`)
  }

  const changed = report.results.filter((item) => item.status !== 'unchanged')
  if (!changed.length && report.sourceAction === 'existing') {
    lines.push('Rules are already in sync (CLAUDE.md, AGENTS.md, .cursor/rules/leftoff-rules.mdc).')
    return `${lines.join('\n')}\n`
  }

  const statusWidth = Math.max(9, ...report.results.map((item) => item.status.length + 2))
  for (const item of report.results) {
    lines.push(`${item.status.padEnd(statusWidth)}${item.file}`)
  }
  if (report.sourceAction === 'seeded') {
    lines.push(`Edit ${report.source} going forward. Any custom lines outside the managed markers were preserved.`)
  }
  return `${lines.join('\n')}\n`
}
