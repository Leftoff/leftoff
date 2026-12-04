import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  applySave,
  formatStamp,
  meaningfulChange,
  renderContext,
  replaceSection,
  rotateDocument,
  summarizeSession,
  TEMPLATES,
  tidyMemory,
} from '../src/hook/engine.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

test('rotateDocument keeps the newest entries and summarizes the rest', () => {
  const entries = []
  for (let day = 1; day <= 10; day += 1) {
    const stamp = `2026-01-${String(day).padStart(2, '0')} 09:00`
    entries.push(`## ${stamp} — Day ${day}\n\n- Did: work ${day}`)
  }
  const markdown = `# Sessions\n\nNewest first.\n\n${entries.join('\n\n')}\n`
  const rotated = rotateDocument(markdown, {
    limit: 8,
    summarize: summarizeSession,
    archive: '',
    archiveTitle: 'Archived sessions',
  })
  assert.equal(rotated.rotated, 2)
  assert.match(rotated.markdown.split('\n')[4], /Day 10/)
  assert.doesNotMatch(rotated.markdown, /Day 1\b/)
  assert.doesNotMatch(rotated.markdown, /Day 2\b/)
  assert.match(rotated.markdown, /Day 3\b/)
  assert.match(rotated.archive, /Day 1 — work 1/)
  assert.match(rotated.archive, /Day 2 — work 2/)
  const again = rotateDocument(rotated.markdown, {
    limit: 8,
    summarize: summarizeSession,
    archive: rotated.archive,
    archiveTitle: 'Archived sessions',
  })
  assert.equal(again.changed, false)
  assert.equal(again.rotated, 0)
})

test('rotateDocument sorts oldest-first notes into newest-first', () => {
  const markdown = `# Decisions\n\n## 2026-01-01 00:00 — Old\n\n- Decision: old\n\n## 2026-04-01 00:00 — New\n\n- Decision: new\n`
  const rotated = rotateDocument(markdown, { limit: 15, summarize: summarizeSession, archiveTitle: 'Archived decisions' })
  const first = rotated.markdown.split('\n').find((line) => line.startsWith('## '))
  assert.match(first, /New/)
})

test('replaceSection swaps one list and leaves the next heading', () => {
  const next = replaceSection(TEMPLATES.next, '## Now', ['Wire the API', 'Add a test'])
  assert.match(next, /- Wire the API/)
  assert.match(next, /## Blocked/)
  assert.match(next, /- \(nothing\)/)
  assert.doesNotMatch(next, /nothing yet/)
})

test('save updates next, rotates sessions, and tidy is idempotent', async () => {
  const dir = tempDir()
  try {
    assert.equal((await run(dir, ['init'])).code, 0)
    const now = new Date('2026-06-15T12:30:00Z')
    for (let day = 1; day <= 9; day += 1) {
      const result = await run(dir, ['save', '--did', `task ${day}`, '--next', `step ${day}`, '--files', `src/${day}.js`], {
        now: new Date(Date.UTC(2026, 0, day, 12, 0, 0)),
      })
      assert.equal(result.code, 0, result.err)
    }
    const sessions = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    assert.equal(sessions.match(/^## /gm).length, 8)
    assert.match(sessions, /task 9/)
    assert.doesNotMatch(sessions, /task 1/)
    const archive = fs.readFileSync(path.join(dir, '.handoff', 'archive', 'sessions.md'), 'utf8')
    assert.match(archive, /task 1/)
    const next = fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8')
    assert.match(next, /step 9/)
    assert.doesNotMatch(next, /leftoff:template/)
    const tidy = await run(dir, ['tidy'])
    assert.equal(tidy.code, 0)
    assert.match(tidy.out, /already within the caps/)
    assert.equal(formatStamp(now), '2026-06-15 12:30')
  } finally {
    remove(dir)
  }
})

test('renderContext stays inside the budget and skips untouched templates', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    const empty = renderContext(dir)
    assert.match(empty, /Not filled in yet/)
    assert.doesNotMatch(empty, /Fill in on the first session/)
    fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), `# Brief\n\n${'alpha '.repeat(5000)}\n`)
    const text = renderContext(dir)
    assert.ok(text.length <= 8000)
    assert.match(text, /truncated/)
    const saved = applySave(dir, { decision: 'Use JWT', why: 'Stateless', rejected: 'Server sessions', now: new Date('2026-02-02T00:00:00Z') })
    assert.ok(saved.notes.some((note) => note.includes('DECISIONS')))
    assert.match(renderContext(dir), /Use JWT/)
  } finally {
    remove(dir)
  }
})

test('meaningfulChange ignores memory-only edits', () => {
  const before = '?? .handoff/NEXT.md'
  assert.equal(meaningfulChange(before, before), false)
  assert.equal(meaningfulChange(before, '?? .handoff/NEXT.md\n?? .handoff/SESSIONS.md'), false)
  assert.equal(meaningfulChange(before, '?? .handoff/NEXT.md\n M src/app.js'), true)
  assert.equal(meaningfulChange(null, ' M src/app.js'), false)
})

test('tidy sorts a hand-appended session log', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    fs.writeFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), `# Sessions\n\n## 2026-01-01 00:00 — Old\n\n- Did: old\n\n## 2026-03-01 00:00 — New\n\n- Did: new\n`)
    const result = tidyMemory(dir)
    assert.ok(result.some((note) => note.includes('reordered')))
    const text = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    assert.ok(text.indexOf('New') < text.indexOf('Old'))
  } finally {
    remove(dir)
  }
})
