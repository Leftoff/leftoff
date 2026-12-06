// First-party channel attribution. Stores utm_source, utm_medium, utm_campaign, the
// referring host, and the landing path in localStorage (no cookies, no third parties),
// then sends them with the waitlist form and as Stripe client_reference_id / metadata.
const KEY = 'leftoff_attribution'
const TTL_MS = 30 * 24 * 60 * 60 * 1000
const FIELDS = ['utm_source', 'utm_medium', 'utm_campaign']

function clean(value, max = 64) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max)
}

function read() {
  try {
    const data = JSON.parse(window.localStorage.getItem(KEY) || 'null')
    if (data && typeof data === 'object' && Date.now() - Number(data.ts) < TTL_MS) return data
  } catch {
    // Storage blocked or corrupt: treat as empty.
  }
  return null
}

function write(data) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(data))
  } catch {
    // Private mode or blocked storage: attribution is best effort.
  }
}

export function captureAttribution() {
  const stored = read()
  try {
    const params = new URLSearchParams(window.location.search)
    const next = { ts: Date.now() }
    let hasUtm = false
    for (const field of FIELDS) {
      const value = clean(params.get(field))
      if (value) {
        next[field] = value
        hasUtm = true
      }
    }
    let referrer = ''
    try {
      const host = document.referrer ? new URL(document.referrer).hostname : ''
      if (host && host !== window.location.hostname) referrer = clean(host.replace(/^www\./, ''), 100)
    } catch {
      referrer = ''
    }
    // New campaign link wins. Otherwise the first visit in the window is kept.
    if (hasUtm || !stored) {
      next.referrer = referrer
      next.landing = clean(window.location.pathname.replace(/^\/|\/$/g, '').replace(/\//g, '_') || 'home', 80)
      write(next)
      return next
    }
  } catch {
    // Fall through to whatever was stored.
  }
  return stored
}

export function getAttribution() {
  return read() || {}
}

// Payment Link ids allow letters, digits, dash and underscore, 200 characters at most.
export function referenceId(data = getAttribution()) {
  const parts = []
  for (const field of FIELDS) if (data[field]) parts.push(`${field}-${data[field]}`)
  if (data.referrer) parts.push(`ref-${data.referrer}`)
  if (data.landing) parts.push(`lp-${data.landing}`)
  return parts.join('__').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 190)
}

function apply() {
  const data = getAttribution()
  for (const form of document.querySelectorAll('form[data-attribution]')) {
    for (const name of [...FIELDS, 'referrer', 'landing_page']) {
      const input = form.querySelector(`input[name="${name}"]`)
      if (input) input.value = (name === 'landing_page' ? data.landing : data[name]) || ''
    }
  }
  const id = referenceId(data)
  if (!id) return
  for (const link of document.querySelectorAll('a[href^="https://buy.stripe.com/"]')) {
    try {
      const url = new URL(link.href)
      url.searchParams.set('client_reference_id', id)
      link.href = url.toString()
    } catch {
      // Leave the link as it is.
    }
  }
}

captureAttribution()
apply()
