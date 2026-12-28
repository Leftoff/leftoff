import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { remove, run, tempDir } from '../test-support/helpers.js'
import {
  RULES_MARK_END,
  RULES_MARK_START,
  mergeRulesBlock,
} from '../src/lib/rules.js'

test('sync-rules works in a fresh repo and is idempotent', async () => {
  const dir = tempDir()
  try {
    const first = await run(dir, ['sync-rules'])
    assert.equal(first.code, 0, first.err)
    assert.match(first.out, /created\s+\.handoff\/RULES\.md/)
    assert.match(first.out, /created\s+CLAUDE\.md/)
    assert.match(first.out, /created\s+AGENTS\.md/)
    assert.match(first.out, /created\s+\.cursor\/rules\/leftoff-rules\.mdc/)

    const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
    const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    const cursor = fs.readFileSync(path.join(dir, '.cursor', 'rules', 'leftoff-rules.mdc'), 'utf8')

    assert.ok(claude.includes(RULES_MARK_START) && claude.includes(RULES_MARK_END))
    assert.ok(agents.includes(RULES_MARK_START) && agents.includes(RULES_MARK_END))
    assert.ok(cursor.startsWith('---\ndescription:'))
    assert.ok(cursor.includes('alwaysApply: true'))
    assert.ok(cursor.includes(RULES_MARK_START) && cursor.includes(RULES_MARK_END))

    const second = await run(dir, ['sync-rules'])
    assert.equal(second.code, 0, second.err)
    assert.match(second.out, /Rules are already in sync/)
  } finally {
    remove(dir)
  }
})

test('sync-rules preserves custom content outside markers and CRLF line endings', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Custom top line.\r\n\r\n<!-- leftoff:start -->\r\nMemory\r\n<!-- leftoff:end -->\r\n\r\nCustom bottom line.\r\n')
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Team AGENTS header\n\nKeep this note.\n')
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.cursor', 'rules', 'leftoff-rules.mdc'),
      '---\ndescription: Custom cursor header\nalwaysApply: false\n---\n\nMy custom Cursor guidance.\n'
    )
    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '# Shared Rules\n\n- Always use strict TypeScript.\n- Never commit secrets.\n')

    const res = await run(dir, ['sync-rules'])
    assert.equal(res.code, 0, res.err)

    const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
    assert.match(claude, /Custom top line\./)
    assert.match(claude, /Custom bottom line\./)
    assert.match(claude, /<!-- leftoff:start -->/)
    assert.match(claude, /Always use strict TypeScript\./)
    assert.match(claude, /\r\n/)

    const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    assert.match(agents, /# Team AGENTS header/)
    assert.match(agents, /Keep this note\./)
    assert.match(agents, /Always use strict TypeScript\./)

    const cursor = fs.readFileSync(path.join(dir, '.cursor', 'rules', 'leftoff-rules.mdc'), 'utf8')
    assert.match(cursor, /description: Custom cursor header/)
    assert.match(cursor, /alwaysApply: false/)
    assert.match(cursor, /My custom Cursor guidance\./)
    assert.match(cursor, /Always use strict TypeScript\./)

    // Updating .handoff/RULES.md replaces ONLY the managed block.
    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '# Shared Rules\n\n- Prefer small PRs.\n')
    const res2 = await run(dir, ['sync-rules'])
    assert.equal(res2.code, 0, res2.err)

    const claude2 = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
    assert.match(claude2, /Custom top line\./)
    assert.match(claude2, /Custom bottom line\./)
    assert.match(claude2, /Prefer small PRs\./)
    assert.doesNotMatch(claude2, /Always use strict TypeScript\./)
    assert.equal(claude2.match(/leftoff:rules:start/g).length, 1)
  } finally {
    remove(dir)
  }
})

test('sync-rules seeds .handoff/RULES.md from existing custom CLAUDE.md when missing', async () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(
      path.join(dir, 'CLAUDE.md'),
      '# Repo Conventions\n\n- Use pnpm, not npm.\n\n<!-- leftoff:start -->\nLeftoff memory block\n<!-- leftoff:end -->\n'
    )
    const res = await run(dir, ['sync-rules'])
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /seeded\s+\.handoff\/RULES\.md \(from CLAUDE\.md\)/)

    const rules = fs.readFileSync(path.join(dir, '.handoff', 'RULES.md'), 'utf8')
    assert.match(rules, /Use pnpm, not npm\./)
    assert.doesNotMatch(rules, /Leftoff memory block/)

    const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    assert.match(agents, /Use pnpm, not npm\./)
  } finally {
    remove(dir)
  }
})

test('sync-rules --check is read-only and exits non-zero on missing source or drift', async () => {
  const dir = tempDir()
  try {
    const missing = await run(dir, ['sync-rules', '--check'])
    assert.equal(missing.code, 1)
    assert.match(missing.out, /\.handoff\/RULES\.md does not exist/)
    assert.match(missing.out, /npx leftoff-ai sync-rules/)
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'RULES.md')), false)

    await run(dir, ['sync-rules'])
    const ok = await run(dir, ['sync-rules', '--check'])
    assert.equal(ok.code, 0, ok.err)
    assert.match(ok.out, /Rules are in sync/)

    const okJson = await run(dir, ['sync-rules', '--check', '--json'])
    assert.equal(okJson.code, 0, okJson.err)
    const parsedOk = JSON.parse(okJson.out)
    assert.equal(parsedOk.inSync, true)
    assert.equal(parsedOk.results.length, 3)

    // Edit .handoff/RULES.md -> drift detected
    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '# Updated\n\n- Run lint.\n')
    const drifted = await run(dir, ['sync-rules', '--check'])
    assert.equal(drifted.code, 1)
    assert.match(drifted.out, /Rules have drifted/)
    assert.match(drifted.out, /CLAUDE\.md/)
    assert.match(drifted.out, /AGENTS\.md/)
    assert.match(drifted.out, /\.cursor\/rules\/leftoff-rules\.mdc/)
    assert.match(drifted.out, /npx leftoff-ai sync-rules/)

    // Sync fixes drift -> check exits 0 again
    await run(dir, ['sync-rules'])
    const fixed = await run(dir, ['sync-rules', '--check'])
    assert.equal(fixed.code, 0, fixed.err)

    // Deleting one target file -> drift detected
    fs.unlinkSync(path.join(dir, 'AGENTS.md'))
    const oneMissing = await run(dir, ['sync-rules', '--check'])
    assert.equal(oneMissing.code, 1)
    assert.match(oneMissing.out, /AGENTS\.md \(file does not exist\)/)
  } finally {
    remove(dir)
  }
})

test('offline project CLI and doctor integrate cleanly with sync-rules', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'])
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'RULES.md')), true)

    // Offline project CLI works after init
    const out = execFileSync(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'sync-rules'], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.match(out, /CLAUDE\.md/)

    const checkOut = execFileSync(process.execPath, [path.join(dir, '.handoff', 'leftoff.mjs'), 'sync-rules', '--check'], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.match(checkOut, /Rules are in sync/)

    // Drift triggers doctor failure; doctor --fix repairs it
    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '# Rules\n\n- Use node --test.\n')
    const docDrift = await run(dir, ['doctor'])
    assert.equal(docDrift.code, 1)
    assert.match(docDrift.out, /Synced rules have drifted/)
    assert.match(docDrift.out, /npx leftoff-ai sync-rules/)

    const docFix = await run(dir, ['doctor', '--fix'])
    assert.equal(docFix.code, 0, docFix.err)
    assert.match(docFix.out, /Rules are synced/)
  } finally {
    remove(dir)
  }
})

test('sync-rules gives plain-English errors for empty rules or unclosed markers, and supports --help', async () => {
  const dir = tempDir()
  try {
    const help = await run(dir, ['sync-rules', '--help'])
    assert.equal(help.code, 0)
    assert.match(help.out, /sync-rules --check/)

    fs.mkdirSync(path.join(dir, '.handoff'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '   \n')
    const empty = await run(dir, ['sync-rules'])
    assert.equal(empty.code, 1)
    assert.match(empty.err, /\.handoff\/RULES\.md is empty/)

    fs.writeFileSync(path.join(dir, '.handoff', 'RULES.md'), '# Rules\n\n- Stay clean.\n')
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Custom\n' + RULES_MARK_START + '\nBroken\n')
    const broken = await run(dir, ['sync-rules'])
    assert.equal(broken.code, 1)
    assert.match(broken.err, /unclosed/)

    assert.throws(() => mergeRulesBlock(RULES_MARK_START + '\noops', '# x'), /unclosed/i)
  } finally {
    remove(dir)
  }
})

test('sync-rules keeps whitespace between status and filename when mixing unchanged and updated', async () => {
  const dir = tempDir()
  try {
    const first = await run(dir, ['sync-rules'])
    assert.equal(first.code, 0, first.err)

    // Drift only AGENTS.md so CLAUDE.md stays unchanged while AGENTS.md is updated.
    const agentsPath = path.join(dir, 'AGENTS.md')
    fs.writeFileSync(agentsPath, fs.readFileSync(agentsPath, 'utf8').replace(RULES_MARK_END, '- drifted line\n' + RULES_MARK_END))

    const mixed = await run(dir, ['sync-rules'])
    assert.equal(mixed.code, 0, mixed.err)
    assert.match(mixed.out, /unchanged\s+CLAUDE\.md/)
    assert.match(mixed.out, /updated\s+AGENTS\.md/)
    assert.match(mixed.out, /unchanged\s+\.cursor\/rules\/leftoff-rules\.mdc/)
    assert.doesNotMatch(mixed.out, /unchanged\S/)
  } finally {
    remove(dir)
  }
})
