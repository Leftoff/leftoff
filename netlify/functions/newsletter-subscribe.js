// POST /api/newsletter/subscribe
//
// Double opt-in step 1:
//   1. Validate the email, drop honeypot hits, require the consent checkbox.
//   2. Light per-IP limit, per-address cooldown, and a daily confirmation budget.
//   3. Make sure a Resend contact exists. A NEW contact is created with
//      unsubscribed: true (pending). Existing contacts are never modified here.
//   4. Send one confirmation email with a signed, expiring link.
//   5. Redirect to /newsletter/check-email (same response for new, repeat, and
//      already-subscribed addresses, so the form doesn't reveal who is on the list).
import { DEFAULT_TTL_SECONDS, signConfirmToken } from '../lib/newsletter-token.js'
import {
  buildConfirmEmail,
  checkDailyBudget,
  checkEmailDedupe,
  checkIpLimit,
  clientIp,
  createPendingContact,
  emailKey,
  getContact,
  getContactSegmentIds,
  isValidEmail,
  json,
  missingConfig,
  normalizeEmail,
  readConfig,
  readForm,
  recordBudgetUse,
  recordEmailSent,
  sendEmail,
  redirect,
  wantsJson,
} from '../lib/newsletter-core.js'

export const config = { path: '/api/newsletter/subscribe' }

const HONEYPOT_FIELD = 'bot-field'

export function normalizeSource(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return /^[a-z0-9-]{1,40}$/.test(v) ? v : 'direct'
}

function reply(req, cfg, outcome, status = 200) {
  if (wantsJson(req)) return json({ ok: outcome === 'check-email', outcome }, status)
  if (outcome === 'check-email') return redirect(`${cfg.siteUrl}/newsletter/check-email/`)
  return redirect(`${cfg.siteUrl}/newsletter/?error=${encodeURIComponent(outcome)}#error-${encodeURIComponent(outcome)}`)
}

async function openStore() {
  try {
    const { getStore } = await import('@netlify/blobs')
    return getStore({ name: 'handoff-newsletter', consistency: 'strong' })
  } catch {
    return null
  }
}

export async function handleSubscribe(req, {
  context,
  env = process.env,
  store,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  log = console.error,
} = {}) {
  const cfg = readConfig(env)

  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } })
  }

  const form = await readForm(req)
  if (form.tooLarge || form.bad) return reply(req, cfg, 'invalid', 400)

  // Honeypot: bots that fill the hidden field get the normal "check your email"
  // page, and nothing is created or sent.
  if ((form[HONEYPOT_FIELD] || '').trim() !== '') return reply(req, cfg, 'check-email')

  const email = normalizeEmail(form.email)
  if (!isValidEmail(email)) return reply(req, cfg, 'invalid', 400)

  const consent = (form.consent || '').toLowerCase()
  if (!['yes', 'on', 'true', '1'].includes(consent)) return reply(req, cfg, 'consent', 400)

  // Which page the signup came from (hidden field on the inline guide forms).
  // Only a short slug is kept; anything else counts as a direct signup.
  const source = normalizeSource(form.source)

  const missing = missingConfig(cfg)
  if (missing.length) {
    log(`NEWSLETTER_UNCONFIGURED missing=${missing.join(',')}`)
    return reply(req, cfg, 'unavailable', 503)
  }

  const ip = clientIp(req, context)
  const ipCheck = await checkIpLimit(store, ip, { now, limit: cfg.ipHourlyLimit })
  if (!ipCheck.allowed) return reply(req, cfg, 'rate', 429)

  try {
    // 1. Contact state in Resend.
    let existing = await getContact(cfg, email, fetchImpl)
    if (existing.error) {
      log(`NEWSLETTER_RESEND_GET_FAILED status=${existing.status}`)
      return reply(req, cfg, 'unavailable', 502)
    }

    if (!existing.found) {
      const created = await createPendingContact(cfg, email, fetchImpl)
      if (!created.ok) {
        log(`NEWSLETTER_RESEND_CREATE_FAILED status=${created.status}`)
        return reply(req, cfg, 'unavailable', 502)
      }
      existing = created.existed ? await getContact(cfg, email, fetchImpl) : { found: true, contact: { unsubscribed: true } }
    }

    // Already confirmed? Confirmed = in the Handoff segment and not globally unsubscribed.
    if (existing.found && existing.contact?.unsubscribed === false) {
      const segs = await getContactSegmentIds(cfg, email, fetchImpl)
      if (segs.ok && segs.ids.includes(cfg.segmentId)) {
        // Don't email them again. Show the same page as everyone else.
        return reply(req, cfg, 'check-email')
      }
    }

    // 2. Dedupe and budget.
    const eKey = emailKey(email, cfg.signingSecret)
    const dedupe = await checkEmailDedupe(store, eKey, {
      now,
      cooldownSeconds: cfg.emailCooldownSeconds,
      dailyLimit: cfg.emailDailyLimit,
    })
    if (!dedupe.send) return reply(req, cfg, 'check-email')

    const budget = await checkDailyBudget(store, { now, budget: cfg.dailyEmailBudget })
    if (!budget.allowed) {
      log('NEWSLETTER_DAILY_BUDGET_REACHED')
      return reply(req, cfg, 'unavailable', 503)
    }

    // 3. Signed confirmation link.
    const token = signConfirmToken(email, cfg.signingSecret, { now, ttlSeconds: DEFAULT_TTL_SECONDS })
    const confirmUrl = `${cfg.siteUrl}/api/newsletter/confirm?token=${encodeURIComponent(token)}`
    const mail = buildConfirmEmail(cfg, { email, confirmUrl, ttlHours: DEFAULT_TTL_SECONDS / 3600 })
    const bucket = Math.floor(now / (cfg.emailCooldownSeconds * 1000 || 1))
    const sent = await sendEmail(cfg, { ...mail, idempotencyKey: `handoff-confirm/${eKey}/${bucket}` }, fetchImpl)
    if (!sent.ok) {
      log(`NEWSLETTER_CONFIRM_SEND_FAILED status=${sent.status}`)
      return reply(req, cfg, 'unavailable', 502)
    }

    await recordEmailSent(store, eKey, { now })
    if (store) {
      try {
        await store.setJSON(`source/${eKey}`, { source, at: now })
      } catch {
        // Tracking only. A failed write never blocks the signup.
      }
    }
    await recordBudgetUse(store, { now })
    return reply(req, cfg, 'check-email')
  } catch (error) {
    log(`NEWSLETTER_SUBSCRIBE_ERROR name=${error?.name || 'error'}`)
    return reply(req, cfg, 'unavailable', 502)
  }
}

export default async function handler(req, context) {
  return handleSubscribe(req, { context, store: await openStore() })
}
