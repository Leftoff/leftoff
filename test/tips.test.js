import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { saveLicense } from '../src/hook/pro.js'
import { FREE_TIP_TEXT, TIP_INTERVAL_MS, TIP_TEXT, takeTip } from '../src/hook/tips.js'
import { signLicense } from '../src/lib/pro-core.js'
import { remove, run, tempDir } from '../test-support/helpers.js'

const NOW = Date.UTC(2026, 11, 4, 18, 0, 0)
const quiet = { env: {}, isTTY: true, now: NOW }

test('the hint is one line pointing at the site', () => {
  assert.equal(TIP_TEXT.includes('\n'), false)
  assert.match(TIP_TEXT, /https:\/\/leftoffai\.com$/)
  assert.match(TIP_TEXT, /^Tip: Leftoff Pro /)
  assert.equal(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/.test(TIP_TEXT.replaceAll('Leftoff Pro', '')), false)
})

test('shows once, then stays quiet for 7 days, then shows again', () => {
  const dir = tempDir()
  try {
    assert.equal(takeTip(dir, quiet), TIP_TEXT)
    assert.equal(takeTip(dir, { ...quiet, now: NOW + 1000 }), null)
    assert.equal(takeTip(dir, { ...quiet, now: NOW + TIP_INTERVAL_MS - 1 }), null)
    assert.equal(takeTip(dir, { ...quiet, now: NOW + TIP_INTERVAL_MS }), TIP_TEXT)
    assert.match(fs.readFileSync(path.join(dir, '.handoff', 'state', 'tips.json'), 'utf8'), /lastShown/)
  } finally {
    remove(dir)
  }
})

test('never when stdout is not a TTY, and LEFTOFF_NO_TIPS or CI turns it off', () => {
  const dir = tempDir()
  try {
    assert.equal(takeTip(dir, { ...quiet, isTTY: false }), null)
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'state', 'tips.json')), false)
    assert.equal(takeTip(dir, { ...quiet, env: { LEFTOFF_NO_TIPS: '1' } }), null)
    assert.equal(takeTip(dir, { ...quiet, env: { CI: 'true' } }), null)
    assert.equal(takeTip(dir, { ...quiet, env: { CLAUDECODE: '1' } }), null)
    assert.equal(takeTip(dir, quiet), TIP_TEXT)
  } finally {
    remove(dir)
  }
})

test('never for a logged-in Pro or Team user', () => {
  for (const plan of ['pro', 'team']) {
    const dir = tempDir()
    try {
      const key = signLicense({ id: 'lic-1', plan, ...(plan === 'team' ? { teamId: 't1' } : {}) }, 'tip-secret')
      saveLicense(dir, key)
      assert.equal(takeTip(dir, quiet), null, plan)
    } finally {
      remove(dir)
    }
  }
})

test('init and status show it for a person at a terminal, only once, and never in JSON or without a TTY', async () => {
  const dir = tempDir()
  try {
    const piped = await run(dir, ['init'], { isTTY: false, env: {} })
    assert.equal(piped.code, 0, piped.err)
    assert.doesNotMatch(piped.out, /leftoffai\.com/)

    const first = await run(dir, ['init'], { isTTY: true, env: {}, tipNow: NOW })
    assert.equal(first.logs.at(-1), FREE_TIP_TEXT)
    const second = await run(dir, ['status'], { isTTY: true, env: {}, tipNow: NOW + 1000 })
    assert.doesNotMatch(second.out, /leftoffai\.com/)

    const later = await run(dir, ['status', '--json'], { isTTY: true, env: {}, tipNow: NOW + TIP_INTERVAL_MS + 1 })
    assert.doesNotMatch(later.out, /leftoffai\.com/)
    JSON.parse(later.out)
    const human = await run(dir, ['status'], { isTTY: true, env: {}, tipNow: NOW + TIP_INTERVAL_MS + 2 })
    assert.equal(human.logs.at(-1), TIP_TEXT)
    const off = await run(dir, ['status'], { isTTY: true, env: { LEFTOFF_NO_TIPS: '1' }, tipNow: NOW + 3 * TIP_INTERVAL_MS })
    assert.doesNotMatch(off.out, /leftoffai\.com/)
  } finally {
    remove(dir)
  }
})

test('the installed script and hooks never print the hint', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'], { isTTY: false, env: {} })
    for (const file of fs.readdirSync(path.join(dir, '.handoff', 'hooks'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, '.handoff', 'hooks', file), 'utf8'), /Leftoff Pro syncs these notes|takeTip/)
    }
    assert.doesNotMatch(fs.readFileSync(path.join(dir, '.handoff', 'leftoff.mjs'), 'utf8'), /takeTip|tips\.mjs/)
  } finally {
    remove(dir)
  }
})
