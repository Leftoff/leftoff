// A local HTTP server around the real /api/team and /api/sync handlers with in-memory Blobs stores.
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import { handleSync } from '../netlify/functions/sync.js'
import { handleTeamHttp } from '../src/lib/team-http.js'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
export const CLI = path.join(root, 'bin/leftoff.js')

export function memoryStore() {
  const map = new Map()
  return {
    async setJSON(key, value, options = {}) {
      if (options.onlyIfNew && map.has(key)) return { modified: false }
      map.set(key, structuredClone(value))
      return { modified: true }
    },
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : null },
    async delete(key) { map.delete(key) },
    dump() { return map },
  }
}

export function listen({ syncStore, licenseStore, secret, env = {} }) {
  const teamEnv = { TEAM_ENABLED: '1', TEAM_LIVE: '0', STRIPE_SECRET_KEY: ['sk', 'test', 'unused'].join('_'), ...env }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = new Request(`http://127.0.0.1${url.pathname}${url.search}`, {
      method: req.method,
      headers: { authorization: req.headers.authorization || '', 'content-type': req.headers['content-type'] || 'application/json' },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
      duplex: 'half',
    })
    try {
      const response = url.pathname === '/api/team'
        ? await handleTeamHttp(request, { store: licenseStore, secret, env: teamEnv, rate: { limit: 1000 }, ip: '127.0.0.1' })
        : await handleSync(request, { store: syncStore, licenseStore, secret })
      res.writeHead(response.status, { 'content-type': 'application/json' })
      res.end(await response.text())
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error.message }))
    }
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server,
    url: `http://127.0.0.1:${server.address().port}/api/sync`,
    close: () => new Promise((done) => server.close(done)),
  })))
}

export function runCli(dir, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, ...env, NO_COLOR: '1' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.stderr.on('data', (c) => { stderr += c })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}
