import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { rotateDocument, summarizeDecision } from '../src/hook/engine.js'
import { searchNotes } from '../src/lib/search.js'
import { gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

test('summarizeDecision keeps Decision, Why, and Rejected on one archive line', () => {
  const entry = [
    '## 2026-01-01 09:00 — Use Postgres',
    '',
    '- Decision: Use Postgres for the ledger',
    '- Why: We already run it in production',
    '- Rejected: MongoDB, because joins were awkward',
  ].join('\n')
  assert.equal(
    summarizeDecision(entry),
    '- 2026-01-01 09:00 — Use Postgres — Use Postgres for the ledger | Why: We already run it in production | Rejected: MongoDB, because joins were awkward',
  )
  const plain = '## 2026-01-02 09:00 — Plain\n\n- Decision: Keep it simple'
  assert.equal(summarizeDecision(plain), '- 2026-01-02 09:00 — Plain — Keep it simple')
  const long = `## 2026-01-03 09:00 — Long\n\n- Decision: ${'d'.repeat(400)}\n- Why: ${'w'.repeat(300)}\n- Rejected: ${'r'.repeat(300)}`
  const line = summarizeDecision(long)
  assert.equal(line.length, 600)
  assert.ok(line.endsWith('…'))
  assert.ok(!line.includes('\n'))
})

test('rotateDocument archives Why and Rejected with the decision', () => {
  const entries = []
  for (let day = 1; day <= 4; day += 1) {
    entries.push(`## 2026-02-0${day} 09:00 — Choice ${day}\n\n- Decision: pick ${day}\n- Why: reason ${day}\n- Rejected: option ${day}`)
  }
  const markdown = `# Decisions\n\n${entries.reverse().join('\n\n')}\n`
  const rotated = rotateDocument(markdown, { limit: 2, summarize: summarizeDecision, archiveTitle: 'Archived decisions' })
  assert.equal(rotated.rotated, 2)
  assert.match(rotated.archive, /^- .*Choice 1 — pick 1 \| Why: reason 1 \| Rejected: option 1$/m)
  assert.match(rotated.archive, /^- .*Choice 2 — pick 2 \| Why: reason 2 \| Rejected: option 2$/m)
})

test('decisions rotated past the cap stay searchable by their Why and Rejected text', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    assert.equal((await run(dir, ['init'])).code, 0)
    for (let day = 1; day <= 17; day += 1) {
      const args = ['save', '--decision', `choice number ${day}`, '--why', `because reason${day}word`, '--rejected', `declined alt${day}word`]
      const result = await run(dir, args, { now: new Date(Date.UTC(2026, 0, day, 12, 0, 0)) })
      assert.equal(result.code, 0, result.err)
    }
    const decisions = fs.readFileSync(path.join(dir, '.handoff', 'DECISIONS.md'), 'utf8')
    assert.equal(decisions.match(/^## /gm).length, 15)
    assert.doesNotMatch(decisions, /choice number 1\b/)
    const archivePath = path.join(dir, '.handoff', 'archive', 'decisions.md')
    const archive = fs.readFileSync(archivePath, 'utf8')
    assert.match(archive, /choice number 1 \| Why: because reason1word \| Rejected: declined alt1word/)
    assert.match(archive, /choice number 2 \| Why: because reason2word \| Rejected: declined alt2word/)
    for (const line of archive.split('\n').filter((row) => row.startsWith('- '))) {
      assert.ok(line.includes('| Why: ') && line.includes('| Rejected: '), line)
    }

    const byRejected = searchNotes(dir, 'alt1word')
    assert.ok(byRejected.hits.some((hit) => hit.where === '.handoff/archive/decisions.md' && hit.text.includes('Rejected: declined alt1word')), JSON.stringify(byRejected))
    const byWhy = searchNotes(dir, 'reason2word')
    assert.ok(byWhy.hits.some((hit) => hit.where === '.handoff/archive/decisions.md' && hit.text.includes('Why: because reason2word')), JSON.stringify(byWhy))

    const cli = await run(dir, ['search', 'alt2word'])
    assert.equal(cli.code, 0, cli.err)
    assert.match(cli.out, /archive\/decisions\.md/)
    assert.match(cli.out, /Rejected: declined alt2word/)
  } finally {
    remove(dir)
  }
})

test('search shows a long line around the match instead of cutting it at 200 characters', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    assert.equal((await run(dir, ['init'])).code, 0)
    const file = path.join(dir, '.handoff', 'archive', 'decisions.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `# Archived decisions\n\n- ${'x'.repeat(700)} | Rejected: needleword\n`)
    const result = searchNotes(dir, 'needleword')
    const hit = result.hits.find((row) => row.where === '.handoff/archive/decisions.md')
    assert.ok(hit, JSON.stringify(result))
    assert.match(hit.text, /Rejected: needleword/)
    assert.ok(hit.text.length <= 602)
  } finally {
    remove(dir)
  }
})
