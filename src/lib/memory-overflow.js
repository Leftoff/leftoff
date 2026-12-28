// LEFTOFF_MANAGED. Move Claude Code MEMORY.md overflow into .handoff/archive/ without losing notes. No network.
import fs from 'node:fs'
import path from 'node:path'

export const MEMORY_LINE_LIMIT = 200
export const MEMORY_BYTE_LIMIT = 25_000
export const ARCHIVE_REL_PATH = '.handoff/archive/claude-memory.md'
export const BACKUP_DIR_REL_PATH = '.handoff/state/memory-backups'
export const POINTER_START = '<!-- leftoff:memory-overflow -->'
export const POINTER_END = '<!-- /leftoff:memory-overflow -->'

const POINTER_PATTERN = /\n*<!-- leftoff:memory-overflow -->[\s\S]*?<!-- \/leftoff:memory-overflow -->\n*/g

const ARCHIVE_HEADER = `# Claude Code MEMORY.md overflow

Notes moved out of Claude Code's \`MEMORY.md\` when it exceeded the 200-line / 25 KB startup limit.
Search these notes with \`npx leftoff-ai search <query>\` or the \`leftoff_search\` MCP tool.
`

export function pointerBlock() {
  return [
    POINTER_START,
    '## Older memory moved to Leftoff',
    `- Overflow notes are in \`${ARCHIVE_REL_PATH}\` (search with \`npx leftoff-ai search <query>\` or \`leftoff_search\`).`,
    POINTER_END,
  ].join('\n')
}

export function claudeSlug(root) {
  return path.resolve(root).replace(/^[A-Za-z]:/, '').replace(/[\\/]/g, '-')
}

function readIf(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function expandHome(input, home) {
  const value = String(input || '').trim()
  if (!value || !home) return value
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(home, value.slice(2))
  return value
}

function relDisplay(root, file) {
  const rel = path.relative(root, file).split(path.sep).join('/')
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel
  return file
}

export function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} B`
  return `${(bytes / 1000).toFixed(1)} KB`
}

export function countLines(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n')
  if (!normalized) return 0
  return normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n').length
    : normalized.split('\n').length
}

export function countBytes(text) {
  return Buffer.byteLength(String(text || ''), 'utf8')
}

export function measureMemory(text, options = {}) {
  const maxLines = options.maxLines ?? MEMORY_LINE_LIMIT
  const maxBytes = options.maxBytes ?? MEMORY_BYTE_LIMIT
  const lines = countLines(text)
  const bytes = countBytes(text)
  const overLines = lines > maxLines
  const overBytes = bytes > maxBytes
  return {
    lines,
    bytes,
    maxLines,
    maxBytes,
    overLines,
    overBytes,
    over: overLines || overBytes,
  }
}

export function resolveMemoryFile(root, options = {}) {
  const home = options.home !== undefined ? options.home : (process.env.HOME || process.env.USERPROFILE || '')
  if (options.file) {
    const expanded = expandHome(options.file, home)
    const file = path.isAbsolute(expanded) ? expanded : path.resolve(root, expanded)
    return { file, source: 'flag', explicit: true }
  }

  for (const relSettings of ['.claude/settings.local.json', '.claude/settings.json']) {
    const raw = readIf(path.join(root, relSettings))
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed?.autoMemoryDirectory === 'string' && parsed.autoMemoryDirectory.trim()) {
        const expanded = expandHome(parsed.autoMemoryDirectory, home)
        const dir = path.isAbsolute(expanded) ? expanded : path.resolve(root, expanded)
        return { file: path.join(dir, 'MEMORY.md'), source: 'settings', explicit: false }
      }
    } catch {
      // Ignore malformed settings JSON and fall back to default Claude Code path.
    }
  }

  const primary = home ? path.join(home, '.claude', 'projects', claudeSlug(root), 'memory', 'MEMORY.md') : ''
  if (primary && fs.existsSync(primary)) {
    return { file: primary, source: 'claude-default', explicit: false }
  }

  if (home) {
    try {
      const real = fs.realpathSync(root)
      if (path.resolve(real) !== path.resolve(root)) {
        const alt = path.join(home, '.claude', 'projects', claudeSlug(real), 'memory', 'MEMORY.md')
        if (fs.existsSync(alt)) return { file: alt, source: 'claude-default', explicit: false }
      }
    } catch {
      // Ignore realpath failures on non-existent dirs.
    }
  }

  return { file: primary, source: 'claude-default', explicit: false }
}

function stripPointer(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(POINTER_PATTERN, '\n').replace(/^\n+/, '').replace(/\n+$/, '')
}

function renderKeptWithPointer(keptLines, pointer) {
  const trimmed = keptLines.slice()
  while (trimmed.length > 0 && trimmed[trimmed.length - 1].trim() === '') trimmed.pop()
  if (!trimmed.length) return `${pointer}\n`
  return `${trimmed.join('\n')}\n\n${pointer}\n`
}

function fenceStateAt(lines, endIndex) {
  let openFence = null
  let openStart = -1
  for (let i = 0; i < endIndex; i += 1) {
    const match = lines[i].match(/^\s*(`{3,}|~{3,})/)
    if (!match) continue
    const marker = match[1][0]
    const len = match[1].length
    if (!openFence) {
      openFence = { marker, len }
      openStart = i
    } else if (openFence.marker === marker && len >= openFence.len) {
      openFence = null
      openStart = -1
    }
  }
  return { insideFence: Boolean(openFence), openStart }
}

function isInsideFence(lines, index) {
  return fenceStateAt(lines, index).insideFence
}

export function splitMemoryOverflow(text, options = {}) {
  const maxLines = options.maxLines ?? MEMORY_LINE_LIMIT
  const maxBytes = options.maxBytes ?? MEMORY_BYTE_LIMIT
  const pointer = pointerBlock()
  const cleaned = stripPointer(text)
  if (!cleaned) {
    return {
      keptText: `${pointer}\n`,
      overflowText: '',
      keptLines: 0,
      movedLines: 0,
      movedBytes: 0,
    }
  }

  const lines = cleaned.split('\n')
  const pointerLines = countLines(pointer)
  const pointerBytes = countBytes(pointer)
  const sepBytes = 2 // "\n\n"
  const trailingNewlineBytes = 1

  // Reserve space for the pointer block + blank separator line.
  const maxKeptLines = Math.max(0, maxLines - pointerLines - 1)
  const maxKeptBytes = Math.max(0, maxBytes - pointerBytes - sepBytes - trailingNewlineBytes)

  let maxKeep = 0
  let usedBytes = 0
  for (let i = 0; i < lines.length; i += 1) {
    const lineBytes = countBytes(lines[i]) + (i > 0 ? 1 : 0)
    if (i + 1 > maxKeptLines || usedBytes + lineBytes > maxKeptBytes) break
    usedBytes += lineBytes
    maxKeep = i + 1
  }

  let cut = maxKeep

  // Never split in the middle of a fenced code block.
  const fence = fenceStateAt(lines, cut)
  if (fence.insideFence) {
    cut = fence.openStart
  }

  // Prefer cutting at a clean heading or blank line near the cutoff when possible.
  if (cut > 0 && cut < lines.length) {
    const alreadyClean = /^#{1,6}\s/.test(lines[cut]) || lines[cut - 1].trim() === ''
    if (!alreadyClean) {
      const floor = Math.max(1, Math.max(cut - 30, Math.floor(cut * 0.6)))
      let headingCut = -1
      let blankCut = -1
      for (let i = cut - 1; i >= floor; i -= 1) {
        if (isInsideFence(lines, i)) continue
        if (headingCut === -1 && /^#{1,3}\s/.test(lines[i])) {
          headingCut = i
          break
        }
        if (blankCut === -1 && lines[i].trim() === '') {
          blankCut = i + 1
        }
      }
      if (headingCut > 0) cut = headingCut
      else if (blankCut > 0 && blankCut < cut) cut = blankCut
    }
  }

  // Never leave an orphaned heading at the very bottom of the kept section.
  while (cut > 0 && (/^#{1,6}\s/.test(lines[cut - 1]) || lines[cut - 1].trim() === '')) {
    if (lines[cut - 1].trim() === '') {
      // Only step back past a blank line if the line before it is a heading.
      if (cut >= 2 && /^#{1,6}\s/.test(lines[cut - 2])) {
        cut -= 1
      } else {
        break
      }
    } else {
      cut -= 1
    }
  }

  const keptSlice = lines.slice(0, cut)
  const overflowSlice = lines.slice(cut)
  while (overflowSlice.length > 0 && overflowSlice[0].trim() === '') overflowSlice.shift()
  while (overflowSlice.length > 0 && overflowSlice[overflowSlice.length - 1].trim() === '') overflowSlice.pop()

  const keptText = renderKeptWithPointer(keptSlice, pointer)
  const overflowText = overflowSlice.length ? `${overflowSlice.join('\n')}\n` : ''

  return {
    keptText,
    overflowText,
    keptLines: countLines(keptText),
    movedLines: countLines(overflowText),
    movedBytes: countBytes(overflowText),
  }
}

function formatUtcStamp(now) {
  const date = now instanceof Date ? now : new Date(now || Date.now())
  const iso = date.toISOString()
  return {
    iso,
    heading: `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`,
    fileSafe: iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'),
  }
}

export function inspectMemoryOverflow(root, options = {}) {
  const resolved = resolveMemoryFile(root, options)
  const maxLines = options.maxLines ?? MEMORY_LINE_LIMIT
  const maxBytes = options.maxBytes ?? MEMORY_BYTE_LIMIT
  if (!resolved.file || !fs.existsSync(resolved.file)) {
    return {
      status: 'missing',
      exists: false,
      over: false,
      changed: false,
      memoryFile: resolved.file,
      source: resolved.source,
      explicit: resolved.explicit,
      maxLines,
      maxBytes,
    }
  }

  const raw = fs.readFileSync(resolved.file, 'utf8')
  const before = measureMemory(raw, { maxLines, maxBytes })
  if (!before.over) {
    return {
      status: 'within-limit',
      exists: true,
      over: false,
      changed: false,
      memoryFile: resolved.file,
      source: resolved.source,
      explicit: resolved.explicit,
      before,
      after: before,
      movedLines: 0,
      movedBytes: 0,
    }
  }

  const plan = splitMemoryOverflow(raw, { maxLines, maxBytes })
  const after = measureMemory(plan.keptText, { maxLines, maxBytes })
  return {
    status: 'over-limit',
    exists: true,
    over: true,
    changed: false,
    memoryFile: resolved.file,
    source: resolved.source,
    explicit: resolved.explicit,
    before,
    after,
    movedLines: plan.movedLines,
    movedBytes: plan.movedBytes,
    archiveFile: path.join(root, ARCHIVE_REL_PATH),
    plan,
    raw,
  }
}

export function trimMemory(root, options = {}) {
  const dryRun = Boolean(options.dryRun)
  const check = Boolean(options.check)
  const inspection = inspectMemoryOverflow(root, options)

  if (inspection.status === 'missing') {
    return {
      ...inspection,
      dryRun,
      check,
      initialized: fs.existsSync(path.join(root, '.handoff', 'NEXT.md')),
    }
  }

  if (inspection.status === 'within-limit') {
    return {
      ...inspection,
      dryRun,
      check,
      initialized: fs.existsSync(path.join(root, '.handoff', 'NEXT.md')),
    }
  }

  const { plan, raw, memoryFile, before, after, archiveFile } = inspection
  const initialized = fs.existsSync(path.join(root, '.handoff', 'NEXT.md'))

  if (dryRun || check) {
    return {
      status: check ? 'check-failed' : 'dry-run',
      exists: true,
      over: true,
      changed: false,
      dryRun,
      check,
      initialized,
      memoryFile,
      archiveFile,
      archiveRel: ARCHIVE_REL_PATH,
      before,
      after,
      movedLines: plan.movedLines,
      movedBytes: plan.movedBytes,
    }
  }

  if (!plan.overflowText.trim()) {
    return {
      status: 'within-limit',
      exists: true,
      over: false,
      changed: false,
      dryRun: false,
      check: false,
      initialized,
      memoryFile,
      before,
      after: before,
      movedLines: 0,
      movedBytes: 0,
    }
  }

  const stamp = formatUtcStamp(options.now)
  const backupDir = path.join(root, BACKUP_DIR_REL_PATH)
  fs.mkdirSync(backupDir, { recursive: true })
  fs.mkdirSync(path.dirname(archiveFile), { recursive: true })

  let backupFile = path.join(backupDir, `MEMORY-${stamp.fileSafe}.md`)
  let suffix = 1
  while (fs.existsSync(backupFile)) {
    backupFile = path.join(backupDir, `MEMORY-${stamp.fileSafe}-${suffix}.md`)
    suffix += 1
  }

  // Write order for crash safety: 1) verbatim backup, 2) archive append, 3) trimmed MEMORY.md, 4) manifest.
  fs.writeFileSync(backupFile, raw)

  const existingArchive = readIf(archiveFile)
  const entry = `## Moved ${stamp.heading}\n\n<!-- source: ${memoryFile} -->\n\n${plan.overflowText.trimEnd()}\n`
  const nextArchive = existingArchive.trim()
    ? `${existingArchive.trimEnd()}\n\n${entry}`
    : `${ARCHIVE_HEADER.trimEnd()}\n\n${entry}`
  fs.writeFileSync(archiveFile, nextArchive)

  fs.writeFileSync(memoryFile, plan.keptText)

  const manifest = {
    createdAt: stamp.iso,
    memoryFile,
    backupFile,
    archiveFile,
    before,
    after,
    movedLines: plan.movedLines,
    movedBytes: plan.movedBytes,
  }
  fs.writeFileSync(path.join(backupDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  return {
    status: 'trimmed',
    exists: true,
    over: false,
    changed: true,
    dryRun: false,
    check: false,
    initialized,
    memoryFile,
    archiveFile,
    archiveRel: ARCHIVE_REL_PATH,
    backupFile,
    backupRel: relDisplay(root, backupFile),
    before,
    after,
    movedLines: plan.movedLines,
    movedBytes: plan.movedBytes,
  }
}

export function undoTrimMemory(root, options = {}) {
  const manifestPath = path.join(root, BACKUP_DIR_REL_PATH, 'latest.json')
  if (!fs.existsSync(manifestPath)) {
    return {
      status: 'no-backup',
      restored: false,
      changed: false,
    }
  }

  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    const error = new Error(`Backup metadata at ${relDisplay(root, manifestPath)} is unreadable. Restore your backup manually from ${BACKUP_DIR_REL_PATH}/.`)
    error.code = 'BACKUP_CORRUPT'
    throw error
  }

  const backupFile = manifest.backupFile
  const memoryFile = options.file
    ? resolveMemoryFile(root, { file: options.file, home: options.home }).file
    : manifest.memoryFile

  if (!backupFile || !fs.existsSync(backupFile)) {
    const error = new Error(`Backup file is missing: ${backupFile || '(unknown)'}. Cannot restore automatically.`)
    error.code = 'BACKUP_MISSING'
    throw error
  }

  const original = fs.readFileSync(backupFile, 'utf8')
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true })
  fs.writeFileSync(memoryFile, original)

  return {
    status: 'restored',
    restored: true,
    changed: true,
    memoryFile,
    backupFile,
    backupRel: relDisplay(root, backupFile),
    archiveFile: manifest.archiveFile || path.join(root, ARCHIVE_REL_PATH),
    archiveRel: ARCHIVE_REL_PATH,
    restoredStats: measureMemory(original),
  }
}

export function formatTrimMemory(result, options = {}) {
  const cmd = options.command || 'npx leftoff-ai trim-memory'
  const searchCmd = options.searchCommand || 'npx leftoff-ai search'

  if (result.status === 'missing') {
    const where = result.memoryFile || '~/.claude/projects/<project>/memory/MEMORY.md'
    return [
      `No Claude Code MEMORY.md found at ${where}.`,
      'Nothing changed. Pass --file <path> if your MEMORY.md is somewhere else.',
      '',
    ].join('\n')
  }

  if (result.status === 'within-limit') {
    const { lines, bytes, maxLines, maxBytes } = result.before
    return [
      `MEMORY.md is within Claude Code's limit (${lines} lines, ${formatBytes(bytes)}; cap is ${maxLines} lines / ${formatBytes(maxBytes)}).`,
      'Nothing changed.',
      '',
    ].join('\n')
  }

  if (result.status === 'dry-run' || result.status === 'check-failed') {
    const { lines, bytes, maxLines, maxBytes } = result.before
    const linesOut = [
      `MEMORY.md is over Claude Code's limit (${lines} lines, ${formatBytes(bytes)}; cap is ${maxLines} lines / ${formatBytes(maxBytes)}).`,
      result.status === 'check-failed'
        ? 'Check failed: no files were changed.'
        : 'Dry run: no files were changed.',
      `Would keep ${result.after.lines} lines (${formatBytes(result.after.bytes)}) in ${result.memoryFile}.`,
      `Would move ${result.movedLines} lines (${formatBytes(result.movedBytes)}) to ${result.archiveRel}.`,
      'Run `' + cmd + '` to move the overflow safely with a backup.',
      '',
    ]
    return linesOut.join('\n')
  }

  if (result.status === 'trimmed') {
    const linesOut = [
      `Moved overflow out of Claude Code's MEMORY.md so it stays under the ${result.before.maxLines}-line / ${formatBytes(result.before.maxBytes)} limit.`,
      '',
      `Before:  ${result.before.lines} lines, ${formatBytes(result.before.bytes)}`,
      `After:   ${result.after.lines} lines, ${formatBytes(result.after.bytes)}`,
      `Moved:   ${result.movedLines} lines, ${formatBytes(result.movedBytes)}`,
      '',
      `Kept:    ${result.memoryFile}`,
      'Archive: ' + result.archiveRel + ' (searchable with `' + searchCmd + ' <query>` and `leftoff_search`)',
      `Backup:  ${result.backupRel}`,
      '',
      'How to undo:',
      `  ${cmd} --undo`,
      '  # or restore the exact backup manually:',
      `  cp "${result.backupFile}" "${result.memoryFile}"`,
    ]
    if (!result.initialized) {
      linesOut.push('', 'Tip: run `npx leftoff-ai init` to set up full project memory, hooks, and .gitignore for .handoff/state/.')
    }
    linesOut.push('')
    return linesOut.join('\n')
  }

  if (result.status === 'no-backup') {
    return [
      'No trim-memory backup found to undo.',
      `Looked in ${BACKUP_DIR_REL_PATH}/latest.json. Nothing changed.`,
      '',
    ].join('\n')
  }

  if (result.status === 'restored') {
    const { lines, bytes } = result.restoredStats
    return [
      'Restored MEMORY.md from backup.',
      '',
      `Restored: ${result.memoryFile} (${lines} lines, ${formatBytes(bytes)})`,
      `Backup:   ${result.backupRel}`,
      `Archive:  ${result.archiveRel} was left untouched so no notes were deleted.`,
      '',
    ].join('\n')
  }

  return ''
}
