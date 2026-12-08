#!/usr/bin/env node
// Resolves gated copy blocks in the site sources:
//   <!--V040:ON-->...<!--V040:OFF-->...<!--V040:END-->         copy that needs leftoff-ai >= 0.4.0
//   <!--PROMONTH:ON-->...<!--PROMONTH:OFF-->...<!--PROMONTH:END-->  the Pro monthly / yearly tier
// Usage: node scripts/gate-copy.mjs on|off [dir] [--gate V040|PROMONTH]   (rewrites files in place; use a deploy copy)
//        node scripts/gate-copy.mjs check dir                              (fails if any marker or placeholder is left)
// PROMONTH on needs LEFTOFF_PRO_MONTH_URL and LEFTOFF_PRO_YEAR_URL (live Payment Link URLs). Only turn it
// on after the Stripe test-mode flow passed and the live links exist.
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const gateIndex = args.indexOf('--gate')
const gate = gateIndex >= 0 ? args[gateIndex + 1] : 'V040'
const positional = gateIndex >= 0 ? args.filter((_, i) => i !== gateIndex && i !== gateIndex + 1) : args
const mode = positional[0]
const dir = path.resolve(positional[1] || 'site')
const GATES = ['V040', 'PROMONTH']
const PLACEHOLDERS = { __PRO_MONTH_URL__: 'LEFTOFF_PRO_MONTH_URL', __PRO_YEAR_URL__: 'LEFTOFF_PRO_YEAR_URL' }
if (!['on', 'off', 'check'].includes(mode) || !GATES.includes(gate)) {
  console.error('Usage: gate-copy.mjs on|off|check [dir] [--gate V040|PROMONTH]')
  process.exit(2)
}
if (mode === 'on' && gate === 'PROMONTH') {
  for (const name of Object.values(PLACEHOLDERS)) {
    if (!/^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(process.env[name] || '')) {
      console.error(`Set ${name} to the live Payment Link URL before turning PROMONTH on.`)
      process.exit(1)
    }
  }
}
const BLOCK = new RegExp(`<!--${gate}:ON-->([\\s\\S]*?)(?:<!--${gate}:OFF-->([\\s\\S]*?))?<!--${gate}:END-->`, 'g')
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
        for (const g of GATES) if (text.includes(`${g}:`) && text.includes(`<!--${g}:`)) { console.error(`${g} marker left in ${file}`); left += 1 }
        for (const p of Object.keys(PLACEHOLDERS)) if (text.includes(p)) { console.error(`${p} left in ${file}`); left += 1 }
        continue
      }
      let out = text.replace(BLOCK, (_m, on, off) => (mode === 'on' ? on : off || ''))
      if (mode === 'on' && gate === 'PROMONTH') {
        for (const [p, name] of Object.entries(PLACEHOLDERS)) out = out.replaceAll(p, process.env[name])
      }
      if (out.includes(`<!--${gate}:`)) { console.error(`unbalanced marker in ${file}`); left += 1 }
      if (out !== text) { fs.writeFileSync(file, out); changed += 1 }
    }
  }
}
walk(dir)
if (mode !== 'check') console.log(`gate ${gate} ${mode}: rewrote ${changed} files`)
if (left) process.exit(1)
