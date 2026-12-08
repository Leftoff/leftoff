// Welcome emails sent from the Stripe webhook. Every function here swallows its own errors:
// a mail problem must never fail fulfillment or make Stripe retry the event.
import { foundingWelcomeEmail, proSubWelcomeEmail, sendResendEmail, teamWelcomeEmail, SITE } from './email.js'
import { loadTeam, teamIdForSubscription } from './team-core.js'

export function welcomeMarkerKey(subscriptionId) {
  return `team-welcome/${subscriptionId}`
}

function validEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

// record is the stored license record. Returns the Resend id or null.
export async function sendFoundingWelcome({ store, record, recordKey, env = process.env, fetchImpl, log = console.error }) {
  try {
    if (!env.RESEND_API_KEY || !record?.key || !validEmail(record.email) || record.welcomeEmailId) return null
    const mail = record.kind === 'pro_sub'
      ? proSubWelcomeEmail({ key: record.key, interval: record.interval })
      : foundingWelcomeEmail({ key: record.key })
    const result = await sendResendEmail({
      apiKey: env.RESEND_API_KEY,
      to: record.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      idempotencyKey: `welcome-email/${record.sessionId}`,
      fetchImpl,
      log,
    })
    if (!result.ok) return null
    try {
      await store.setJSON(recordKey, { ...record, welcomeEmailId: result.id })
    } catch {
      log(`EMAIL_RECORD_FAILED session=${record.sessionId}`)
    }
    return result.id
  } catch {
    return null
  }
}

// Sends once per subscription. subscriptionId is the marker, so the checkout and subscription events share it.
async function sendTeamWelcomeOnce({ store, subscriptionId, email, seats, interval, welcomeUrl, env, fetchImpl, log }) {
  try {
    if (!env.RESEND_API_KEY || !subscriptionId || !validEmail(email)) return null
    const marker = welcomeMarkerKey(subscriptionId)
    const prior = await store.get(marker, { type: 'json', consistency: 'strong' }).catch(() => null)
    if (prior?.emailId) return null
    const mail = teamWelcomeEmail({ seats, interval, welcomeUrl })
    const result = await sendResendEmail({
      apiKey: env.RESEND_API_KEY,
      to: email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      idempotencyKey: marker,
      fetchImpl,
      log,
    })
    if (!result.ok) return null
    try {
      await store.setJSON(marker, { emailId: result.id })
    } catch {
      log(`EMAIL_MARKER_FAILED subscription=${subscriptionId}`)
    }
    return result.id
  } catch {
    return null
  }
}

// Called after handleTeamStripeEvent. result is what it returned.
export async function maybeSendTeamWelcome({ store, event, result, env = process.env, fetchImpl, log = console.error }) {
  try {
    const type = event?.type
    const object = event?.data?.object
    const origin = env.TEAM_SITE_ORIGIN || SITE
    if ((type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded')
      && object?.mode === 'subscription' && result?.team) {
      const subscriptionId = typeof object.subscription === 'string' ? object.subscription : object.id
      return await sendTeamWelcomeOnce({
        store,
        subscriptionId,
        email: object.customer_details?.email || object.customer_email || null,
        seats: object.metadata?.seats,
        interval: object.metadata?.interval,
        welcomeUrl: `${origin}/team/welcome?session_id=${encodeURIComponent(object.id)}`,
        env,
        fetchImpl,
        log,
      })
    }
    if (type === 'customer.subscription.created' && result?.team && typeof object?.id === 'string') {
      const teamId = await teamIdForSubscription(store, object.id)
      const team = teamId ? await loadTeam(store, teamId) : null
      const admin = (team?.members || []).find((member) => member.role === 'admin')
      return await sendTeamWelcomeOnce({
        store,
        subscriptionId: object.id,
        email: admin?.email || null,
        seats: team?.seats,
        interval: team?.interval,
        welcomeUrl: null,
        env,
        fetchImpl,
        log,
      })
    }
  } catch {
    return null
  }
  return null
}
