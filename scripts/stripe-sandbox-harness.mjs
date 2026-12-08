// Local-only server for the Stripe TEST-MODE end-to-end run. Never deployed, never touches Netlify.
// It mounts the real webhook / pro-key / sync handlers on localhost with a file-backed store.
//
//   STRIPE_TEST_WEBHOOK_SECRET   whsec_ printed by `stripe listen --print-secret`
//   HARNESS_PORT, HARNESS_STORE  port (default 8899) and a directory for the local store
//   HARNESS_LINK_IDS             test-mode Payment Link ids that count as Pro monthly / yearly
//
// The test license secret and the "live" dummies below are random per run and never leave this process.
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { handleStripeWebhook, handleProKey } from '../src/lib/stripe-license.js'
import { handleSync } from '../netlify/functions/sync.js'

const port = Number(process.env.HARNESS_PORT || 8899)
const dir = process.env.HARNESS_STORE || '.harness-store'
await mkdir(dir, { recursive: true })

function fileStore(name) {
  const path = (key) => join(dir, name, Buffer.from(key).toString('base64url'))
  return {
    async setJSON(key, value) { await mkdir(join(dir, name), { recursive: true }); await writeFile(path(key), JSON.stringify(value)) },
    async get(key, opts) { try { const v = JSON.parse(await readFile(path(key), 'utf8')); return opts?.type === 'json' || !opts?.type ? v : JSON.stringify(v) } catch { return null } },
    async delete(key) { await rm(path(key), { force: true }) },
  }
}
const licenses = fileStore('licenses')
const syncStore = fileStore('sync')

// The license secret for test keys. The sync handler below is given the same secret, standing in for
// "a server whose license secret is the test one". Production never has STRIPE_TEST_WEBHOOK_SECRET set.
const testLicenseSecret = process.env.HARNESS_TEST_LICENSE_SECRET || randomBytes(24).toString('hex')
const webhookEnv = {
  ...process.env,
  LEFTOFF_PRO_SUB_LINK_IDS: process.env.HARNESS_LINK_IDS || '',
  LEFTOFF_TEST_LICENSE_SECRET: testLicenseSecret,
  LEFTOFF_LICENSE_SECRET: randomBytes(16).toString('hex'),
  STRIPE_WEBHOOK_SECRET: 'whsec_' + randomBytes(16).toString('hex'),
  TEAM_ENABLED: '1',
}
delete webhookEnv.CONTEXT

createServer(async (incoming, outgoing) => {
  const chunks = []
  for await (const chunk of incoming) chunks.push(chunk)
  const url = new URL(incoming.url, `http://localhost:${port}`)
  const init = { method: incoming.method, headers: incoming.headers }
  if (!['GET', 'HEAD'].includes(incoming.method)) init.body = Buffer.concat(chunks)
  const req = new Request(url, init)
  let res
  try {
    if (url.pathname === '/api/stripe/webhook') {
      res = await handleStripeWebhook(req, { store: licenses, webhookSecret: webhookEnv.STRIPE_WEBHOOK_SECRET, licenseSecret: webhookEnv.LEFTOFF_LICENSE_SECRET, env: webhookEnv })
    } else if (url.pathname === '/api/pro/key') {
      res = await handleProKey(req, { store: licenses, ip: incoming.socket.remoteAddress })
    } else if (url.pathname === '/api/sync') {
      res = await handleSync(req, { store: syncStore, licenseStore: licenses, secret: testLicenseSecret, ip: incoming.socket.remoteAddress })
    } else if (url.pathname === '/__test_license_secret' && process.env.HARNESS_EXPOSE_SECRET === '1') {
      res = new Response(testLicenseSecret)
    } else {
      res = new Response('not found', { status: 404 })
    }
  } catch (error) {
    console.error('harness error', error?.message)
    res = new Response(JSON.stringify({ error: 'harness' }), { status: 500 })
  }
  outgoing.writeHead(res.status, Object.fromEntries(res.headers))
  outgoing.end(Buffer.from(await res.arrayBuffer()))
}).listen(port, '127.0.0.1', () => console.log(`harness on 127.0.0.1:${port}`))
