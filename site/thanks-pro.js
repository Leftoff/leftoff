// Fetches the license key for a completed Stripe checkout session and shows it.
// The key lives on the server under the unguessable checkout session id.

const status = document.getElementById('key-status')
const box = document.getElementById('key-box')
const keyNode = document.getElementById('license-key')
const help = document.getElementById('key-help')
const errorNote = document.getElementById('key-error')
const loginNode = document.getElementById('login-command')

const params = new URLSearchParams(window.location.search)
const sessionId = params.get('session_id') || ''
// Pro monthly and yearly checkouts return here with plan=monthly or plan=yearly.
const plan = params.get('plan')
const title = document.getElementById('thanks-title')
if (title && (plan === 'monthly' || plan === 'yearly')) {
  title.textContent = `Thank you for subscribing to Leftoff Pro${plan === 'yearly' ? ', yearly' : ''}.`
}
const MAX_ATTEMPTS = 20
const DELAY_MS = 3000

function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.left = '-999px'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
  return Promise.resolve()
}

function setupCopy() {
  for (const button of document.querySelectorAll('[data-copy]')) {
    const original = button.textContent
    button.addEventListener('click', async () => {
      const node = document.getElementById(button.dataset.target)
      try {
        await copyText(node.textContent.trim())
        button.textContent = 'Copied'
      } catch {
        button.textContent = 'Copy failed'
      }
      window.setTimeout(() => { button.textContent = original }, 1600)
    })
  }
}

function showKey(key) {
  status.textContent = 'Your Leftoff Pro license key:'
  keyNode.textContent = key
  loginNode.textContent = `node .handoff/leftoff.mjs login ${key}`
  box.hidden = false
  help.hidden = false
  errorNote.hidden = true
}

async function poll(attempt) {
  try {
    const response = await fetch(`/api/pro/key?session_id=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
    if (response.status === 200) {
      const body = await response.json()
      if (body?.key) return showKey(body.key)
    }
    if (response.status === 403) return fail('This license was canceled, refunded, or disputed, so it no longer works.')
    if (response.status === 400) return fail('This page needs the link Stripe sent you after payment.')
    if (response.status === 429) {
      if (attempt + 1 >= MAX_ATTEMPTS) return fail('Your payment went through, but the key is taking longer than usual.')
      const retry = Number(response.headers.get('retry-after'))
      const wait = Number.isFinite(retry) && retry > 0 ? retry * 1000 : DELAY_MS
      return window.setTimeout(() => poll(attempt + 1), wait)
    }
  } catch {
    // Network blip: keep trying.
  }
  if (attempt + 1 >= MAX_ATTEMPTS) return fail('Your payment went through, but the key is taking longer than usual.')
  window.setTimeout(() => poll(attempt + 1), DELAY_MS)
}

function fail(message) {
  status.textContent = message
  errorNote.hidden = false
}

setupCopy()
if (!sessionId) {
  fail('This page needs the link Stripe sent you after payment.')
} else {
  poll(0)
}
