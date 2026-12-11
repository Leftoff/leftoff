import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { saveLicense } from '../src/hook/pro.js'
import {
  HINT_INTERVAL_MS,
  MCP_HINT,
  NEWSLETTER_LINE,
  OPT_OUT_LINE,
  PRO_MACHINES_HINT,
  PRO_SYNC_HINT,
  hintsEnabled,
  otherMachineSignal,
  recentCommitters,
  setHints,
  takeHint,
  takeNewsletterLine,
  teamHint,
} from '../src/hook/tips.js'
import { signLicense } from '../src/lib/pro-core.js'
import { gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const quiet = { env: {}, isTTY: true, now: NOW }

function commit(dir, { name, email, file = 'src.txt', body, date = new Date(NOW - 24 * 3600 * 1000).toISOString() }) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), body || `${name} ${Math.random()}\n`)
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  execFileSync('git', ['add', '-A', '-f', file], { cwd: dir, stdio: 'ignore', env })
  execFileSync('git', ['commit', '-m', `by ${name}`], { cwd: dir, stdio: 'ignore', env })
}

function teamRepo(people = 3) {
  const dir = tempDir()
  gitRepo(dir)
  const names = ['Ada', 'Grace', 'Linus', 'Edsger']
  for (let i = 0; i < people; i += 1) commit(dir, { name: names[i], email: `${names[i].toLowerCase()}@example.com` })
  return dir
}

// A clone of someone's repo where the notes were committed elsewhere by the same person.
function secondMachineRepo() {
  const source = tempDir()
  gitRepo(source)
  commit(source, { name: 'Leftoff Test', email: 'leftoff@example.com', file: '.handoff/NEXT.md' })
  commit(source, { name: 'Leftoff Test', email: 'leftoff@example.com', file: '.handoff/SESSIONS.md' })
  const dir = tempDir()
  remove(dir)
  execFileSync('git', ['clone', '-q', source, dir], { stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'leftoff@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Leftoff Test'], { cwd: dir })
  remove(source)
  return dir
}

test('hint wording names real prices and only claims what works today', () => {
  for (const text of [PRO_SYNC_HINT, PRO_MACHINES_HINT]) {
    assert.match(text, /\$6\/month/)
    assert.match(text, /\$60\/year/)
    assert.match(text, /\$49 once/)
    assert.match(text, /https:\/\/leftoffai\.com\/#pro/)
    assert.equal(text.includes('\n'), false)
  }
  assert.match(teamHint(4), /^4 people committed/)
  assert.match(teamHint(4), /\$10 per seat per month/)
  assert.equal(/\b(unlimited|automatic|dashboard|SSO)\b/i.test(`${PRO_SYNC_HINT} ${PRO_MACHINES_HINT} ${teamHint(3)}`), false)
  assert.match(OPT_OUT_LINE, /hints off/)
})

test('sync without a key gets the Pro hint with an opt-out line', () => {
  const dir = tempDir()
  try {
    const hint = takeHint(dir, { ...quiet, trigger: 'sync' })
    assert.equal(hint, `${PRO_SYNC_HINT}\n${OPT_OUT_LINE}`)
  } finally {
    remove(dir)
  }
})

test('at most one hint per day, then again the next day', () => {
  const dir = tempDir()
  try {
    assert.ok(takeHint(dir, { ...quiet, trigger: 'sync' }))
    assert.equal(takeHint(dir, { ...quiet, trigger: 'sync', now: NOW + 1000 }), null)
    assert.equal(takeHint(dir, { ...quiet, trigger: 'sync', now: NOW + HINT_INTERVAL_MS - 1 }), null)
    assert.ok(takeHint(dir, { ...quiet, trigger: 'sync', now: NOW + HINT_INTERVAL_MS }))
  } finally {
    remove(dir)
  }
})

test('never without a terminal, in CI, in an agent, or with LEFTOFF_NO_TIPS', () => {
  const dir = tempDir()
  try {
    assert.equal(takeHint(dir, { ...quiet, trigger: 'sync', isTTY: false }), null)
    assert.equal(fs.existsSync(path.join(dir, '.handoff', 'state', 'tips.json')), false)
    for (const env of [
      { LEFTOFF_NO_TIPS: '1' }, { CI: 'true' }, { CLAUDECODE: '1' }, { CLAUDE_CODE_ENTRYPOINT: 'cli' },
      { CURSOR_AGENT: '1' }, { CODEX_SANDBOX: 'seatbelt' }, { GEMINI_CLI: '1' },
    ]) {
      assert.equal(takeHint(dir, { ...quiet, trigger: 'sync', env }), null, JSON.stringify(env))
    }
    assert.equal(takeHint(dir, { ...quiet, trigger: 'sync', env: { LEFTOFF_NO_TIPS: '0' } }), `${PRO_SYNC_HINT}\n${OPT_OUT_LINE}`)
  } finally {
    remove(dir)
  }
})

test('nothing for a logged-in Pro user on sync, nothing for a Team user ever', () => {
  for (const plan of ['pro', 'team']) {
    const dir = teamRepo(2)
    try {
      const key = signLicense({ id: 'lic-1', plan, ...(plan === 'team' ? { teamId: 't1' } : {}) }, 'tip-secret')
      saveLicense(dir, key)
      assert.equal(takeHint(dir, { ...quiet, trigger: 'sync' }), null, plan)
      const status = takeHint(dir, { ...quiet, trigger: 'status' })
      if (plan === 'team') assert.equal(status, null)
      else assert.equal(status, `${teamHint(3)}\n${OPT_OUT_LINE}`)
    } finally {
      remove(dir)
    }
  }
})

test('a repo with several recent committers suggests Team, bots and old commits do not count', () => {
  const dir = teamRepo(1)
  try {
    assert.equal(takeHint(dir, { ...quiet, trigger: 'status' }), null)
    commit(dir, { name: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com' })
    commit(dir, { name: 'Old Timer', email: 'old@example.com', date: new Date(NOW - 90 * 24 * 3600 * 1000).toISOString() })
    assert.equal(recentCommitters(dir, NOW), 2, 'the test repo owner and Ada; the bot and the old commit do not count')
    assert.equal(takeHint(dir, { ...quiet, trigger: 'status', now: NOW + 5 }), null)
  } finally {
    remove(dir)
  }
  const three = teamRepo(2)
  try {
    assert.equal(recentCommitters(three, NOW), 3)
    assert.equal(takeHint(three, { ...quiet, trigger: 'status' }), `${teamHint(3)}\n${OPT_OUT_LINE}`)
    assert.equal(takeHint(three, { ...quiet, trigger: 'status', now: NOW + 1000 }), null, 'only once a day')
  } finally {
    remove(three)
  }
})

test('a second machine is detected from notes committed elsewhere by the same person', () => {
  const clone = secondMachineRepo()
  try {
    assert.equal(otherMachineSignal(clone, NOW), true)
    assert.equal(takeHint(clone, { ...quiet, trigger: 'status' }), `${PRO_MACHINES_HINT}\n${OPT_OUT_LINE}`)
  } finally {
    remove(clone)
  }
  const alone = tempDir()
  try {
    gitRepo(alone)
    commit(alone, { name: 'Leftoff Test', email: 'leftoff@example.com', file: '.handoff/NEXT.md' })
    commit(alone, { name: 'Leftoff Test', email: 'leftoff@example.com', file: '.handoff/SESSIONS.md' })
    assert.equal(otherMachineSignal(alone, NOW), false, 'commits made in this clone are not another machine')
    assert.equal(takeHint(alone, { ...quiet, trigger: 'status' }), null)
  } finally {
    remove(alone)
  }
})

test('a logged-in user is not told about a second machine', () => {
  const clone = secondMachineRepo()
  try {
    saveLicense(clone, signLicense({ id: 'lic-2', plan: 'pro' }, 'tip-secret'))
    assert.equal(takeHint(clone, { ...quiet, trigger: 'status' }), null)
  } finally {
    remove(clone)
  }
})

test('the one-time MCP tip shares the daily budget', () => {
  const dir = tempDir()
  try {
    assert.equal(takeHint(dir, { ...quiet, trigger: 'init', mcpHint: true }), `${MCP_HINT}\n${OPT_OUT_LINE}`)
    assert.equal(takeHint(dir, { ...quiet, trigger: 'init', mcpHint: true, now: NOW + HINT_INTERVAL_MS + 1 }), null, 'shown once ever')
  } finally {
    remove(dir)
  }
})

test('hints off is remembered per person and per project, and hints on brings them back', async () => {
  const dir = tempDir()
  const home = tempDir()
  try {
    const env = { HOME: home }
    assert.equal(hintsEnabled(dir, env), true)
    const off = await run(dir, ['hints', 'off'], { env })
    assert.equal(off.code, 0)
    assert.match(off.out, /Upgrade hints are off/)
    assert.equal(hintsEnabled(dir, env), false)
    assert.equal(takeHint(dir, { ...quiet, env, trigger: 'sync' }), null)
    // Another project, same person: still off.
    const other = tempDir()
    try {
      assert.equal(hintsEnabled(other, env), false)
      assert.equal(takeHint(other, { ...quiet, env, trigger: 'sync' }), null)
    } finally {
      remove(other)
    }
    const status = await run(dir, ['hints'], { env })
    assert.match(status.out, /off/)
    const on = await run(dir, ['hints', 'on'], { env })
    assert.match(on.out, /Upgrade hints are on/)
    assert.equal(takeHint(dir, { ...quiet, env, trigger: 'sync' }), `${PRO_SYNC_HINT}\n${OPT_OUT_LINE}`)
    // The daily limit is per person too: a second project the same day stays quiet.
    const second = tempDir()
    try {
      assert.equal(takeHint(second, { ...quiet, env, trigger: 'sync', now: NOW + 5000 }), null)
    } finally {
      remove(second)
    }
    setHints(dir, true, { env })
    assert.match((await run(dir, ['hints', 'bogus'], { env })).err, /Usage: hints/)
  } finally {
    remove(dir)
    remove(home)
  }
})

test('`sync` without a key prints the hint after the error, only in a terminal, and only once a day', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'], { isTTY: false, env: {} })
    const piped = await run(dir, ['sync'], { isTTY: false, env: {}, tipNow: NOW })
    assert.equal(piped.code, 1)
    assert.match(piped.err, /Not logged in/)
    assert.doesNotMatch(piped.out, /\$6\/month/)

    const first = await run(dir, ['sync', 'push'], { isTTY: true, env: {}, tipNow: NOW })
    assert.equal(first.code, 1)
    assert.match(first.err, /Not logged in/)
    assert.equal(first.logs.at(-1), `${PRO_SYNC_HINT}\n${OPT_OUT_LINE}`)
    assert.match(first.out, /\$6\/month, \$60\/year, or \$49 once/)
    const second = await run(dir, ['sync'], { isTTY: true, env: {}, tipNow: NOW + 1000 })
    assert.doesNotMatch(second.out, /\$6\/month/)
    const agent = await run(dir, ['sync'], { isTTY: true, env: { CLAUDECODE: '1' }, tipNow: NOW + 3 * HINT_INTERVAL_MS })
    assert.doesNotMatch(agent.out, /\$6\/month/)
    const key = await run(dir, ['sync', 'key', 'show'], { isTTY: true, env: {}, tipNow: NOW + 3 * HINT_INTERVAL_MS })
    assert.doesNotMatch(key.out, /\$6\/month/)
  } finally {
    remove(dir)
  }
})

test('init and status show a hint for a person at a terminal, never in JSON, a pipe, or an agent', async () => {
  const dir = teamRepo(3)
  try {
    const piped = await run(dir, ['init'], { isTTY: false, env: {} })
    assert.equal(piped.code, 0, piped.err)
    assert.doesNotMatch(piped.out, /leftoffai\.com/)
    assert.doesNotMatch((await run(dir, ['status'], { isTTY: true, env: { CURSOR_AGENT: '1' }, tipNow: NOW })).out, /leftoffai\.com/)
    assert.doesNotMatch((await run(dir, ['status', '--json'], { isTTY: true, env: {}, tipNow: NOW })).out, /leftoffai\.com/)
    JSON.parse((await run(dir, ['status', '--json'], { isTTY: true, env: {}, tipNow: NOW })).out)
    const human = await run(dir, ['status'], { isTTY: true, env: {}, tipNow: NOW })
    assert.equal(human.logs.at(-1), `${teamHint(4)}\n${OPT_OUT_LINE}`)
    const again = await run(dir, ['status'], { isTTY: true, env: {}, tipNow: NOW + 1000 })
    assert.doesNotMatch(again.out, /leftoffai\.com/)
    const off = await run(dir, ['status'], { isTTY: true, env: { LEFTOFF_NO_TIPS: '1' }, tipNow: NOW + 3 * HINT_INTERVAL_MS })
    assert.doesNotMatch(off.out, /leftoffai\.com/)
  } finally {
    remove(dir)
  }
})

test('the installed script and hooks never print a hint', async () => {
  const dir = tempDir()
  try {
    await run(dir, ['init'], { isTTY: false, env: {} })
    for (const file of fs.readdirSync(path.join(dir, '.handoff', 'hooks'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, '.handoff', 'hooks', file), 'utf8'), /takeHint|takeTip|tips\.mjs/)
    }
    assert.doesNotMatch(fs.readFileSync(path.join(dir, '.handoff', 'leftoff.mjs'), 'utf8'), /takeHint|takeTip|tips\.mjs/)
  } finally {
    remove(dir)
  }
})

test('init prints one newsletter line, once, only for a person at a terminal', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    const env = { LEFTOFF_CONFIG_DIR: path.join(dir, '.cfg') }
    const piped = await run(dir, ['init'], { isTTY: false, env })
    assert.equal(piped.code, 0, piped.err)
    assert.doesNotMatch(piped.out, /newsletter/i)
    const agent = await run(dir, ['init'], { isTTY: true, env: { ...env, CLAUDECODE: '1' } })
    assert.doesNotMatch(agent.out, /newsletter/i)
    const ci = await run(dir, ['init'], { isTTY: true, env: { ...env, CI: 'true' } })
    assert.doesNotMatch(ci.out, /newsletter/i)
    const first = await run(dir, ['init'], { isTTY: true, env })
    assert.equal(first.code, 0, first.err)
    const lines = first.out.split('\n').filter((line) => /newsletter/i.test(line))
    assert.deepEqual(lines, [NEWSLETTER_LINE])
    assert.match(NEWSLETTER_LINE, /leftoffai\.com\/newsletter/)
    assert.ok(!NEWSLETTER_LINE.includes('\n'))
    const second = await run(dir, ['init'], { isTTY: true, env })
    assert.doesNotMatch(second.out, /newsletter/i)
  } finally {
    remove(dir)
  }
})

test('the newsletter line respects hints off and never throws', async () => {
  const dir = tempDir()
  try {
    gitRepo(dir)
    assert.equal(takeNewsletterLine(dir, { env: { LEFTOFF_NO_TIPS: '1' }, isTTY: true }), null)
    assert.equal(takeNewsletterLine(dir, { env: {}, isTTY: false }), null)
    const env = { LEFTOFF_CONFIG_DIR: path.join(dir, '.cfg') }
    await run(dir, ['hints', 'off'], { env })
    assert.equal(takeNewsletterLine(dir, { env, isTTY: true }), null)
    const off = await run(dir, ['init'], { isTTY: true, env })
    assert.equal(off.code, 0, off.err)
    assert.doesNotMatch(off.out, /newsletter/i)
    const odd = tempDir()
    fs.writeFileSync(path.join(odd, '.handoff'), 'a file, not a folder')
    assert.doesNotThrow(() => takeNewsletterLine(odd, { env: {}, isTTY: true }))
    remove(odd)
  } finally {
    remove(dir)
  }
})
