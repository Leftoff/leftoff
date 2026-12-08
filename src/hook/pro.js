// LEFTOFF_MANAGED — rewritten by `npx leftoff-ai init`. Network runs only after login.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isUntouched, memoryPaths, TEMPLATES } from './engine.js'
import {
  DEFAULT_SYNC_URL,
  MAX_CIPHERTEXT,
  SYNC_FILES,
  decryptText,
  deriveKey,
  encryptText,
  hashContent,
  parseClientKey,
  planSync,
} from '../lib/pro-core.js'
import {
  KEY_MISMATCH_MESSAGE,
  formatRecoveryCode,
  generateSyncSecret,
  keyFingerprint,
  keyMismatch,
  loadSyncKey,
  parseRecoveryCode,
  saveSyncKey,
} from '../lib/sync-key.js'
import { loadMemberKeyPair, unwrapForMember } from '../lib/team-keys.js'

const TEMPLATE_BY_NAME = {
  'BRIEF.md': TEMPLATES.brief,
  'DECISIONS.md': TEMPLATES.decisions,
  'SESSIONS.md': TEMPLATES.sessions,
  'NEXT.md': TEMPLATES.next,
}

function licensePath(root) {
  return path.join(root, '.handoff', 'state', 'license.json')
}

function syncStatePath(root) {
  return path.join(root, '.handoff', 'state', 'sync.json')
}

function projectPath(root) {
  return path.join(root, '.handoff', 'project.json')
}

export function loadLicense(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(licensePath(root), 'utf8'))
    if (!parsed?.key) return null
    return parseClientKey(parsed.key)
  } catch (error) {
    if (error.code === 'LICENSE') throw error
    return null
  }
}

export function saveLicense(root, key) {
  const parsed = parseClientKey(key)
  fs.mkdirSync(path.dirname(licensePath(root)), { recursive: true })
  fs.writeFileSync(licensePath(root), `${JSON.stringify({ key: key.trim() }, null, 2)}\n`)
  return parsed
}

export function clearLicense(root) {
  fs.rmSync(licensePath(root), { force: true })
}

function readSyncState(root) {
  try {
    return JSON.parse(fs.readFileSync(syncStatePath(root), 'utf8'))
  } catch {
    return { files: {} }
  }
}

function writeSyncState(root, state) {
  fs.mkdirSync(path.dirname(syncStatePath(root)), { recursive: true })
  fs.writeFileSync(syncStatePath(root), `${JSON.stringify(state, null, 2)}\n`)
}

export function ensureProjectId(root) {
  const file = projectPath(root)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof parsed.id === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.id)) {
      return { id: parsed.id, created: false }
    }
  } catch {
    // Create one below.
  }
  const id = cryptoRandom()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ id }, null, 2)}\n`)
  return { id, created: true }
}

function cryptoRandom() {
  return randomUUID()
}

function readLocalFiles(root) {
  const paths = memoryPaths(root)
  return SYNC_FILES.map((name) => {
    const key = name.replace(/\.md$/, '').toLowerCase()
    const file = paths[key]
    const exists = fs.existsSync(file)
    const content = exists ? fs.readFileSync(file, 'utf8') : ''
    const updatedAt = exists ? fs.statSync(file).mtime.toISOString() : new Date(0).toISOString()
    const template = TEMPLATE_BY_NAME[name]
    return {
      name,
      content,
      updatedAt,
      untouched: !exists || content.trim() === '' || (Boolean(template) && isUntouched(content, template)),
    }
  })
}

function endpointFor(root, override) {
  if (override) return String(override).replace(/\/$/, '')
  if (process.env.LEFTOFF_SYNC_URL) return process.env.LEFTOFF_SYNC_URL.replace(/\/$/, '')
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.handoff', 'config.json'), 'utf8'))
    if (typeof parsed.syncUrl === 'string' && /^https:\/\//.test(parsed.syncUrl)) {
      return parsed.syncUrl.replace(/\/$/, '')
    }
  } catch {
    // Use the hosted default.
  }
  return DEFAULT_SYNC_URL
}

function configPath(root) {
  return path.join(root, '.handoff', 'config.json')
}

export function autoSyncEnabled(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(root), 'utf8'))
    return parsed.autoSyncOff !== true
  } catch {
    return true
  }
}

export function setAutoSync(root, enabled) {
  let parsed = {}
  try {
    const current = JSON.parse(fs.readFileSync(configPath(root), 'utf8'))
    if (current && typeof current === 'object') parsed = current
  } catch {
    parsed = {}
  }
  parsed.autoSync = Boolean(enabled)
  parsed.autoSyncOff = !enabled
  fs.mkdirSync(path.dirname(configPath(root)), { recursive: true })
  fs.writeFileSync(configPath(root), `${JSON.stringify(parsed, null, 2)}\n`)
}

// The sync server answers 429 when a license or network sends too many requests.
// Leftoff then waits as long as the server asks (Retry-After) before it sends
// another sync request from this project, so a busy hook or MCP loop cannot keep
// hammering the server. Notes on disk are never touched by a 429.
const MAX_BACKOFF_SECONDS = 24 * 60 * 60

function backoffPath(root) {
  return path.join(root, '.handoff', 'state', 'sync-backoff.json')
}

export function describeWait(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 1))
  if (s < 90) return `${s} second${s === 1 ? '' : 's'}`
  const minutes = Math.ceil(s / 60)
  if (minutes < 90) return `${minutes} minutes`
  const hours = Math.ceil(minutes / 60)
  return `about ${hours} hour${hours === 1 ? '' : 's'}`
}

function retryAfterFrom(response, payload) {
  const header = response.headers?.get?.('retry-after')
  const fromHeader = Number(header)
  if (Number.isFinite(fromHeader) && fromHeader > 0) return Math.ceil(fromHeader)
  if (header) {
    const at = Date.parse(header)
    if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - Date.now()) / 1000))
  }
  const fromBody = Number(payload?.retryAfter)
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.ceil(fromBody)
  return 0
}

function rateLimitError(seconds, message) {
  const wait = describeWait(seconds)
  const error = new Error(message || `Leftoff sync is busy right now. Your notes are safe on this machine. Sync will try again in ${wait}.`)
  error.code = 'SYNC'
  error.rateLimited = true
  error.retryAfter = seconds
  return error
}

function rateLimited(response, payload) {
  const seconds = retryAfterFrom(response, payload)
  const error = rateLimitError(seconds || 0, typeof payload?.message === 'string' && payload.message.length < 300 ? payload.message : '')
  error.serverRetryAfter = seconds
  return error
}

export function readSyncBackoff(root, now = Date.now()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(backoffPath(root), 'utf8'))
    const until = Number(parsed?.until)
    if (!Number.isFinite(until) || until <= now) return null
    return { until, strikes: Number(parsed.strikes) || 1, remaining: Math.ceil((until - now) / 1000) }
  } catch {
    return null
  }
}

function previousStrikes(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(backoffPath(root), 'utf8'))
    // Strikes reset when the last backoff ended more than an hour ago.
    if (Number(parsed?.until) < Date.now() - 3_600_000) return 0
    return Number(parsed?.strikes) || 0
  } catch {
    return 0
  }
}

function recordSyncBackoff(root, serverSeconds, now = Date.now()) {
  const strikes = previousStrikes(root) + 1
  // Use the server's Retry-After when it sends one. Otherwise back off 60s, 120s, 240s ... up to 15 minutes.
  const fallback = Math.min(900, 60 * 2 ** (strikes - 1))
  const seconds = Math.min(MAX_BACKOFF_SECONDS, serverSeconds > 0 ? serverSeconds : fallback)
  try {
    fs.mkdirSync(path.dirname(backoffPath(root)), { recursive: true })
    fs.writeFileSync(backoffPath(root), `${JSON.stringify({ until: now + seconds * 1000, strikes })}\n`)
  } catch {
    // A read-only checkout still gets the friendly message, just no saved backoff.
  }
  return seconds
}

function clearSyncBackoff(root) {
  try {
    fs.rmSync(backoffPath(root), { force: true })
  } catch {
    // Nothing to clear.
  }
}

// Manual commands wait out a 429 quietly and retry. Hooks and the MCP server pass no budget:
// they skip this sync silently and the next session or save picks it up once the backoff ends.
const MAX_QUIET_RETRIES = 3

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function syncRequest(root, url, options) {
  const budget = Math.max(0, Number(options.retryBudgetMs) || 0)
  const sleep = options.sleep || defaultSleep
  let spent = 0
  let waited = false
  for (let attempt = 0; ; attempt += 1) {
    if (!waited) {
      const active = root ? readSyncBackoff(root) : null
      if (active) {
        const waitMs = active.remaining * 1000
        if (attempt < MAX_QUIET_RETRIES && spent + waitMs <= budget) {
          await sleep(waitMs)
          spent += waitMs
        } else {
          throw rateLimitError(active.remaining, `Sync is paused for ${describeWait(active.remaining)} because the Leftoff server asked this machine to slow down. Your notes are safe on this machine, and sync picks up again by itself.`)
        }
      }
    }
    waited = false
    try {
      const payload = await request(url, options)
      if (root && fs.existsSync(backoffPath(root))) clearSyncBackoff(root)
      return payload
    } catch (error) {
      if (!error?.rateLimited || !root) throw error
      const seconds = recordSyncBackoff(root, error.serverRetryAfter || 0)
      const waitMs = seconds * 1000 + Math.floor(Math.random() * 1000)
      if (attempt < MAX_QUIET_RETRIES && spent + waitMs <= budget) {
        await sleep(waitMs)
        spent += waitMs
        waited = true
        continue
      }
      if (!error.serverRetryAfter) throw rateLimitError(seconds)
      error.retryAfter = seconds
      throw error
    }
  }
}

const TEAM_SYNC_ERRORS = {
  member_removed: 'You were removed from this team, so this machine can no longer sync with it. Notes already on this machine stay here. Ask the team admin for a new invite if this was a mistake.',
  not_a_member: 'This key is not a member of the team any more. Ask your team admin for a new invite (npx leftoff-ai team invite), then run npx leftoff-ai team join <code> here.',
  team_inactive: 'The team subscription is not active, so team sync is paused. The team admin can fix billing with npx leftoff-ai team portal.',
  seat_cap: 'The team has more members than paid seats, so sync is paused. The team admin can add seats with npx leftoff-ai team portal or remove someone with npx leftoff-ai team remove <member>.',
  team_not_found: 'The server has no record of this team. Check you are logged in with the right team key, or contact support@leftoffai.com.',
  rate_limit: 'Too many sync requests from this network. Wait a minute and try again.',
}

async function request(url, { method, credential, body, timeout, fetchImpl }) {
  const fetcher = fetchImpl || globalThis.fetch
  if (typeof fetcher !== 'function') {
    const error = new Error('This Node runtime has no fetch.')
    error.code = 'SYNC'
    throw error
  }
  const response = await fetcher(url, {
    method,
    headers: {
      authorization: `Bearer ${credential}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout || 8000),
  })
  const text = await response.text()
  let payload = {}
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = {}
    }
  }
  if (response.status === 429) throw rateLimited(response, payload)
  if (response.status === 401) {
    const error = new Error('The license key was rejected. Log in with a current Pro key.')
    error.code = 'LICENSE'
    throw error
  }
  if (response.status === 409 && payload.error === 'key_mismatch') throw keyMismatch()
  if (!response.ok && TEAM_SYNC_ERRORS[payload.error]) {
    const error = new Error(TEAM_SYNC_ERRORS[payload.error])
    error.code = 'SYNC'
    error.teamCode = payload.error
    throw error
  }
  if (!response.ok) {
    const error = new Error(payload.error ? `Sync failed (${payload.error}).` : `Sync failed (${response.status}).`)
    error.code = 'SYNC'
    throw error
  }
  return payload
}

function decryptRemote(files, key) {
  return (files || []).map((file) => {
    let content
    try {
      content = decryptText(file, key)
    } catch (error) {
      if (error.code === 'KEY_MISMATCH') throw error
      throw keyMismatch()
    }
    return { name: file.name, content, updatedAt: file.updatedAt }
  })
}

function remember(state, name, content, updatedAt) {
  state.files[name] = { hash: hashContent(content), updatedAt }
}

function writeConflict(root, name, content) {
  const dir = path.join(root, '.handoff', 'conflicts')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const base = name.replace(/\.md$/, '')
  const dest = path.join(dir, `${base}-${stamp}.md`)
  fs.writeFileSync(dest, content.endsWith('\n') ? content : `${content}\n`)
  return path.relative(root, dest).split(path.sep).join('/')
}

// ---- Sync protection -------------------------------------------------------------------------
// Sync never blanks or shrinks notes behind your back. Before it replaces a note, on this machine
// or on the server, it checks the swap and refuses a risky one unless you pass --force. Whatever it
// replaces is saved first under .handoff/state/backups/ (not committed, git-ignored).
const SHRINK_RATIO = 0.3
const SHRINK_MIN_LOSS = 400
const BACKUP_KEEP = 20

function hasRealContent(name, content) {
  const text = String(content ?? '')
  if (!text.trim()) return false
  const template = TEMPLATE_BY_NAME[name]
  return !(template && isUntouched(text, template))
}

// Why replacing `before` with `after` could lose notes, or null when it is a normal edit.
function lossReason(name, before, after) {
  if (!hasRealContent(name, before)) return null
  if (!hasRealContent(name, after)) return 'empty'
  const was = String(before).trim().length
  const now = String(after).trim().length
  if (was - now >= SHRINK_MIN_LOSS && now < was * SHRINK_RATIO) return 'smaller'
  return null
}

function chars(count) {
  return `${count.toLocaleString('en-US')} character${count === 1 ? '' : 's'}`
}

function backupDir(root) {
  return path.join(root, '.handoff', 'state', 'backups')
}

function pruneBackups(root, base) {
  try {
    const dir = backupDir(root)
    const mine = fs.readdirSync(dir).filter((file) => file.startsWith(`${base}-`)).sort()
    for (const file of mine.slice(0, Math.max(0, mine.length - BACKUP_KEEP))) fs.rmSync(path.join(dir, file), { force: true })
  } catch {
    // Pruning is housekeeping. A backup that stays is harmless.
  }
}

// Saves `content` as .handoff/state/backups/<NAME>-<timestamp>[-server].md. Returns the relative
// path, or null when there was nothing worth saving. Throws if the backup cannot be written, so
// the caller stops before it replaces the only copy.
function saveBackup(root, name, content, from = 'local') {
  if (!hasRealContent(name, content)) return null
  const dir = backupDir(root)
  fs.mkdirSync(dir, { recursive: true })
  const base = name.replace(/\.md$/, '')
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('.', '')
  let dest = path.join(dir, `${base}-${stamp}${from === 'server' ? '-server' : ''}.md`)
  for (let n = 2; fs.existsSync(dest); n += 1) dest = path.join(dir, `${base}-${stamp}-${n}${from === 'server' ? '-server' : ''}.md`)
  fs.writeFileSync(dest, String(content).endsWith('\n') ? String(content) : `${content}\n`)
  pruneBackups(root, base)
  return path.relative(root, dest).split(path.sep).join('/')
}

function guardError(message) {
  const error = new Error(message)
  error.code = 'SYNC'
  error.guard = true
  return error
}

function guardLine(name, reason, before, after, side) {
  if (reason === 'empty') return `${name}: ${side.from} has ${chars(String(before).trim().length)} of notes, ${side.to} would be left empty`
  return `${name}: ${side.from} has ${chars(String(before).trim().length)}, ${side.to} would shrink to ${chars(String(after).trim().length)}`
}

// pull: the server copy replaces this machine's file
function guardPull(plan, localFiles) {
  const localByName = new Map(localFiles.map((file) => [file.name, file]))
  const lines = []
  for (const file of plan.pull) {
    const local = localByName.get(file.name)
    const reason = lossReason(file.name, local?.content, file.content)
    if (reason) lines.push(guardLine(file.name, reason, local.content, file.content, { from: 'this machine', to: 'the server copy' }))
  }
  if (!lines.length) return
  throw guardError([
    'Sync pull stopped to protect your notes. Nothing on this machine was changed.',
    ...lines.map((line) => `  ${line}.`),
    'If the server copy is the right one, run `npx leftoff-ai sync pull --force`. This machine\'s files are saved to .handoff/state/backups/ first.',
    'If this machine\'s notes are the right ones, run `npx leftoff-ai sync push`.',
  ].join('\n'))
}

// push: this machine's file replaces the server copy
function guardPush(plan, remoteFiles) {
  const remoteByName = new Map(remoteFiles.map((file) => [file.name, file]))
  const lines = []
  for (const file of plan.push) {
    const remote = remoteByName.get(file.name)
    const reason = lossReason(file.name, remote?.content, file.content)
    if (reason) lines.push(guardLine(file.name, reason, remote.content, file.content, { from: 'the server', to: 'its copy' }))
  }
  if (!lines.length) return
  throw guardError([
    'Sync push stopped to protect your notes. Nothing was sent.',
    ...lines.map((line) => `  ${line}.`),
    'If you meant to replace the server copy, run `npx leftoff-ai sync push --force`. The server copy is saved to .handoff/state/backups/ first, and the server also keeps recent snapshots.',
    'To bring the server notes onto this machine instead, run `npx leftoff-ai sync pull --force`.',
  ].join('\n'))
}

// --force makes one side win outright. pull --force: the server's files replace this machine's.
// push --force: this machine's files replace the server's. Either way the replaced copy is saved first.
function forcePullPlan(localFiles, remote) {
  const localByName = new Map(localFiles.map((file) => [file.name, file]))
  const plan = { pull: [], push: [], conflicts: [], merges: [], skip: [] }
  for (const file of remote) {
    if (!SYNC_FILES.includes(file.name)) continue
    const local = localByName.get(file.name)
    if (local && hashContent(local.content) === hashContent(file.content)) plan.skip.push({ name: file.name, reason: 'in-sync' })
    else plan.pull.push({ name: file.name, content: file.content, updatedAt: file.updatedAt })
  }
  return plan
}

function forcePushPlan(root, localFiles, remote) {
  const remoteByName = new Map(remote.map((file) => [file.name, file]))
  const plan = { pull: [], push: [], conflicts: [], merges: [], skip: [] }
  const now = new Date().toISOString()
  for (const file of localFiles) {
    if (!fs.existsSync(memoryPaths(root)[file.name.replace(/\.md$/, '').toLowerCase()])) continue
    const other = remoteByName.get(file.name)
    if (other && hashContent(other.content) === hashContent(file.content)) plan.skip.push({ name: file.name, reason: 'in-sync' })
    else plan.push.push({ name: file.name, content: file.content, updatedAt: now })
  }
  return plan
}

function backupRemoteCopies(root, files, remoteFiles, notes) {
  const remoteByName = new Map(remoteFiles.map((file) => [file.name, file]))
  for (const file of files) {
    const remote = remoteByName.get(file.name)
    if (!remote || remote.content === file.content) continue
    const saved = saveBackup(root, file.name, remote.content, 'server')
    if (saved) notes.push(`saved the server copy of ${file.name} at ${saved}`)
  }
}

// Replaces a local note. If a different, non-empty note is there, it is saved to
// .handoff/state/backups/ first. Returns the backup path (or null).
function writeMemoryFile(root, name, content, updatedAt) {
  const key = name.replace(/\.md$/, '').toLowerCase()
  const dest = memoryPaths(root)[key]
  const next = content.endsWith('\n') ? content : `${content}\n`
  let backup = null
  if (fs.existsSync(dest)) {
    const current = fs.readFileSync(dest, 'utf8')
    if (current !== next) backup = saveBackup(root, name, current, 'local')
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, next)
  const when = new Date(updatedAt)
  if (!Number.isNaN(when.getTime())) fs.utimesSync(dest, when, when)
  return backup
}

function applyPull(root, plan) {
  const notes = []
  for (const conflict of plan.conflicts) {
    const saved = writeConflict(root, conflict.name, conflict.content)
    notes.push(`kept the other copy at ${saved}`)
  }
  for (const file of plan.pull) {
    const backup = writeMemoryFile(root, file.name, file.content, file.updatedAt)
    notes.push(`pulled ${file.name}`)
    if (backup) notes.push(`saved your previous ${file.name} at ${backup}`)
  }
  for (const file of plan.merges || []) {
    const backup = writeMemoryFile(root, file.name, file.content, file.updatedAt)
    notes.push(`merged ${file.name}`)
    if (backup) notes.push(`saved your previous ${file.name} at ${backup}`)
  }
  return notes
}

function syncMaterial(root) {
  const stored = loadSyncKey(root)
  if (!stored) return null
  return { stored, key: deriveKey(stored.secret), fingerprint: keyFingerprint(stored.bytes) }
}

function remoteHasNotes(payload) {
  return Boolean((payload?.files || []).length || payload?.keyFingerprint)
}

function openRemote(payload, material) {
  if (payload?.keyFingerprint && payload.keyFingerprint !== material.fingerprint) throw keyMismatch()
  return decryptRemote(payload.files, material.key)
}

async function uploadFiles(root, license, project, files, options) {
  if (!files.length) return { kept: [] }
  const material = syncMaterial(root)
  if (!material) throw keyMismatch()
  const body = files.map((file) => {
    const sealed = encryptText(file.content, material.key)
    if (sealed.ciphertext.length > MAX_CIPHERTEXT) {
      const error = new Error(`${file.name} is too large to sync. Shorten it and try again.`)
      error.code = 'SYNC'
      throw error
    }
    return { name: file.name, updatedAt: file.updatedAt, ...sealed }
  })
  return syncRequest(root, `${endpointFor(root, options.endpoint)}?project=${encodeURIComponent(project.id)}`, {
    method: 'PUT',
    credential: license.credential,
    body: { files: body, keyFingerprint: material.fingerprint },
    timeout: options.timeout,
    fetchImpl: options.fetchImpl,
    retryBudgetMs: options.retryBudgetMs,
    sleep: options.sleep,
  })
}

async function pullSyncOnce(root, options = {}) {
  const license = options.license || loadLicense(root)
  if (!license) {
    const error = new Error('Not logged in. Run `npx leftoff-ai login <license-key>`. No request was sent.')
    error.code = 'LICENSE'
    throw error
  }
  const project = ensureProjectId(root)
  const endpoint = endpointFor(root, options.endpoint)
  const payload = await syncRequest(root, `${endpoint}?project=${encodeURIComponent(project.id)}`, {
    method: 'GET',
    credential: license.credential,
    timeout: options.timeout,
    fetchImpl: options.fetchImpl,
    retryBudgetMs: options.retryBudgetMs,
    sleep: options.sleep,
  })
  const material = syncMaterial(root)
  if (!material) {
    if (remoteHasNotes(payload)) throw keyMismatch()
    return { notes: ['already up to date'], project }
  }
  const remote = openRemote(payload, material)
  const localFiles = readLocalFiles(root)
  let plan
  if (options.force) plan = forcePullPlan(localFiles, remote)
  else {
    plan = planSync({ localFiles, remoteFiles: remote, synced: readSyncState(root) })
    guardPull(plan, localFiles)
  }
  const notes = applyPull(root, plan)
  const state = readSyncState(root)
  const remoteByName = new Map(remote.map((file) => [file.name, file]))
  for (const file of plan.pull) remember(state, file.name, file.content, file.updatedAt)
  for (const file of plan.merges || []) remember(state, file.name, file.remoteContent, file.remoteUpdatedAt)
  for (const file of plan.skip) {
    const remoteFile = remoteByName.get(file.name)
    if (remoteFile) remember(state, file.name, remoteFile.content, remoteFile.updatedAt)
  }
  writeSyncState(root, state)
  if (options.pushMerges && plan.merges?.length) {
    const result = await uploadFiles(root, license, project, plan.merges, options)
    for (const file of plan.merges) {
      if (!(result.kept || []).includes(file.name)) remember(state, file.name, file.content, file.updatedAt)
    }
    writeSyncState(root, state)
  }
  if (project.created) notes.unshift('created .handoff/project.json. Commit it so other machines sync this repo.')
  if (!notes.length) notes.push('already up to date')
  if (plan.push.length) notes.push(`${plan.push.length} local file${plan.push.length === 1 ? '' : 's'} still need sync push`)
  return { notes, project }
}

async function pushSyncOnce(root, options = {}) {
  const license = options.license || loadLicense(root)
  if (!license) {
    const error = new Error('Not logged in. Run `npx leftoff-ai login <license-key>`. No request was sent.')
    error.code = 'LICENSE'
    throw error
  }
  const project = ensureProjectId(root)
  const endpoint = endpointFor(root, options.endpoint)
  const payload = await syncRequest(root, `${endpoint}?project=${encodeURIComponent(project.id)}`, {
    method: 'GET',
    credential: license.credential,
    timeout: options.timeout,
    fetchImpl: options.fetchImpl,
    retryBudgetMs: options.retryBudgetMs,
    sleep: options.sleep,
  })
  const material = syncMaterial(root)
  if (!material) {
    if (remoteHasNotes(payload)) throw keyMismatch()
    return { notes: ['No sync key on this machine. Run login to create one.'], project }
  }
  const remote = openRemote(payload, material)
  const localFiles = readLocalFiles(root)
  let plan
  if (options.force) plan = forcePushPlan(root, localFiles, remote)
  else {
    plan = planSync({ localFiles, remoteFiles: remote, synced: readSyncState(root) })
    guardPush(plan, remote)
  }
  const notes = []
  for (const conflict of plan.conflicts) {
    if (!plan.push.some((file) => file.name === conflict.name)) continue
    const saved = writeConflict(root, conflict.name, conflict.content)
    notes.push(`kept the other copy at ${saved}`)
  }
  for (const file of plan.merges || []) {
    const backup = writeMemoryFile(root, file.name, file.content, file.updatedAt)
    notes.push(`merged ${file.name}`)
    if (backup) notes.push(`saved your previous ${file.name} at ${backup}`)
  }
  const upload = [...plan.push, ...(plan.merges || [])]
  backupRemoteCopies(root, upload, remote, notes)
  if (upload.length) {
    const result = await uploadFiles(root, license, project, upload, options)
    const state = readSyncState(root)
    for (const file of upload) {
      if ((result.kept || []).includes(file.name)) {
        notes.push(`left ${file.name} on the server (it is newer); run sync pull`)
      } else {
        remember(state, file.name, file.content, file.updatedAt)
        notes.push(`pushed ${file.name}`)
      }
    }
    writeSyncState(root, state)
  }
  for (const file of plan.pull) notes.push(`${file.name} is newer on the other machine; run sync pull`)
  if (project.created) notes.unshift('created .handoff/project.json. Commit it so other machines sync this repo.')
  if (!notes.length) notes.push('nothing to push')
  return { notes, project }
}

// A team admin who rotates the key leaves a copy sealed to each member's public key. When this
// machine's key no longer opens the team notes, fetch that copy, open it locally, and retry once.
async function adoptRotatedTeamKey(root, options) {
  const license = options.license || loadLicense(root)
  if (license?.payload?.plan !== 'team') return false
  const pair = loadMemberKeyPair(root)
  if (!pair) return false
  const project = ensureProjectId(root)
  const base = endpointFor(root, options.endpoint).replace(/\/api\/sync$/, '')
  let payload
  try {
    payload = await request(`${base}/api/team?op=envelope&project=${encodeURIComponent(project.id)}`, {
      method: 'GET',
      credential: license.credential,
      timeout: options.timeout,
      fetchImpl: options.fetchImpl,
    })
  } catch {
    return false
  }
  const opened = unwrapForMember(pair, {
    teamId: license.payload.teamId,
    memberId: license.payload.id,
    projectId: project.id,
    envelope: payload?.envelope,
  })
  if (!opened || keyFingerprint(opened.syncKey) !== payload.fingerprint) return false
  const current = loadSyncKey(root)
  if (current && keyFingerprint(current.bytes) === payload.fingerprint) return false
  saveSyncKey(root, opened.syncKey, 'team-rotation')
  return true
}

async function withTeamKeyRefresh(root, options, run) {
  try {
    return await run(root, options)
  } catch (error) {
    if (error?.code !== 'KEY_MISMATCH') throw error
    if (!(await adoptRotatedTeamKey(root, options))) throw error
    const result = await run(root, options)
    result.notes.unshift('got the rotated team key')
    return result
  }
}

export function pullSync(root, options = {}) {
  return withTeamKeyRefresh(root, options, pullSyncOnce)
}

export function pushSync(root, options = {}) {
  return withTeamKeyRefresh(root, options, pushSyncOnce)
}

async function adoptSyncKey(root, license, options, log) {
  const recovery = options.recovery
  if (recovery) {
    const bytes = parseRecoveryCode(recovery)
    if (!bytes) {
      const error = new Error('That recovery code is not valid. Check it and try again.')
      error.code = 'RECOVERY'
      throw error
    }
    saveSyncKey(root, bytes, 'recovery')
    log('Saved the recovery code as this machine\'s sync key.')
    return
  }
  if (loadSyncKey(root)) return
  if (license.enc) {
    const bytes = Buffer.from(license.enc, 'base64url')
    if (bytes.length === 32) {
      saveSyncKey(root, bytes, 'legacy')
      log('This license still carries an old encryption secret. Sync keeps using it until you run `leftoff sync key reset`. After reset, Leftoff cannot decrypt your notes.')
      return
    }
  }
  const project = ensureProjectId(root)
  let payload
  try {
    payload = await syncRequest(root, `${endpointFor(root, options.endpoint)}?project=${encodeURIComponent(project.id)}`, {
      method: 'GET',
      credential: license.credential,
      timeout: options.timeout,
      fetchImpl: options.fetchImpl,
      retryBudgetMs: options.retryBudgetMs,
      sleep: options.sleep,
    })
  } catch (error) {
    if (error.code === 'LICENSE' || error.rateLimited) throw error
    const offline = new Error('Could not check for synced notes. Try login again when you are online, or pass --recovery.')
    offline.code = 'SYNC'
    throw offline
  }
  if (remoteHasNotes(payload)) {
    if (options.isTTY && typeof options.prompt === 'function') {
      log('This project already has synced notes. Paste the recovery code from the other machine.')
      const typed = await options.prompt('Recovery code:')
      const bytes = parseRecoveryCode(typed)
      if (!bytes) throw keyMismatch()
      saveSyncKey(root, bytes, 'recovery')
      log('Saved the recovery code as this machine\'s sync key.')
      return
    }
    throw keyMismatch()
  }
  const bytes = generateSyncSecret()
  saveSyncKey(root, bytes, 'generated')
  log('Save this recovery code in a password manager. You need it to add another machine. Leftoff never sees it.')
  log(formatRecoveryCode(bytes))
  log('On the next machine: leftoff login <license> --recovery <code>')
}

export async function resetSyncKey(root, options = {}) {
  const license = options.license || loadLicense(root)
  if (!license) {
    const error = new Error('Not logged in. Run `npx leftoff-ai login <license-key>`. No request was sent.')
    error.code = 'LICENSE'
    throw error
  }
  const project = ensureProjectId(root)
  await syncRequest(root, `${endpointFor(root, options.endpoint)}?project=${encodeURIComponent(project.id)}`, {
    method: 'DELETE',
    credential: license.credential,
    timeout: options.timeout,
    fetchImpl: options.fetchImpl,
    retryBudgetMs: options.retryBudgetMs,
    sleep: options.sleep,
  })
  const bytes = options.bytes || generateSyncSecret()
  saveSyncKey(root, bytes, options.bytes ? 'team-rotation' : 'generated')
  const result = await pushSync(root, options)
  return { code: formatRecoveryCode(bytes), notes: result.notes }
}

function warnKeyOnce(root, sessionId, warn, message = KEY_MISMATCH_MESSAGE, prefix = 'keywarn') {
  const clean = String(sessionId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'unknown'
  const file = path.join(root, '.handoff', 'state', `${prefix}-${clean}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, '1', { flag: 'wx' })
  } catch {
    return
  }
  const write = warn || ((message) => process.stderr.write(`${message}\n`))
  write(message)
}

export async function runProCommand(root, command, flags = {}, io = {}) {
  const log = io.log || ((message) => process.stdout.write(`${message}\n`))
  const warn = io.warn || ((message) => process.stderr.write(`${message}\n`))
  // Commands typed by a person wait out a busy server quietly, up to 75 seconds, before saying anything.
  const options = {
    fetchImpl: io.fetchImpl,
    endpoint: io.endpoint,
    timeout: io.timeout,
    retryBudgetMs: io.retryBudgetMs ?? 75_000,
    sleep: io.sleep,
  }
  try {
    if (command === 'login') {
      const key = flags._?.[1]
      if (!key) {
        warn('Usage: login <license-key> [--recovery <code>]')
        return 1
      }
      const license = saveLicense(root, key)
      const project = ensureProjectId(root)
      await adoptSyncKey(root, license, { ...options, recovery: flags.recovery, prompt: io.prompt, isTTY: io.isTTY }, log)
      log('Logged in on this machine.')
      if (project.created) log('Created .handoff/project.json. Commit it so other machines sync this repo.')
      try {
        const result = await pullSync(root, { ...options, pushMerges: true, timeout: options.timeout || 8000 })
        const useful = result.notes.filter((note) => /^(pulled|merged|kept) /.test(note))
        if (useful.length) for (const note of useful) log(note)
        else log('No saved notes for this project yet.')
      } catch (error) {
        if (error.code !== 'LICENSE' && error.code !== 'SYNC' && error.name !== 'TimeoutError' && error.name !== 'AbortError' && error.name !== 'TypeError') throw error
        if (error.guard) log(`Logged in. ${error.message}`)
        else log(error.rateLimited ? `Logged in. ${error.message}` : 'Logged in. Saved notes will download when the network is available.')
      }
      log(autoSyncEnabled(root)
        ? 'Auto-sync is on. Turn it off with `sync auto off`.'
        : 'Auto-sync is off. Turn it on with `sync auto on`.')
      return 0
    }
    if (command === 'logout') {
      clearLicense(root)
      log('Removed the license from this machine. Notes already here stay here.')
      return 0
    }
    if (command === 'sync') {
      const action = flags._?.[1] || 'both'
      if (action === 'auto') {
        const choice = flags._?.[2]
        if (choice !== 'on' && choice !== 'off') {
          warn('Usage: sync auto on|off')
          return 1
        }
        setAutoSync(root, choice === 'on')
        log(choice === 'on'
          ? 'Auto-sync is on. A logged-in session pulls at the start and pushes after .handoff changes.'
          : 'Auto-sync is off. sync push and sync pull still work.')
        return 0
      }
      if (action === 'key') {
        const sub = flags._?.[2]
        if (sub === 'show') {
          const stored = loadSyncKey(root)
          if (!stored) {
            warn('No sync key on this machine. Log in to create one, or pass --recovery.')
            return 1
          }
          log('Recovery code (save this in a password manager):')
          log(formatRecoveryCode(stored.bytes))
          return 0
        }
        if (sub === 'reset') {
          if (!flags.force && !readLocalFiles(root).some((file) => hasRealContent(file.name, file.content))) {
            warn('Refusing to reset the sync key: this machine has no notes to upload, and a reset deletes the synced copy on the server. Nothing was changed. Run `sync pull` first, or add `--force` if you really want to start from empty.')
            return 1
          }
          if (!flags.yes) {
            if (!io.isTTY || typeof io.prompt !== 'function') {
              warn('Refusing to reset the sync key without --yes. This deletes the synced copy and uploads this machine\'s notes.')
              return 1
            }
            const answer = await io.prompt('Replace the synced copy with this machine\'s notes? Type yes:')
            if (String(answer || '').trim() !== 'yes') {
              warn('Reset cancelled.')
              return 1
            }
          }
          const result = await resetSyncKey(root, options)
          log('Save this new recovery code in a password manager. The old code no longer decrypts the synced copy.')
          log(result.code)
          for (const note of result.notes) log(note)
          return 0
        }
        warn('Usage: sync key show | sync key reset [--yes]')
        return 1
      }
      if (!loadLicense(root)) {
        warn('Not logged in. Run `npx leftoff-ai login <license-key>`. No request was sent.')
        return 1
      }
      if (action === 'pull') {
        const result = await pullSync(root, { ...options, force: Boolean(flags.force) })
        for (const note of result.notes) log(note)
        return 0
      }
      if (action === 'push') {
        const result = await pushSync(root, { ...options, force: Boolean(flags.force) })
        for (const note of result.notes) log(note)
        return 0
      }
      if (action !== 'both') {
        warn('Usage: sync [push|pull|key] [--force]')
        return 1
      }
      if (flags.force) {
        warn('--force needs to know which side wins. Run `sync pull --force` to replace this machine\'s notes with the server copy, or `sync push --force` to replace the server copy with this machine\'s notes. Nothing was changed.')
        return 1
      }
      const pulled = await pullSync(root, options)
      const pushed = await pushSync(root, options)
      for (const note of [...pulled.notes, ...pushed.notes]) log(note)
      return 0
    }
  } catch (error) {
    if (error.code === 'KEY_MISMATCH' || error.code === 'RECOVERY' || error.code === 'LICENSE' || error.code === 'SYNC' || error.name === 'TimeoutError') {
      warn(error.name === 'TimeoutError' ? 'Sync timed out.' : error.message)
      return 1
    }
    throw error
  }
  return null
}

function claimAutoSync(root, mode, sessionId, now = Date.now()) {
  const clean = String(sessionId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'unknown'
  const file = path.join(root, '.handoff', 'state', `autosync-${mode}-${clean}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const stamp = now ?? Date.now()
  try {
    fs.writeFileSync(file, String(stamp), { flag: 'wx' })
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') return false
    const previous = Number(fs.readFileSync(file, 'utf8'))
    if (Number.isFinite(previous) && stamp - previous < 5000) return false
    fs.writeFileSync(file, String(stamp))
    return true
  }
}

function localDirty(root) {
  const state = readSyncState(root)
  return readLocalFiles(root).some((file) => {
    const known = state.files?.[file.name]
    if (!known) return !file.untouched
    return known.hash !== hashContent(file.content)
  })
}

export async function maybeAutoSync(root, mode, input = {}, options = {}) {
  if (mode !== 'session-start' && mode !== 'stop') return
  if (!autoSyncEnabled(root)) return
  try {
    if (!loadLicense(root)) return
  } catch {
    return
  }
  if (mode === 'stop' && !localDirty(root)) return
  const sessionId = input.session_id || input.conversation_id || input.generation_id || 'unknown'
  if (!claimAutoSync(root, mode, sessionId, options.now)) return
  try {
    const syncOptions = {
      timeout: options.timeout ?? 1500,
      fetchImpl: options.fetchImpl,
      endpoint: options.endpoint,
      pushMerges: true,
    }
    if (mode === 'session-start') await pullSync(root, syncOptions)
    else await pushSync(root, syncOptions)
  } catch (error) {
    if (error?.code === 'KEY_MISMATCH') {
      warnKeyOnce(root, sessionId, options.warn)
      return
    }
    if (error?.guard) {
      warnKeyOnce(root, sessionId, options.warn, error.message, 'guardwarn')
      return
    }
    // Offline, slow, or rejected. The session keeps the notes already on disk.
  }
}
