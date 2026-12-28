#!/usr/bin/env node
// Prints short-link click counts from the Netlify Blobs store "leftoff-shortlinks".
// Needs NETLIFY_AUTH_TOKEN (read from the environment, never printed).
//   node scripts/shortlink-counts.mjs            totals and the last 14 days, humans vs bots
//   node scripts/shortlink-counts.mjs --days 30  a longer daily window
//   node scripts/shortlink-counts.mjs --json     machine-readable
import { getStore } from '@netlify/blobs'

const SITE_ID = process.env.NETLIFY_SITE_ID || '1e7419d8-ff20-4931-958f-556e8224f55f'
const token = process.env.NETLIFY_AUTH_TOKEN
if (!token) {
  console.error('Set NETLIFY_AUTH_TOKEN.')
  process.exit(1)
}
const args = process.argv.slice(2)
const json = args.includes('--json')
const daysArg = args.indexOf('--days')
const days = daysArg >= 0 ? Math.max(1, Number(args[daysArg + 1]) || 14) : 14
const LINKS = ['r', 'hn', 'x', 'x2', 'x3', 'tt', 'tt2', 'tt3', 'star-home', 'star-memory-guide']

const store = getStore({ name: 'leftoff-shortlinks', siteID: SITE_ID, token })

// Exact counts from the per-click blobs.
const exact = {}
const daily = {}
const { blobs } = await store.list({ prefix: 'click/' })
for (const blob of blobs) {
  const [, day, link] = blob.key.split('/')
  exact[link] ??= { clicks: 0, bots: 0 }
  daily[day] ??= {}
  daily[day][link] ??= { clicks: 0, bots: 0 }
  const bot = (blob.key.split('/')[3] || '').startsWith('b-')
  exact[link].clicks += 1
  daily[day][link].clicks += 1
  if (bot) { exact[link].bots += 1; daily[day][link].bots += 1 }
}
// Running counters, as a cross-check.
const running = {}
for (const link of LINKS) running[link] = await store.get(`count/total/${link}`, { type: 'json' })

const cutoff = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10)
const recent = Object.fromEntries(Object.entries(daily).filter(([d]) => d >= cutoff).sort())
if (json) {
  console.log(JSON.stringify({ exact, running, daily: recent }, null, 2))
} else {
  const width = Math.max(5, ...LINKS.map(link => link.length))
  console.log(`${'link'.padEnd(width + 1)} clicks  humans  bots  running-counter`)
  for (const link of LINKS) {
    const e = exact[link] || { clicks: 0, bots: 0 }
    const r = running[link]
    console.log(`/${link.padEnd(width)} ${String(e.clicks).padStart(6)}  ${String(e.clicks - e.bots).padStart(6)}  ${String(e.bots).padStart(4)}  ${r ? r.count : 0}`)
  }
  console.log(`\nBy UTC day (last ${days} days), humans/bots:`)
  for (const [day, links] of Object.entries(recent)) {
    console.log(day, Object.entries(links).map(([l, v]) => `/${l} ${v.clicks - v.bots}/${v.bots}`).join('  '))
  }
}
