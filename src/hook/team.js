// LEFTOFF_MANAGED — team claim, invite, and join. Network only for these commands.
import { loadLicense, saveLicense } from './pro.js'

function endpoint(root, override) {
  if (override) return String(override).replace(/\/$/, '')
  if (process.env.LEFTOFF_SYNC_URL) {
    return process.env.LEFTOFF_SYNC_URL.replace(/\/api\/sync$/, '').replace(/\/$/, '')
  }
  return 'https://leftoffai.com'
}

async function post(url, { credential, body, fetchImpl }) {
  const response = await (fetchImpl || globalThis.fetch)(url, {
    method: credential ? 'POST' : 'POST',
    headers: {
      'content-type': 'application/json',
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
    },
    body: JSON.stringify(body || {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(payload.error || `Team request failed (${response.status}).`)
    error.code = 'TEAM'
    throw error
  }
  return payload
}

export async function runTeamCommand(root, flags = {}, io = {}) {
  const log = io.log || ((message) => process.stdout.write(`${message}\n`))
  const warn = io.warn || ((message) => process.stderr.write(`${message}\n`))
  const sub = flags._?.[1]
  const base = endpoint(root, io.endpoint)
  const fetchImpl = io.fetchImpl
  try {
    const license = loadLicense(root)
    if (sub === 'status') {
      if (!license) {
        warn('Not logged in. Run `npx leftoff-ai login <license-key>`. No request was sent.')
        return 1
      }
      if (license.payload.plan !== 'team') {
        log('This machine is using a Founding Member key.')
        log('A Founding Member can claim one free Team seat for 12 months with `team claim`.')
        return 0
      }
      const response = await (fetchImpl || globalThis.fetch)(`${base}/api/team?op=status`, {
        headers: { authorization: `Bearer ${license.credential}` },
      })
      const payload = await response.json()
      if (!response.ok) {
        warn(payload.error || 'Could not read team status.')
        return 1
      }
      log(`Team ${payload.team?.id || ''} · ${payload.role || 'member'} · ${payload.team?.used || 0} of ${payload.team?.seats || 0} seats · ${payload.team?.status || 'unknown'}`)
      return 0
    }
    if (sub === 'claim') {
      if (!license || license.payload.plan !== 'pro') {
        warn('Log in with a Founding Member key first.')
        return 1
      }
      const result = await post(`${base}/api/team?op=claim`, { credential: license.credential, fetchImpl })
      saveLicense(root, result.key)
      log(result.created ? 'Claimed a free Team seat for 12 months.' : 'This Founding Member key already has a Team seat.')
      log('This machine now syncs as the team admin. The team key is in .handoff/state/license.json.')
      return 0
    }
    if (sub === 'invite') {
      if (!license || license.payload.plan !== 'team') {
        warn('Log in with a team admin key first.')
        return 1
      }
      const result = await post(`${base}/api/team?op=invite`, {
        credential: license.credential,
        body: { email: typeof flags.email === 'string' ? flags.email : null },
        fetchImpl,
      })
      log(`Invite code: ${result.code}`)
      log(`Seats in use: ${result.used} of ${result.seats}`)
      return 0
    }
    if (sub === 'join') {
      const code = flags._?.[2]
      if (!code) {
        warn('Usage: team join <invite-code>')
        return 1
      }
      const result = await post(`${base}/api/team?op=join`, { body: { code }, fetchImpl })
      saveLicense(root, result.key)
      log('Joined the team. Your member key is saved on this machine.')
      log('To read the shared notes, ask your team admin for the project recovery code (they get it with `sync key show`), then run:')
      log(`npx leftoff-ai login ${result.key} --recovery <recovery-code>`)
      return 0
    }
    if (sub === 'portal') {
      if (!license || license.payload.plan !== 'team') {
        warn('Log in with a team key first.')
        return 1
      }
      const result = await post(`${base}/api/team?op=portal`, { credential: license.credential, fetchImpl })
      log('Open this Stripe billing portal link to change seats, update the card, see invoices, or cancel:')
      log(result.url)
      return 0
    }
    warn('Usage: team status | team claim | team invite | team join <invite-code> | team portal')
    return 1
  } catch (error) {
    warn(error.message)
    return 1
  }
}
