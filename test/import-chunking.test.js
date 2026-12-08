import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { BIG_IMPORT, IMPORT_CHUNK, findImportSources, planImport, splitText } from '../src/lib/transfer.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

function exportWith(dir, rows, extra = {}) {
  fs.writeFileSync(path.join(dir, 'claude-mem-export.json'), JSON.stringify({ observations: rows, ...extra }))
}

test('every claude-mem row is imported, not just the first 30', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const rows = Array.from({ length: 95 }, (_, i) => ({ title: `Row ${i}`, narrative: `Fact number ${i} about the build. ${'More detail. '.repeat(6)}` }))
    exportWith(dir, rows)
    const plan = planImport(dir, { home: dir })
    assert.deepEqual(plan.warnings, [])
    const text = plan.sources.filter((s) => s.kind === 'claude-mem').map((s) => s.text).join('\n\n')
    for (let i = 0; i < 95; i += 1) assert.ok(text.includes(`Row ${i}\n`), `row ${i} missing`)
    assert.ok(plan.sources.every((s) => s.text.length <= IMPORT_CHUNK))
    assert.ok(plan.sources.filter((s) => s.kind === 'claude-mem').length > 1)
    assert.equal(plan.count, 1)

    const wrote = await run(dir, ['import', '--write'])
    assert.equal(wrote.code, 0, wrote.err)
    assert.match(wrote.out, /Imported 1 source\./)
    const brief = fs.readFileSync(path.join(dir, '.handoff', 'BRIEF.md'), 'utf8')
    assert.match(brief, /claude-mem: claude-mem-export\.json \(part 1 of \d+\)/)
    assert.match(brief, /Row 94\b/)
    const again = await run(dir, ['import', '--write'])
    assert.match(again.out, /Nothing changed/)
  } finally {
    remove(dir)
  }
})

test('a single row over 4,000 characters is split, not cut off', () => {
  const dir = tempDir()
  try {
    const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}: ${'x'.repeat(300)}`).join('\n\n')
    exportWith(dir, [{ title: 'Long one', narrative: paragraphs }])
    const sources = findImportSources(dir, { home: dir })
    assert.ok(sources.length >= 3)
    const joined = sources.map((s) => s.text).join('\n\n')
    for (let i = 0; i < 40; i += 1) assert.ok(joined.includes(`Paragraph ${i}:`), `paragraph ${i} lost`)
    assert.ok(sources.every((s) => s.text.length <= IMPORT_CHUNK))
  } finally {
    remove(dir)
  }
})

test('other long notes are chunked too, and nothing is lost', () => {
  const dir = tempDir()
  try {
    const body = `## Memory\n\n${Array.from({ length: 30 }, (_, i) => `Line ${i} ${'y'.repeat(400)}`).join('\n')}\n`
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), body)
    const sources = findImportSources(dir, { home: dir })
    const joined = sources.map((s) => s.text).join('\n')
    assert.ok(joined.includes('Line 29 '))
  } finally {
    remove(dir)
  }
})

test('rows with no text, bad JSON and wrong shapes produce a plain warning', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    exportWith(dir, [{ title: 'ok', narrative: 'fine' }, {}, { id: 3 }])
    let result = await run(dir, ['import'])
    assert.match(result.err, /2 of 3 rows had no title, narrative, summary or text/)

    fs.writeFileSync(path.join(dir, 'claude-mem-export.json'), '{not json')
    result = await run(dir, ['import'])
    assert.match(result.err, /not valid JSON, so nothing was imported/)
    assert.match(result.out, /No local memory found/)

    fs.writeFileSync(path.join(dir, 'claude-mem-export.json'), JSON.stringify({ rows: [] }))
    result = await run(dir, ['import'])
    assert.match(result.err, /no observations, summaries or sessions arrays/)
  } finally {
    remove(dir)
  }
})

test('a very large import warns about BRIEF size', () => {
  const dir = tempDir()
  try {
    const rows = Array.from({ length: 400 }, (_, i) => ({ title: `Big ${i}`, narrative: 'z'.repeat(400) }))
    exportWith(dir, rows)
    const plan = planImport(dir, { home: dir })
    assert.ok(plan.block.length > BIG_IMPORT)
    assert.match(plan.warnings.join('\n'), /characters\. Agents read BRIEF\.md.*Trim \.handoff\/BRIEF\.md/)
  } finally {
    remove(dir)
  }
})

test('splitText keeps small text whole', () => {
  assert.deepEqual(splitText('short'), ['short'])
  assert.deepEqual(splitText(''), [])
})
