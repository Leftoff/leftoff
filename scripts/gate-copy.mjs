#!/usr/bin/env node
// Resolves <!--V040:ON-->...<!--V040:OFF-->...<!--V040:END--> blocks in the site sources.
// Usage: node scripts/gate-copy.mjs on|off [dir]   (rewrites files in place; run it on a deploy copy)
//        node scripts/gate-copy.mjs check dir      (fails if any marker is left)
// "on" keeps the 0.4.0 copy (auto-sync, Codex / AGENTS.md). "off" keeps the 0.3.1-accurate copy.
// Only ship "on" once leftoff-ai@0.4.0 is live on npm and has been tested end to end.
import fs from 'node:fs'
import path from 'node:path'

const mode = process.argv[2]
const dir = path.resolve(process.argv[3] || 'site')
if (!['on', 'off', 'check'].includes(mode)) {
  console.error('Usage: gate-copy.mjs on|off|check [dir]')
  process.exit(2)
}
const BLOCK = /<!--V040:ON-->([\s\S]*?)(?:<!--V040:OFF-->([\s\S]*?))?<!--V040:END-->/g
const TEXT = /\.(html|txt|js|css|xml|json|webmanifest)$/
let changed = 0
let left = 0
function walk(d) {
  for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
    const file = path.join(d, entry.name)
    if (entry.isDirectory()) walk(file)
    else if (TEXT.test(entry.name)) {
      const text = fs.readFileSync(file, 'utf8')
      if (mode === 'check') {
        if (text.includes('V040:')) { console.error(`marker left in ${file}`); left += 1 }
        continue
      }
      const out = text.replace(BLOCK, (_m, on, off) => (mode === 'on' ? on : off || ''))
      if (out.includes('V040:')) { console.error(`unbalanced marker in ${file}`); left += 1 }
      if (out !== text) { fs.writeFileSync(file, out); changed += 1 }
    }
  }
}
walk(dir)
if (mode !== 'check') console.log(`gate ${mode}: rewrote ${changed} files`)
if (left) process.exit(1)
