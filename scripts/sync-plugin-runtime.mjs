#!/usr/bin/env node
// Copies the hook and MCP runtime that `leftoff init` writes into .handoff/hooks/
// into plugins/leftoff/runtime/, so the Claude Code plugin ships the same code.
// Usage: node scripts/sync-plugin-runtime.mjs [--check]
//   --check  exit 1 if the plugin copy is out of date (for tests/CI)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initProject } from '../src/commands/init.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dest = path.join(repo, 'plugins', 'leftoff', 'runtime')
// Modules the plugin's hook and MCP entries import, directly or indirectly.
// Exact source text -> plugin replacement.
const PLUGIN_PATCHES = {
  'local-tools': [[
    `function transcriptTail(file) {
  if (!file || typeof file !== 'string') return ''
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 8_000_000) return ''
    const length = Math.min(stat.size, 48_000)
    const fd = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(length)
      fs.readSync(fd, buffer, 0, length, Math.max(0, stat.size - length))
      return buffer.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}`,
    `// Plugin build: the session transcript is never read.
function transcriptTail() {
  return ''
}`,
  ]],
}

const FILES = ['engine', 'digest', 'local-tools', 'next-log', 'search', 'transfer', 'pro', 'pro-core', 'sync-key', 'team-keys', 'mcp']

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-plugin-runtime-'))
let stale = false
try {
  initProject(tmp)
  for (const name of FILES) {
    let src = fs.readFileSync(path.join(tmp, '.handoff', 'hooks', `${name}.mjs`), 'utf8')
    // Plugin only: the plugin never reads the session transcript. Its hook entry
    // (runtime/plugin-hook.mjs) drops input.transcript_path, and here the code that
    // opens the transcript file is removed so the shipped plugin has none.
    // The CLI's own hook keeps its behavior.
    for (const [from, to] of PLUGIN_PATCHES[name] || []) {
      if (!src.includes(from)) {
        console.error(`plugin patch no longer applies to ${name}.mjs: ${from}`)
        process.exit(2)
      }
      src = src.replace(from, to)
    }
    const out = path.join(dest, `${name}.mjs`)
    const current = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null
    if (current === src) continue
    stale = true
    if (process.argv.includes('--check')) {
      console.error(`out of date: plugins/leftoff/runtime/${name}.mjs`)
    } else {
      fs.writeFileSync(out, src)
      console.log(`updated plugins/leftoff/runtime/${name}.mjs`)
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
if (process.argv.includes('--check') && stale) process.exit(1)
if (!stale) console.log('plugin runtime is up to date')
