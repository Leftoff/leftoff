import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleMcp } from '../src/hook/mcp.js'
import { inspectDoctor } from '../src/lib/guide.js'
import {
  ARCHIVE_REL_PATH,
  MEMORY_BYTE_LIMIT,
  MEMORY_LINE_LIMIT,
  POINTER_END,
  POINTER_START,
  claudeSlug,
  countBytes,
  countLines,
  measureMemory,
  splitMemoryOverflow,
} from '../src/lib/memory-overflow.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

function writeClaudeMemory(home, projectDir, content) {
  const memFile = path.join(home, '.claude', 'projects', claudeSlug(projectDir), 'memory', 'MEMORY.md')
  fs.mkdirSync(path.dirname(memFile), { recursive: true })
  fs.writeFileSync(memFile, content)
  return memFile
}

function makeLongMemory(lineCount) {
  const lines = ['# Project Memory', '']
  for (let i = 1; i <= lineCount - 2; i += 1) {
    if (i % 25 === 1) lines.push(`## Section ${Math.ceil(i / 25)}`)
    else lines.push(`- Note ${i}: remembered detail token-${i}`)
  }
  return `${lines.join('\n')}\n`
}

test('trim-memory does nothing when MEMORY.md is under the 200-line and 25 KB cap', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const original = makeLongMemory(80)
    const memFile = writeClaudeMemory(home, dir, original)

    const res = await run(dir, ['trim-memory'], { env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' } })
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /within Claude Code's limit/)
    assert.match(res.out, /Nothing changed/)
    assert.equal(fs.readFileSync(memFile, 'utf8'), original)
    assert.equal(fs.existsSync(path.join(dir, ARCHIVE_REL_PATH)), false)
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'state', 'memory-backups')), false)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('trim-memory handles missing MEMORY.md safely and errors when --file does not exist', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    const autoRes = await run(dir, ['trim-memory'], { env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' } })
    assert.equal(autoRes.code, 0)
    assert.match(autoRes.out, /No Claude Code MEMORY\.md found/)
    assert.match(autoRes.out, /--file/)

    const explicitRes = await run(dir, ['trim-memory', '--file', path.join(dir, 'nope.md')], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(explicitRes.code, 1)
    assert.match(explicitRes.err, /No Claude Code MEMORY\.md found/)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('trim-memory moves >200-line overflow to .handoff/archive/claude-memory.md without losing content, stays searchable via CLI and MCP, and supports --undo', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const original = makeLongMemory(260)
    const memFile = writeClaudeMemory(home, dir, original)

    const res = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
      now: new Date('2026-12-28T14:00:00Z'),
    })
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /Moved overflow out of Claude Code's MEMORY\.md/)
    assert.match(res.out, /How to undo:/)
    assert.match(res.out, /--undo/)
    assert.match(res.out, /leftoff_search/)

    const trimmed = fs.readFileSync(memFile, 'utf8')
    const afterStats = measureMemory(trimmed)
    assert.equal(afterStats.over, false, `Expected trimmed MEMORY.md under cap, got ${afterStats.lines} lines / ${afterStats.bytes} bytes`)
    assert.ok(afterStats.lines <= MEMORY_LINE_LIMIT)
    assert.ok(afterStats.bytes <= MEMORY_BYTE_LIMIT)
    assert.ok(trimmed.includes(POINTER_START))
    assert.ok(trimmed.includes(POINTER_END))

    const archivePath = path.join(dir, ARCHIVE_REL_PATH)
    assert.ok(fs.existsSync(archivePath))
    const archive = fs.readFileSync(archivePath, 'utf8')

    // Lossless invariant: every non-blank original line is preserved verbatim in either MEMORY.md or the archive.
    for (const line of original.split('\n')) {
      if (!line.trim()) continue
      assert.ok(
        trimmed.includes(line) || archive.includes(line),
        `Lost line during trim-memory: ${line}`,
      )
    }

    // Searchable via CLI leftoff search.
    const cliSearch = await run(dir, ['search', 'token-255'])
    assert.equal(cliSearch.code, 0, cliSearch.err)
    assert.match(cliSearch.out, /archive\/claude-memory\.md/)
    assert.match(cliSearch.out, /token-255/)

    // Searchable via MCP leftoff_search.
    const mcpReply = await handleMcp(dir, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'leftoff_search', arguments: { query: 'token-255' } },
    })
    const mcpText = mcpReply?.result?.content?.[0]?.text || ''
    assert.match(mcpText, /archive\/claude-memory\.md/)
    assert.match(mcpText, /token-255/)

    // Running trim-memory again immediately is a no-op.
    const secondRun = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(secondRun.code, 0)
    assert.match(secondRun.out, /within Claude Code's limit/)

    // --undo restores MEMORY.md verbatim and leaves the archive untouched.
    const undoRes = await run(dir, ['trim-memory', '--undo'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(undoRes.code, 0, undoRes.err)
    assert.match(undoRes.out, /Restored MEMORY\.md from backup/)
    assert.match(undoRes.out, /left untouched/)
    assert.equal(fs.readFileSync(memFile, 'utf8'), original)
    assert.equal(fs.readFileSync(archivePath, 'utf8'), archive)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('trim-memory handles >25 KB byte cap even when line count is under 200', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const lines = ['# Big Entries', '']
    for (let i = 1; i <= 70; i += 1) {
      lines.push(`- Entry ${i} (byte-marker-${i}): ${'x'.repeat(500)}`)
    }
    const original = `${lines.join('\n')}\n`
    assert.ok(countLines(original) < MEMORY_LINE_LIMIT)
    assert.ok(countBytes(original) > MEMORY_BYTE_LIMIT)

    const memFile = writeClaudeMemory(home, dir, original)
    const res = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(res.code, 0, res.err)

    const trimmed = fs.readFileSync(memFile, 'utf8')
    assert.ok(countBytes(trimmed) <= MEMORY_BYTE_LIMIT)
    assert.ok(countLines(trimmed) <= MEMORY_LINE_LIMIT)

    const cliSearch = await run(dir, ['search', 'byte-marker-68'])
    assert.equal(cliSearch.code, 0)
    assert.match(cliSearch.out, /archive\/claude-memory\.md/)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('splitMemoryOverflow avoids splitting fenced code blocks or leaving orphaned headings', () => {
  const lines = ['# Memory', '']
  for (let i = 1; i <= 185; i += 1) lines.push(`- Line ${i}`)
  lines.push('## Fenced snippet')
  lines.push('```js')
  for (let i = 1; i <= 20; i += 1) lines.push(`const v${i} = ${i}`)
  lines.push('```')
  lines.push('## Tail section')
  lines.push('- Keep me together')

  const plan = splitMemoryOverflow(`${lines.join('\n')}\n`)
  // The kept portion must not have an unclosed fence and must not end with an orphaned heading.
  const keptWithoutPointer = plan.keptText.split(POINTER_START)[0].trimEnd()
  const fenceCount = (keptWithoutPointer.match(/```/g) || []).length
  assert.equal(fenceCount % 2, 0, 'Kept text should not contain an unclosed code fence')
  assert.doesNotMatch(keptWithoutPointer.split('\n').at(-1), /^#{1,6}\s/)
  assert.ok(plan.overflowText.includes('## Fenced snippet'))
  assert.ok(plan.overflowText.includes('const v20 = 20'))
})

test('trim-memory appends on subsequent overflows without archiving its own pointer block', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const memFile = writeClaudeMemory(home, dir, makeLongMemory(240))

    const first = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
      now: new Date('2026-12-28T14:00:00Z'),
    })
    assert.equal(first.code, 0)

    // Append more notes so MEMORY.md grows over 200 lines a second time.
    const extra = Array.from({ length: 60 }, (_, idx) => `- Second wave note second-wave-${idx + 1}`).join('\n')
    fs.writeFileSync(memFile, `${fs.readFileSync(memFile, 'utf8')}${extra}\n`)

    const second = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
      now: new Date('2026-12-28T15:00:00Z'),
    })
    assert.equal(second.code, 0)

    const archive = fs.readFileSync(path.join(dir, ARCHIVE_REL_PATH), 'utf8')
    assert.equal(archive.includes(POINTER_START), false, 'Pointer block must not be copied into archive')
    assert.ok(archive.includes('token-235'), 'First overflow batch must still be in archive')
    assert.ok(archive.includes('second-wave-55'), 'Second overflow batch must be appended to archive')
  } finally {
    remove(dir)
    remove(home)
  }
})

test('trim-memory supports --dry-run, --check, --json, autoMemoryDirectory, --file, and --undo with no backup', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const customDir = path.join(dir, 'custom-claude-mem')
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.claude', 'settings.json'),
      JSON.stringify({ autoMemoryDirectory: customDir }, null, 2),
    )
    fs.mkdirSync(customDir, { recursive: true })
    const memFile = path.join(customDir, 'MEMORY.md')
    const original = makeLongMemory(230)
    fs.writeFileSync(memFile, original)

    const dry = await run(dir, ['trim-memory', '--dry-run', '--json'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(dry.code, 0)
    const dryJson = JSON.parse(dry.out)
    assert.equal(dryJson.status, 'dry-run')
    assert.equal(dryJson.changed, false)
    assert.equal(fs.readFileSync(memFile, 'utf8'), original)

    const check = await run(dir, ['trim-memory', '--check'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(check.code, 1)
    assert.match(check.out, /Check failed/)
    assert.equal(fs.readFileSync(memFile, 'utf8'), original)

    const noUndo = await run(dir, ['trim-memory', '--undo'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(noUndo.code, 1)
    assert.match(noUndo.out, /No trim-memory backup found/)

    // --file override works on an arbitrary path too.
    const altFile = path.join(dir, 'ALT_MEMORY.md')
    fs.writeFileSync(altFile, makeLongMemory(220))
    const altRes = await run(dir, ['trim-memory', '--file', altFile], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(altRes.code, 0, altRes.err)
    assert.ok(countLines(fs.readFileSync(altFile, 'utf8')) <= MEMORY_LINE_LIMIT)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('installed .handoff/leftoff.mjs runs trim-memory offline and help/doctor recognize it', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    const memFile = writeClaudeMemory(home, dir, makeLongMemory(225))

    const help = await run(dir, ['trim-memory', '--help'])
    assert.equal(help.code, 0)
    assert.match(help.out, /200 lines or 25 KB/)

    const out = execFileSync(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'trim-memory'], {
      cwd: dir,
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
    })
    assert.match(out, /Moved overflow out of Claude Code's MEMORY\.md/)
    assert.match(out, /node \.handoff\/leftoff\.mjs trim-memory --undo/)
    assert.ok(countLines(fs.readFileSync(memFile, 'utf8')) <= MEMORY_LINE_LIMIT)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('trim-memory handles a single >25 KB line without losing bytes and works before init', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    const giantLine = `- giant-token: ${'z'.repeat(30_000)}`
    const memFile = writeClaudeMemory(home, dir, `${giantLine}\n`)

    const res = await run(dir, ['trim-memory'], {
      env: { ...process.env, HOME: home, LEFTOFF_DETECT: 'project' },
    })
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /npx leftoff-ai init/)

    const trimmed = fs.readFileSync(memFile, 'utf8')
    assert.ok(countBytes(trimmed) <= MEMORY_BYTE_LIMIT)
    const archive = fs.readFileSync(path.join(dir, ARCHIVE_REL_PATH), 'utf8')
    assert.ok(archive.includes(giantLine))

    const search = await run(dir, ['search', 'giant-token'])
    assert.equal(search.code, 0)
    assert.match(search.out, /archive\/claude-memory\.md/)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('doctor notes when Claude Code MEMORY.md is over the cap without failing doctor', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    writeClaudeMemory(home, dir, makeLongMemory(225))
    const checks = inspectDoctor(dir, { home })
    const memCheck = checks.find((check) => check.id === 'claude-memory')
    assert.ok(memCheck, 'Expected claude-memory doctor check when MEMORY.md is over limit')
    assert.equal(memCheck.ok, true)
    assert.equal(memCheck.level, 'info')
    assert.match(memCheck.detail, /trim-memory/)
  } finally {
    remove(dir)
    remove(home)
  }
})
