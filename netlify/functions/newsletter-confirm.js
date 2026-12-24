// /api/newsletter/confirm
//
// Double opt-in step 2.
//
//   GET  ?token=...  Does NOT change anything. It checks the signature and expiry,
//                    then shows a small page with a "Confirm subscription" button
//                    that POSTs the token back. Why: mail clients and security
//                    scanners (Outlook Safe Links, Gmail, corporate filters)
//                    pre-open links in emails. If GET confirmed, those scanners
//                    could confirm people who never clicked. If the token is bad
//                    or expired, GET redirects to /newsletter/confirm-problem.
//
//   POST token=...   Verifies the token, adds the contact to the Handoff segment,
//                    and (for contacts that were pending) sets unsubscribed: false.
//                    Then redirects to /newsletter/confirmed.
import { verifyConfirmToken } from '../lib/newsletter-token.js'
import {
  addContactToSegment,
  createPendingContact,
  emailKey,
  escapeHtml,
  getContact,
  getContactSegmentIds,
  json,
  missingConfig,
  readConfig,
  readForm,
  redirect,
  setUnsubscribed,
  wantsJson,
} from '../lib/newsletter-core.js'

export const config = { path: '/api/newsletter/confirm' }

async function openStore() {
  try {
    const { getStore } = await import('@netlify/blobs')
    return getStore({ name: 'handoff-newsletter', consistency: 'strong' })
  } catch {
    return null
  }
}

async function readJson(store, key) {
  try {
    return (await store.get(key, { type: 'json', consistency: 'strong' })) ?? null
  } catch {
    return null
  }
}

async function writeJson(store, key, value) {
  try {
    await store.setJSON(key, value)
    return true
  } catch {
    return false
  }
}

function problem(cfg, reason) {
  const r = reason === 'expired' ? 'expired' : 'invalid'
  return redirect(`${cfg.siteUrl}/newsletter/confirm-problem/#${r}`)
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
}

// Served by the function itself, so no query-string handling in static HTML is
// needed and the token never lands in a static page URL that could be logged
// with a referrer.
export function confirmButtonPage(token) {
  const t = escapeHtml(token)
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Confirm your subscription · The Handoff</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/newsletter/newsletter.css" />
  </head>
  <body>
    <main class="nl-main">
      <p class="nl-eyebrow">The Handoff · by Leftoff</p>
      <h1>One more click.</h1>
      <p>Press the button to confirm you want to receive The Handoff, a weekly newsletter about AI coding agents.</p>
      <form method="post" action="/api/newsletter/confirm">
        <input type="hidden" name="token" value="${t}" />
        <button type="submit">Confirm subscription</button>
      </form>
      <p class="nl-small">If you didn't sign up, close this page. You won't be added.</p>
    </main>
  </body>
</html>`
}

export async function handleConfirm(req, {
  env = process.env,
  store,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  log = console.error,
} = {}) {
  const cfg = readConfig(env)
  const url = new URL(req.url)

  if (req.method !== 'GET' && req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, POST' } })
  }

  const missing = missingConfig(cfg)
  if (missing.length) {
    log(`NEWSLETTER_UNCONFIGURED missing=${missing.join(',')}`)
    return problem(cfg, 'unavailable')
  }

  let token = url.searchParams.get('token') || ''
  if (req.method === 'POST') {
    const form = await readForm(req)
    if (form.token) token = form.token
  }

  const v = verifyConfirmToken(token, cfg.signingSecret, { now })
  if (!v.ok) return problem(cfg, v.reason)

  if (req.method === 'GET') {
    return new Response(confirmButtonPage(token), { status: 200, headers: PAGE_HEADERS })
  }

  // POST: perform the confirmation.
  const email = v.email
  try {
    let existing = await getContact(cfg, email, fetchImpl)
    if (existing.error) {
      log(`NEWSLETTER_RESEND_GET_FAILED status=${existing.status}`)
      return problem(cfg, 'unavailable')
    }
    if (!existing.found) {
      // Contact was deleted between signup and confirm. Recreate as pending.
      const created = await createPendingContact(cfg, email, fetchImpl)
      if (!created.ok) return problem(cfg, 'unavailable')
      existing = { found: true, contact: { unsubscribed: true } }
    }

    // Was this contact globally unsubscribed before they ever confirmed with us?
    // If so, they opted out of Leftoff/Resend broadcasts earlier. Adding them to
    // the Handoff segment does not override a global unsubscribe, and we must not
    // silently undo it. Such people are sent to the problem page to contact support.
    const eKey = emailKey(email, cfg.signingSecret)
    const confirmedBefore = store ? await readJson(store, `confirmed/${eKey}`) : null
    const globallyUnsubscribed = existing.contact?.unsubscribed === true

    const segs = await getContactSegmentIds(cfg, email, fetchImpl)
    const inSegment = segs.ok && segs.ids.includes(cfg.segmentId)

    if (globallyUnsubscribed) {
      if (inSegment || confirmedBefore) {
        // Confirmed before, then unsubscribed globally. Respect that.
        return redirect(`${cfg.siteUrl}/newsletter/confirm-problem/#unsubscribed`)
      }
      // Pending contact created by the subscribe step: activate it.
      const upd = await setUnsubscribed(cfg, email, false, fetchImpl)
      if (!upd.ok) {
        log(`NEWSLETTER_RESEND_UPDATE_FAILED status=${upd.status}`)
        return problem(cfg, 'unavailable')
      }
    }

    if (!inSegment) {
      const add = await addContactToSegment(cfg, email, cfg.segmentId, fetchImpl)
      if (!add.ok) {
        log(`NEWSLETTER_RESEND_SEGMENT_FAILED status=${add.status}`)
        return problem(cfg, 'unavailable')
      }
    }

    if (store) {
      const recorded = await readJson(store, `source/${eKey}`)
      const source = typeof recorded?.source === 'string' ? recorded.source : 'direct'
      await writeJson(store, `confirmed/${eKey}`, { at: now, source })
    }

    if (wantsJson(req)) return json({ ok: true, outcome: 'confirmed' })
    return redirect(`${cfg.siteUrl}/newsletter/confirmed/`)
  } catch (error) {
    log(`NEWSLETTER_CONFIRM_ERROR name=${error?.name || 'error'}`)
    return problem(cfg, 'unavailable')
  }
}

export default async function handler(req) {
  return handleConfirm(req, { store: await openStore() })
}
