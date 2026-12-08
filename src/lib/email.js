// Transactional email copy and a small Resend sender. No SDK, no new dependency.
// Nothing here logs or returns a license key, and sending never throws.

export const EMAIL_FROM = 'Leftoff <hello@leftoffai.com>'
export const EMAIL_REPLY_TO = 'support@leftoffai.com'
export const SITE = 'https://leftoffai.com'

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

function p(html) {
  return `<p style="margin:0 0 16px;">${html}</p>`
}

function pre(text) {
  return `<pre style="margin:0 0 16px;padding:16px;background:#f3efe6;border:1px solid #e4ddd0;font-family:${MONO};font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-all;">${escapeHtml(text)}</pre>`
}

function link(href, label) {
  return `<a href="${escapeHtml(href)}" style="color:#111111;text-decoration:underline;">${escapeHtml(label)}</a>`
}

function shell(preheader, body) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Leftoff</title>
  </head>
  <body style="margin:0;padding:0;background:#f3efe6;color:#111111;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3efe6;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#fffdf8;border:1px solid #e4ddd0;">
            <tr>
              <td style="padding:32px 32px 8px;font-family:Georgia, 'Times New Roman', serif;font-size:28px;line-height:1.2;color:#111111;">leftoff</td>
            </tr>
            <tr>
              <td style="padding:8px 32px 40px;font-family:${FONT};font-size:16px;line-height:1.6;color:#111111;">
${body}
                <p style="margin:28px 0 0;">Thanks,<br />The Leftoff team<br />${link(SITE, 'leftoffai.com')}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`
}

export const FOUNDING_SUBJECT = 'Your Leftoff Pro key, and how to turn on sync'

export function foundingWelcomeEmail({ key }) {
  const privacy = `${SITE}/privacy`
  const html = shell('Save your key, then login and sync. Keep the key somewhere safe.', [
    p('Hi,'),
    p('Thank you for becoming a Leftoff Founding Member. The $49 helps more than you might think at this stage, and we wanted to say so directly.'),
    p('Your license key is below. It is also on the thank-you page Stripe sent you to after checkout. Save it in a password manager now.'),
    pre(key),
    p(`The license key is not the encryption key. The first login prints a recovery code. Save that code in a password manager. On another machine, pass it to login with --recovery. End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. If you lose your key on every machine, your synced copy can't be recovered, but your notes still live in your repo's .handoff folder and git history, and we'll reissue your license for free. ${link(privacy, 'Privacy Policy')}. Keep the thank-you page address too. It shows the same license key again.`),
    p('To turn on Pro sync, in a project that already uses Leftoff:'),
    pre('npx leftoff-ai login <your-key>\nnpx leftoff-ai sync push'),
    p('On this machine, run <code>npx leftoff-ai sync key show</code> and save the recovery code. On the other machine:'),
    pre('npx leftoff-ai login <your-key> --recovery <code>'),
    p('You can also run:'),
    pre('node .handoff/leftoff.mjs login <your-key>'),
    p('If the project was initialized with an older version, run <code>npx leftoff-ai init</code> once so that local script learns <code>login</code>. The first sync writes <code>.handoff/project.json</code>. Commit that file so the other machine joins the same project. The key itself stays in <code>.handoff/state/</code>, which is gitignored.'),
    p(`If it is not for you, reply within 14 days of purchase for a full refund. If you lose the key or it does not work, email ${link('mailto:support@leftoffai.com', 'support@leftoffai.com')} with the checkout email and we will send it by hand.`),
    p('One favor, if you have already tried it: reply with one line on whether the next session actually picked up NEXT.md without a recap. That is the most useful thing we can hear right now.'),
  ].join('\n'))
  const text = `Hi,

Thank you for becoming a Leftoff Founding Member. The $49 helps more than you might think at this stage, and we wanted to say so directly.

Your license key is below. It is also on the thank-you page Stripe sent you to after checkout. Save it in a password manager now.

    ${key}

The license key is not the encryption key. The first login prints a recovery code. Save that code in a password manager. On another machine, pass it to login with --recovery. End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. If you lose your key on every machine, your synced copy can't be recovered, but your notes still live in your repo's .handoff folder and git history, and we'll reissue your license for free. Privacy Policy: ${privacy}. Keep the thank-you page address too. It shows the same license key again.

To turn on Pro sync, in a project that already uses Leftoff:

    npx leftoff-ai login <your-key>
    npx leftoff-ai sync push

On this machine, run \`npx leftoff-ai sync key show\` and save the recovery code. On the other machine:

    npx leftoff-ai login <your-key> --recovery <code>

You can also run:

    node .handoff/leftoff.mjs login <your-key>

If the project was initialized with an older version, run \`npx leftoff-ai init\` once so that local script learns \`login\`. The first sync writes \`.handoff/project.json\`. Commit that file so the other machine joins the same project. The key itself stays in \`.handoff/state/\`, which is gitignored.

If it is not for you, reply within 14 days of purchase for a full refund. If you lose the key or it does not work, email support@leftoffai.com with the checkout email and we will send it by hand.

One favor, if you have already tried it: reply with one line on whether the next session actually picked up NEXT.md without a recap. That is the most useful thing we can hear right now.

Thanks,
The Leftoff team
${SITE}
`
  return { subject: FOUNDING_SUBJECT, html, text }
}

export const PRO_SUB_SUBJECT = 'Your Leftoff Pro key, and how to turn on sync'

export function proSubWelcomeEmail({ key, interval = 'month' }) {
  const privacy = `${SITE}/privacy`
  const plan = interval === 'year' ? 'Leftoff Pro, billed yearly at $60' : 'Leftoff Pro, billed monthly at $6'
  const html = shell('Save your key, then login and sync. Keep the key somewhere safe.', [
    p('Hi,'),
    p(`Thanks for subscribing to ${escapeHtml(plan)}. You get the same Pro features as a lifetime Founding Member: automatic, end-to-end encrypted sync of your notes between your computers.`),
    p('Your license key is below. It is also on the thank-you page Stripe sent you to after checkout. Save it in a password manager now.'),
    pre(key),
    p('To turn on Pro sync, in a project that already uses Leftoff:'),
    pre('npx leftoff-ai login <your-key>\nnpx leftoff-ai sync push'),
    p('The first login prints a recovery code. Save it in a password manager, or print it again with <code>npx leftoff-ai sync key show</code>. On your other computer:'),
    pre('npx leftoff-ai login <your-key> --recovery <code>'),
    p(`End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. ${link(privacy, 'Privacy Policy')}.`),
    p('To cancel, email support@leftoffai.com from the checkout email and we cancel it. The key keeps working until the end of the period you paid for, then sync stops. Your notes stay in your repo, and the free CLI keeps working.'),
    p(`Questions, or a key that does not work: email ${link('mailto:support@leftoffai.com', 'support@leftoffai.com')} with the checkout email.`),
  ].join('\n'))
  const text = `Hi,

Thanks for subscribing to ${plan}. You get the same Pro features as a lifetime Founding Member: automatic, end-to-end encrypted sync of your notes between your computers.

Your license key is below. It is also on the thank-you page Stripe sent you to after checkout. Save it in a password manager now.

    ${key}

To turn on Pro sync, in a project that already uses Leftoff:

    npx leftoff-ai login <your-key>
    npx leftoff-ai sync push

The first login prints a recovery code. Save it in a password manager, or print it again with \`npx leftoff-ai sync key show\`. On your other computer:

    npx leftoff-ai login <your-key> --recovery <code>

End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. Privacy Policy: ${privacy}

To cancel, email support@leftoffai.com from the checkout email and we cancel it. The key keeps working until the end of the period you paid for, then sync stops. Your notes stay in your repo, and the free CLI keeps working.

Questions, or a key that does not work: email support@leftoffai.com with the checkout email.

Thanks,
The Leftoff team
${SITE}
`
  return { subject: PRO_SUB_SUBJECT, html, text }
}

export const TEAM_SUBJECT = 'Your Leftoff Team is ready'

export function teamWelcomeEmail({ seats = 1, interval = 'month', welcomeUrl = null }) {
  const count = Math.max(1, Number(seats) || 1)
  const seatWord = count === 1 ? '1 seat' : `${count} seats`
  const billing = interval === 'year' ? 'billed yearly ($96 per seat)' : 'billed monthly ($10 per seat)'
  const keyLineHtml = welcomeUrl
    ? `Your team key is on the page you reached after checkout. If you closed it, ${link(welcomeUrl, 'this link shows it again')}. Anyone with that link can see the key, so keep it private and save the key in a password manager.`
    : 'Your team key is on the page you reached after checkout. Save it in a password manager.'
  const keyLineText = welcomeUrl
    ? `Your team key is on the page you reached after checkout. If you closed it, this link shows it again: ${welcomeUrl}\nAnyone with that link can see the key, so keep it private and save the key in a password manager.`
    : 'Your team key is on the page you reached after checkout. Save it in a password manager.'
  const privacy = `${SITE}/privacy`
  const html = shell('Log in with your team key, then invite your team.', [
    p('Hi,'),
    p(`Thanks for starting a Leftoff Team: ${escapeHtml(seatWord)}, ${escapeHtml(billing)}.`),
    p(keyLineHtml),
    p('In a project that already uses Leftoff, log in and check the team:'),
    pre('npx leftoff-ai@latest login <team-key>\nnpx leftoff-ai@latest team status'),
    p('To add a teammate, get an invite code and the project recovery code, and send both to them yourself:'),
    pre('npx leftoff-ai@latest team invite\nnpx leftoff-ai@latest sync key show'),
    p('They run these two commands on their machine. The first one prints their member key:'),
    pre('npx leftoff-ai@latest team join <invite-code>\nnpx leftoff-ai@latest login <member-key> --recovery <recovery-code>'),
    p('To change seats, update the card, see invoices, or cancel at the end of the period, open the Stripe billing portal:'),
    pre('npx leftoff-ai@latest team portal'),
    p(`End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. If you lose your key on every machine, your synced copy can't be recovered, but your notes still live in your repo's .handoff folder and git history, and we'll reissue your license for free. ${link(privacy, 'Privacy Policy')}.`),
    p(`The first payment can be refunded in full within 14 days. Email ${link('mailto:support@leftoffai.com', 'support@leftoffai.com')} with the checkout email. Questions are welcome at the same address.`),
  ].join('\n'))
  const text = `Hi,

Thanks for starting a Leftoff Team: ${seatWord}, ${billing}.

${keyLineText}

In a project that already uses Leftoff, log in and check the team:

    npx leftoff-ai@latest login <team-key>
    npx leftoff-ai@latest team status

To add a teammate, get an invite code and the project recovery code, and send both to them yourself:

    npx leftoff-ai@latest team invite
    npx leftoff-ai@latest sync key show

They run these two commands on their machine. The first one prints their member key:

    npx leftoff-ai@latest team join <invite-code>
    npx leftoff-ai@latest login <member-key> --recovery <recovery-code>

To change seats, update the card, see invoices, or cancel at the end of the period, open the Stripe billing portal:

    npx leftoff-ai@latest team portal

End-to-end encrypted: your notes are encrypted on your machine with a key only you hold. We can't read them, and neither could anyone who broke into our servers. If you lose your key on every machine, your synced copy can't be recovered, but your notes still live in your repo's .handoff folder and git history, and we'll reissue your license for free. Privacy Policy: ${privacy}

The first payment can be refunded in full within 14 days. Email support@leftoffai.com with the checkout email. Questions are welcome at the same address.

Thanks,
The Leftoff team
${SITE}
`
  return { subject: TEAM_SUBJECT, html, text }
}

// Sends one message through Resend. Returns { ok, id } or { ok: false, reason }. Never throws.
export async function sendResendEmail({
  apiKey,
  to,
  subject,
  html,
  text,
  idempotencyKey,
  fetchImpl = globalThis.fetch,
  log = console.error,
  timeoutMs = 5000,
} = {}) {
  if (!apiKey || !to || !subject) return { ok: false, reason: 'unconfigured' }
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        reply_to: EMAIL_REPLY_TO,
        subject,
        html,
        text,
      }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    })
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok || !payload?.id) {
      log(`EMAIL_SEND_FAILED status=${response.status} key=${idempotencyKey || 'none'}`)
      return { ok: false, reason: `status_${response.status}` }
    }
    return { ok: true, id: String(payload.id) }
  } catch (error) {
    log(`EMAIL_SEND_FAILED error=${error?.name || 'error'} key=${idempotencyKey || 'none'}`)
    return { ok: false, reason: 'exception' }
  }
}
