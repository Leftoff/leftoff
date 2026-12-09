import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPlugin } from '../scripts/check-directory-plugin.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const real = path.join(repo, 'plugins', 'leftoff-directory')

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) copyDir(src, dest)
    else fs.copyFileSync(src, dest)
  }
}

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-dir-plugin-'))
  copyDir(real, dir)
  return dir
}

const messages = (dir) => checkPlugin(dir).map((p) => p.file + ': ' + p.message).join('\n')

test('the directory edition passes the self-check', () => {
  assert.equal(messages(real), '')
})

test('the directory edition has skills and a command, and nothing that runs', () => {
  for (const skill of ['resume', 'save', 'brief', 'decision', 'setup']) {
    assert.ok(fs.existsSync(path.join(real, 'skills', skill, 'SKILL.md')), skill)
  }
  assert.ok(fs.existsSync(path.join(real, 'commands', 'leftoff.md')))
  for (const gone of ['hooks', '.mcp.json', 'runtime', 'scripts', 'bin']) {
    assert.equal(fs.existsSync(path.join(real, gone)), false, gone)
  }
})

test('the directory edition points to the install page and names no launcher', () => {
  const all = ['skills/setup/SKILL.md', 'README.md'].map((f) => fs.readFileSync(path.join(real, f), 'utf8')).join('\n')
  assert.match(all, /https:\/\/leftoffai\.com\/install\//)
  assert.doesNotMatch(all, /\b(npx|npm|uvx|pipx|bunx?)\b/i)
})

test('starter notes in the setup skill match the templates the command line tool writes', async () => {
  const { TEMPLATES } = await import('../src/hook/engine.js')
  const setup = fs.readFileSync(path.join(real, 'skills', 'setup', 'SKILL.md'), 'utf8')
  for (const [name, template] of Object.entries(TEMPLATES)) {
    assert.ok(setup.includes(template), name + ' template drifted from src/hook/engine.js')
  }
})

test('self-check rejects a script, a shebang and a launcher', () => {
  const dir = sandbox()
  fs.writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\necho hi\n')
  fs.appendFileSync(path.join(dir, 'skills', 'setup', 'SKILL.md'), '\nRun the init with npx somepackage.\n')
  const out = messages(dir)
  assert.match(out, /run\.sh: extension \.sh is not allowed/)
  assert.match(out, /run\.sh: starts with #!/)
  assert.match(out, /names a package launcher \(npx\)/)
})

test('self-check rejects hooks, an MCP file, package files and instruction files', () => {
  const dir = sandbox()
  fs.mkdirSync(path.join(dir, 'hooks'))
  fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), '{"hooks":{}}\n')
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{"mcpServers":{}}\n')
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n')
  fs.writeFileSync(path.join(dir, 'Claude.MD'), 'notes\n')
  const out = messages(dir)
  assert.match(out, /hooks\/hooks\.json: folder "hooks\/" is not allowed/)
  assert.match(out, /\.mcp\.json: file name is not allowed/)
  assert.match(out, /package\.json: file name is not allowed/)
  assert.match(out, /Claude\.MD: file name is not allowed/)
})

test('self-check rejects an unescaped at sign but accepts a backticked one', () => {
  const dir = sandbox()
  const file = path.join(dir, 'skills', 'brief', 'SKILL.md')
  fs.appendFileSync(file, '\nAsk @someone about it.\n')
  assert.match(messages(dir), /brief\/SKILL\.md:\d+: unescaped @/)
  fs.writeFileSync(file, fs.readFileSync(path.join(real, 'skills', 'brief', 'SKILL.md'), 'utf8') + '\nAsk ' + String.fromCharCode(96) + '@someone' + String.fromCharCode(96) + ' about it.\n')
  assert.doesNotMatch(messages(dir), /unescaped @/)
})

test('self-check rejects manifest fields outside the allowed list', () => {
  const dir = sandbox()
  const file = path.join(dir, '.claude-plugin', 'plugin.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  manifest.network = { hosts: ['leftoffai.com'] }
  manifest.hooks = './hooks/hooks.json'
  manifest.surprise = true
  fs.writeFileSync(file, JSON.stringify(manifest))
  const out = messages(dir)
  assert.match(out, /field "network" is not allowed/)
  assert.match(out, /field "hooks" is not allowed/)
  assert.match(out, /field "surprise" is outside the allowed list/)
})

test('self-check rejects shell lines, tool grants and code outside fences in commands', () => {
  const dir = sandbox()
  fs.writeFileSync(path.join(dir, 'commands', 'bad.md'), '---\ndescription: x\nallowed-tools: Bash\n---\n!rm -rf things\nconst a = 1\n')
  const out = messages(dir)
  assert.match(out, /commands\/bad\.md: frontmatter key "allowed-tools"/)
  assert.match(out, /commands\/bad\.md:5: line starts with !/)
  assert.match(out, /commands\/bad\.md:6: code line outside a fenced block/)
})

test('self-check rejects files over the size limit and junk in .claude-plugin', () => {
  const dir = sandbox()
  fs.writeFileSync(path.join(dir, 'big.md'), 'word '.repeat(110000))
  fs.writeFileSync(path.join(dir, '.claude-plugin', 'extra.json'), '{}\n')
  const out = messages(dir)
  assert.match(out, /non-image files total/)
  assert.match(out, /\.claude-plugin\/extra\.json: \.claude-plugin\/ may contain only/)
})
