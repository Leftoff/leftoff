import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleMcp } from '../src/hook/mcp.js'
import { buildDigest } from '../src/lib/digest.js'
import { findImportSources } from '../src/lib/transfer.js'
import { git, gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

test('stdin JSON save keeps dont on the installed script', async () => {
  const dir = tempDir()
  try {
    assert.equal((await run(dir, ['init'])).code, 0)
    const child = spawnSync(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'save'], {
      cwd: dir,
      input: JSON.stringify({
        did: 'from stdin',
        next: ['ship the form'],
        files: ['src/form.js'],
        dont: ['do not retry auth'],
        blocked: ['waiting on keys'],
      }),
      encoding: 'utf8',
    })
    assert.equal(child.status, 0, child.stderr)
    const next = fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8')
    assert.match(next, /do not retry auth/)
    assert.match(next, /waiting on keys/)
    assert.match(next, /ship the form/)
  } finally {
    remove(dir)
  }
})

test('two plan saves both survive, and a conflicted NEXT.md is rebuilt', async () => {
  const dir = tempDir()
  try {
    assert.equal((await run(dir, ['save', '--next', 'From session A'], { cwd: dir })).code, 1)
    await run(dir, ['init'])
    assert.equal((await run(dir, ['save', '--next', 'From session A'])).code, 0)
    assert.equal((await run(dir, ['save', '--next', 'From session B', '--dont', 'skip the cache'])).code, 0)
    const next = () => fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8')
    assert.match(next(), /From session A/)
    assert.match(next(), /From session B/)
    assert.match(next(), /skip the cache/)
    assert.equal(fs.readdirSync(path.join(dir, '.handoff', 'next')).filter((name) => name.endsWith('.md')).length, 2)
    fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), `<<<<<<<\nours\n=======\ntheirs\n>>>>>>>\n`)
    const brief = await run(dir, ['brief'])
    assert.match(brief.out, /From session A/)
    assert.match(brief.out, /From session B/)
    assert.doesNotMatch(next(), /<<<<<<<</)
  } finally {
    remove(dir)
  }
})

test('search finds a decision and a commit that touched the notes', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    await run(dir, ['save', '--decision', 'Use sqlite for the ledger', '--why', 'One file'], {
      now: new Date('2026-07-01T12:00:00Z'),
    })
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'Notes: choose sqlite for the ledger'])
    const text = await run(dir, ['search', 'sqlite', 'ledger'])
    assert.equal(text.code, 0, text.err)
    assert.match(text.out, /DECISIONS\.md/)
    assert.match(text.out, /git /)
    const json = JSON.parse((await run(dir, ['search', 'sqlite', '--json'])).out)
    assert.ok(json.hits.length >= 2)
    const mcp = await handleMcp(dir, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'leftoff_search', arguments: { query: 'sqlite' } },
    })
    assert.equal(mcp.result.isError, false)
    assert.match(mcp.result.content[0].text, /sqlite/i)
  } finally {
    remove(dir)
  }
})

test('import previews then writes, and a second write stays the same', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    await run(dir, ['init'])
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Rules\n\n## Memory\n\nThe billing service invoices monthly.\n')
    fs.mkdirSync(path.join(dir, 'memory-bank'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'memory-bank', 'projectbrief.md'), 'Invoices for small teams.\n')
    fs.writeFileSync(path.join(dir, 'memory-bank', 'activeContext.md'), 'Next: ship the receipt.\n')
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cursor', 'rules', 'house.mdc'), '---\ndescription: house\n---\n\nUse UTC.\n')
    fs.writeFileSync(path.join(dir, '.cursorrules'), 'Prefer small diffs.\n')
    const slug = path.resolve(dir).replace(/[\\/]/g, '-')
    const memory = path.join(home, '.claude', 'projects', slug, 'memory')
    fs.mkdirSync(memory, { recursive: true })
    fs.writeFileSync(path.join(memory, 'MEMORY.md'), 'Remember the tax rate.\n')
    assert.ok(findImportSources(dir, { home }).some((source) => source.text.includes('Remember the tax rate')))
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), `${JSON.stringify({ autoMemoryDirectory: memory })}\n`)
    fs.writeFileSync(path.join(dir, 'claude-mem-export.json'), JSON.stringify({
      observations: [{ title: 'Tax rounding', narrative: 'Round half away from zero.' }],
    }))
    const dry = await run(dir, ['import'])
    assert.match(dry.out, /Dry run/)
    assert.doesNotMatch(fs.readFileSync(path.join(dir, '.handoff', 'BRIEF.md'), 'utf8'), /leftoff:import/)
    const wrote = await run(dir, ['import', '--write'])
    assert.equal(wrote.code, 0, wrote.err)
    const brief = fs.readFileSync(path.join(dir, '.handoff', 'BRIEF.md'), 'utf8')
    assert.match(brief, /billing service/)
    assert.match(brief, /Invoices for small teams/)
    assert.match(brief, /Use UTC/)
    assert.match(brief, /Prefer small diffs/)
    assert.match(brief, /Remember the tax rate/)
    assert.match(brief, /Round half away from zero/)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8'), /ship the receipt/)
    const again = await run(dir, ['import', '--write'])
    assert.equal(again.code, 0, again.err)
    assert.match(again.out, /Nothing changed/)
    assert.doesNotMatch(again.out, /Imported /)
    assert.equal(fs.readFileSync(path.join(dir, '.handoff', 'BRIEF.md'), 'utf8'), brief)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('export previews, keeps outside text, and is idempotent', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    await run(dir, ['save', '--next', 'Ship the receipt'], { now: new Date('2026-08-01T00:00:00Z') })
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# House rules\n\nUse tabs.\n')
    const before = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    const dry = await run(dir, ['export', '--agents'])
    assert.match(dry.out, /Dry run/)
    assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), before)
    assert.equal((await run(dir, ['export', '--agents', '--write'])).code, 0)
    const written = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    assert.match(written, /House rules/)
    assert.match(written, /Use tabs/)
    assert.match(written, /leftoff:notes/)
    assert.match(written, /Ship the receipt/)
    assert.equal((await run(dir, ['export', '--agents', '--write'])).code, 0)
    assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), written)
  } finally {
    remove(dir)
  }
})

test('digest uses the period and init --digest adds a local workflow', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    await run(dir, ['init'])
    assert.equal(buildDigest(dir, { now: new Date('2026-08-15T00:00:00Z') }).text.trim(), 'No notes in this period.')
    await run(dir, ['save', '--decision', 'Keep receipts', '--why', 'Audit'], {
      now: new Date('2020-01-01T00:00:00Z'),
    })
    await run(dir, ['save', '--decision', 'Bill weekly', '--why', 'Cash', '--next', 'Send the first invoice'], {
      now: new Date('2026-08-10T00:00:00Z'),
    })
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'Notes for the week'])
    const digest = await run(dir, ['digest'], { now: new Date('2026-08-15T00:00:00Z') })
    assert.match(digest.out, /Bill weekly/)
    assert.match(digest.out, /Send the first invoice/)
    assert.doesNotMatch(digest.out, /Keep receipts/)
    assert.match(digest.out, /People named:/)
    const installed = await run(dir, ['init', '--digest'])
    assert.equal(installed.code, 0, installed.err)
    const workflow = fs.readFileSync(path.join(dir, '.github', 'workflows', 'leftoff-digest.yml'), 'utf8')
    assert.match(workflow, /leftoff:digest/)
    assert.match(workflow, /\/api\/team\?op=status/)
    assert.doesNotMatch(workflow, /leftoffai\.com\/api\/sync/)
    assert.match(workflow, /SLACK_WEBHOOK_URL/)
    assert.match(workflow, /No notes in this period/)
    assert.match(workflow, /digest-gate/)
    assert.match(workflow, /Not posting to Slack/)
  } finally {
    remove(dir)
  }
})
