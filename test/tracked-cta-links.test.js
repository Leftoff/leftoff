import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import test from 'node:test'
import { transformSync } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const github = 'https://github.com/Leftoff/leftoff'

const existing = {
  r: '/?utm_source=reddit&utm_medium=social&utm_campaign=post',
  hn: '/?utm_source=hackernews&utm_medium=social&utm_campaign=show_hn',
  x: '/?utm_source=x&utm_medium=social&utm_campaign=profile',
  x2: '/?utm_source=x&utm_medium=video&utm_campaign=clip2',
  x3: '/?utm_source=x&utm_medium=video&utm_campaign=clip3',
  tt: '/?utm_source=tiktok&utm_medium=video&utm_campaign=profile',
  tt2: '/?utm_source=tiktok&utm_medium=video&utm_campaign=clip2',
  tt3: '/?utm_source=tiktok&utm_medium=video&utm_campaign=clip3',
}
const added = { 'star-home': github, 'star-memory-guide': github }
const all = { ...existing, ...added }

function loadEdge({ fail = false } = {}) {
  const data = new Map()
  const logs = []
  const store = {
    async get(key) {
      if (fail) throw new Error('storage unavailable')
      return data.has(key) ? JSON.parse(data.get(key)) : null
    },
    async set(key, value) {
      if (fail) throw new Error('storage unavailable')
      data.set(key, value)
    },
    async setJSON(key, value) {
      await this.set(key, JSON.stringify(value))
    },
  }
  const source = read('netlify/edge-functions/shortlinks.ts')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, Response, Date, crypto,
    console: { log: (...args) => logs.push(args.join(' ')) },
    require(name) {
      assert.equal(name, '@netlify/blobs')
      return { getStore(options) {
        assert.equal(options.name, 'leftoff-shortlinks')
        return store
      } }
    },
  })
  async function visit(urlPath, { method = 'GET', ua = 'Mozilla/5.0' } = {}) {
    const pending = []
    let next = false
    const response = await module.exports.default(
      new Request('https://leftoffai.com' + urlPath, { method, headers: { 'user-agent': ua } }),
      { waitUntil: p => pending.push(p), next: () => { next = true; return new Response(null, { status: 404 }) } },
    )
    await Promise.all(pending)
    return { response, next }
  }
  return { data, logs, visit, edge: module.exports }
}

test('new and existing short links redirect and count clicks separately', async () => {
  const { data, visit, edge } = loadEdge()
  assert.deepEqual({ ...edge.TARGETS }, all)
  for (const [link, target] of Object.entries(all)) {
    for (const urlPath of ['/' + link, '/' + link + '/']) {
      assert.ok(edge.config.path.includes(urlPath), urlPath + ' is handled by the edge function')
      const { response, next } = await visit(urlPath)
      assert.equal(next, false)
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), target)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('x-leftoff-shortlink'), link)
    }
    assert.equal(JSON.parse(data.get('count/total/' + link)).count, 2)
  }
  await visit('/star-home?ref=test', { ua: 'Googlebot' })
  const home = JSON.parse(data.get('count/total/star-home'))
  assert.equal(home.count, 3)
  assert.equal(home.bots, 1)
  assert.equal(JSON.parse(data.get('count/total/star-memory-guide')).count, 2)
  const clicks = [...data.keys()].filter(k => k.startsWith('click/'))
  assert.equal(clicks.length, Object.keys(all).length * 2 + 1)
  assert.equal(clicks.filter(k => k.split('/')[2] === 'star-home').length, 3)
  assert.equal(clicks.filter(k => k.split('/')[2] === 'star-memory-guide').length, 2)
  const day = [...data.keys()].find(k => k.startsWith('count/day/') && k.endsWith('/star-home'))
  assert.equal(JSON.parse(data.get(day)).count, 3)
});

test('HEAD requests and unknown paths are not counted, and storage failure still redirects', async () => {
  const { data, visit } = loadEdge()
  for (const link of Object.keys(added)) {
    const { response } = await visit('/' + link, { method: 'HEAD' })
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), github)
  }
  assert.equal((await visit('/unknown')).next, true)
  assert.equal(data.size, 0)

  const broken = loadEdge({ fail: true })
  for (const [link, target] of Object.entries(all)) {
    const { response } = await broken.visit('/' + link)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), target)
  }
  assert.equal(broken.logs.length, Object.keys(all).length)
});

test('fallback redirects match the tracked short links', () => {
  const toml = read('netlify.toml')
  const rules = toml.split('[[redirects]]').slice(1).map(block => {
    const body = block.split(/\n\[\[/)[0]
    const field = name => body.match(new RegExp('^\\s*' + name + '\\s*=\\s*(.+)$', 'm'))?.[1].trim().replace(/^"|"$/g, '')
    return { from: field('from'), to: field('to'), status: field('status'), force: field('force') }
  })
  for (const [link, target] of Object.entries(all)) {
    const matches = rules.filter(r => r.from === '/' + link)
    assert.equal(matches.length, 1, link)
    assert.deepEqual(matches[0], { from: '/' + link, to: target, status: '302', force: 'true' })
  }
  const lines = read('site/public/_redirects').split('\n').map(l => l.trim().split(/\s+/))
  for (const [link, target] of Object.entries(added)) {
    assert.deepEqual(lines.filter(l => l[0] === '/' + link), [['/' + link, target, '302!']])
    assert.equal(fs.existsSync(path.join(root, 'site', link)), false)
    assert.equal(fs.existsSync(path.join(root, 'site', 'public', link)), false)
  }
});

const pages = [
  { file: 'site/index.html', link: '/star-home', copies: ['install-command', 'install-command-3'], stars: 2 },
  { file: 'site/guides/claude-code-memory-md-200-line-limit/index.html', link: '/star-memory-guide', copies: ['gs-memory-md-top-install', 'gs-memory-md-install'], stars: 3 },
]

test('homepage and memory guide show copyable install commands and tracked star links', () => {
  for (const page of pages) {
    const html = read(page.file)
    for (const id of page.copies) {
      const code = html.match(new RegExp('<code id="' + id + '">([\\s\\S]*?)</code>'))
      assert.ok(code, id)
      assert.equal(code[1].replace(/<[^>]+>/g, '').trim().replace(/^\$\s+/, ''), 'npm i -g leftoff-ai')
      assert.ok(html.includes('data-copy data-target="' + id + '"'), id + ' has a copy button')
    }
    const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
    const stars = anchors.filter(a => /Star (?:Leftoff )?on GitHub/.test(a[2]))
    assert.equal(stars.length, page.stars, page.file)
    for (const star of stars) assert.ok(star[1].includes('href="' + page.link + '"'), star[0])
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
    assert.equal(new Set(ids).size, ids.length, page.file + ' has unique ids')
  }
});

test('copy buttons copy the install command without network requests', async () => {
  for (const file of ['site/copy.js', 'site/main.js']) {
    const source = read(file)
    const start = source.indexOf('function copyText')
    const end = file === 'site/copy.js' ? source.length : source.indexOf('function showSuccess')
    assert.ok(start >= 0 && end > start)
    let click
    const copied = []
    const button = {
      textContent: 'Copy',
      dataset: { target: 'install-command' },
      addEventListener(name, fn) { if (name === 'click') click = fn },
      closest() { return null },
    }
    const context = {
      document: {
        querySelectorAll: () => [button],
        getElementById: () => ({ textContent: '$ npm i -g leftoff-ai' }),
      },
      navigator: { clipboard: { writeText: async text => { copied.push(text) } } },
      window: { setTimeout() {} },
      fetch() { throw new Error('copying must not need the network') },
    }
    vm.runInNewContext(source.slice(start, end) + (file === 'site/main.js' ? '\nsetupCopy()' : ''), context)
    await click()
    assert.deepEqual(copied, ['npm i -g leftoff-ai'])
    assert.equal(button.textContent, 'Copied')
  }
});

test('click report includes new and existing short links', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-shortlinks-'))
  try {
    const mock = path.join(dir, 'mock.mjs')
    fs.writeFileSync(mock, [
      "export function getStore() { return {",
      "  async list() { return { blobs: [",
      "    { key: 'click/' + new Date().toISOString().slice(0, 10) + '/star-home/h-1-a' },",
      "    { key: 'click/' + new Date().toISOString().slice(0, 10) + '/star-memory-guide/b-2-b' },",
      "    { key: 'click/' + new Date().toISOString().slice(0, 10) + '/x/h-3-c' },",
      "  ] } },",
      "  async get(key) { return key === 'count/total/star-home' ? { count: 1, bots: 0 } : null },",
      "} }",
    ].join('\n'))
    const script = path.join(dir, 'report.mjs')
    fs.writeFileSync(script, read('scripts/shortlink-counts.mjs').replace("'@netlify/blobs'", JSON.stringify(pathToFileURL(mock).href)))
    const env = { ...process.env, NETLIFY_AUTH_TOKEN: 'test-token' }
    const json = spawnSync(process.execPath, [script, '--json'], { encoding: 'utf8', env })
    assert.equal(json.status, 0, json.stderr)
    const report = JSON.parse(json.stdout)
    assert.deepEqual(Object.keys(report.running), Object.keys(all))
    assert.deepEqual(report.exact['star-home'], { clicks: 1, bots: 0 })
    assert.deepEqual(report.exact['star-memory-guide'], { clicks: 1, bots: 1 })
    assert.deepEqual(report.exact.x, { clicks: 1, bots: 0 })
    assert.equal(report.running['star-home'].count, 1)

    const text = spawnSync(process.execPath, [script], { encoding: 'utf8', env })
    assert.equal(text.status, 0, text.stderr)
    for (const link of Object.keys(all)) {
      assert.ok(text.stdout.split('\n').some(line => line.split(/\s+/)[0] === '/' + link), link)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
