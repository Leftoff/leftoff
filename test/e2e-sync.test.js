import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { handleSync } from '../netlify/functions/sync.js'
import { issueDevLicense } from '../src/lib/pro-core.js'
import { remove, tempDir } from '../test-support/helpers.js'

const SECRET = 'e2e-dev-secret'
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const cli = path.join(root, 'bin/leftoff.js')

function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value) { map.set(key, structuredClone(value)) },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async list({ prefix }) {
      return { blobs: [...map.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }
    },
  }
}

function listen(store) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = new Request(`http://127.0.0.1${url.pathname}${url.search}`, {
      method: req.method,
      headers: {
        authorization: req.headers.authorization || '',
        'content-type': req.headers['content-type'] || 'application/json',
      },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
      duplex: 'half',
    })
    try {
      const response = await handleSync(request, { store, secret: SECRET })
      const text = await response.text()
      res.writeHead(response.status, { 'content-type': 'application/json' })
      res.end(text)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error.message }))
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ server, url: `http://127.0.0.1:${port}/api/sync` })
    })
  })
}

function runCli(dir, args, env, script = cli) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: dir,
      env: { ...process.env, ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('init, login, push, and pull across two directories', async () => {
  const home = tempDir()
  const away = tempDir()
  const store = memoryStore()
  const { server, url } = await listen(store)
  const env = { LEFTOFF_SYNC_URL: url, LEFTOFF_LICENSE_SECRET: SECRET }
  try {
    const initHome = await runCli(home, ['init'], env)
    assert.equal(initHome.status, 0, initHome.stderr)
    const key = issueDevLicense(SECRET)
    const login = await runCli(home, ['login', key], env)
    assert.equal(login.status, 0, login.stderr)
    assert.match(login.stdout, /Logged in/)
    const recovery = /([A-Z2-7]{4}(?:-[A-Z2-7]{4}){13})/.exec(login.stdout)
    assert.ok(recovery)

    const next = path.join(home, '.handoff', 'NEXT.md')
    fs.writeFileSync(next, '# Next\n\n## Now\n\n- Carry the notes across machines\n')
    const pushed = await runCli(home, ['sync', 'push'], env)
    assert.equal(pushed.status, 0, pushed.stderr)
    assert.match(pushed.stdout, /pushed NEXT.md/)

    const initAway = await runCli(away, ['init'], env)
    assert.equal(initAway.status, 0, initAway.stderr)
    fs.copyFileSync(path.join(home, '.handoff', 'project.json'), path.join(away, '.handoff', 'project.json'))
    const loginAway = await runCli(away, ['login', key, '--recovery', recovery[1]], env)
    assert.equal(loginAway.status, 0, loginAway.stderr)
    const pulled = await runCli(away, ['sync', 'pull'], env)
    assert.equal(pulled.status, 0, pulled.stderr)
    assert.match(fs.readFileSync(path.join(away, '.handoff', 'NEXT.md'), 'utf8'), /Carry the notes across machines/)

    const local = await runCli(home, ['sync', 'pull'], env, path.join(home, '.handoff', 'leftoff.mjs'))
    assert.equal(local.status, 0, local.stderr)
    assert.match(local.stdout, /already up to date|pulled/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    remove(home)
    remove(away)
  }
})
