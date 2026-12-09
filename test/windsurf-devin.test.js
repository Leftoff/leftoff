// Checks the Windsurf (Devin Desktop) files with the real Devin CLI, which shares Devin Desktop's
// config discovery. These commands work offline and without a login. Hooks only run inside a
// signed-in session, so they are covered by the hook-output tests in codex-windsurf.test.js.
// Skipped unless LEFTOFF_DEVIN_BIN points at a devin binary.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { gitRepo, remove, run, tempDir } from '../test-support/helpers.js'

const DEVIN = process.env.LEFTOFF_DEVIN_BIN
const skip = DEVIN ? false : 'set LEFTOFF_DEVIN_BIN to check the files with Devin CLI'

function devin(cwd, home, args) {
  const result = spawnSync(DEVIN, [...args, '--process-model', 'in-process'], {
    cwd,
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') },
    encoding: 'utf8',
    timeout: 60_000,
  })
  return `${result.stdout}\n${result.stderr}`
}

test('devin: init --windsurf gives an always-on AGENTS.md rule and the Leftoff MCP server, from the root and a subfolder', { skip, timeout: 120_000 }, async () => {
  const dir = fs.realpathSync(tempDir())
  const home = tempDir()
  try {
    gitRepo(dir)
    const init = await run(dir, ['init', '--windsurf'])
    assert.equal(init.code, 0, init.err)
    const sub = path.join(dir, 'packages', 'web')
    fs.mkdirSync(sub, { recursive: true })
    for (const cwd of [dir, sub]) {
      const rules = devin(cwd, home, ['rules', 'list'])
      assert.match(rules, /AGENTS\s+Standard\s+always-on/)
      const servers = devin(cwd, home, ['mcp', 'list'])
      assert.match(servers, /• leftoff/)
      assert.ok(servers.includes(path.join(dir, '.devin', 'mcp_config.json')), servers)
    }
  } finally {
    remove(dir)
    remove(home)
  }
})
