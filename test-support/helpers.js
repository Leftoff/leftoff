import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { main } from '../src/cli.js'

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-'))
}

export function remove(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

export async function run(dir, args, extra = {}) {
  const logs = []
  const warnings = []
  const code = await main(args, {
    cwd: dir,
    // Tool detection looks only at the temp repo, never at this machine's home folder or PATH.
    env: { ...process.env, LEFTOFF_DETECT: 'project' },
    log: (message) => logs.push(message),
    warn: (message) => warnings.push(message),
    ...extra,
  })
  return { code, logs, warnings, out: logs.join('\n'), err: warnings.join('\n') }
}

export function git(dir, args) {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
}

export function gitRepo(dir) {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'leftoff@example.com'])
  git(dir, ['config', 'user.name', 'Leftoff Test'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-m', 'init'])
}

export function snapshot(dir) {
  const files = []
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push([path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full)])
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  files.sort((left, right) => left[0].localeCompare(right[0]))
  return files
}
