import { getAttribution, referenceId } from './attribution.js'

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
        await copyText(node.textContent.trim().replace(/^\$\s+/, ''))
        const status = button.closest('[data-install-tabs]')?.querySelector('.copy-status')
        if (status) status.textContent = 'Copied to clipboard'
        button.textContent = 'Copied'
      } catch {
        button.textContent = 'Copy failed'
      }
      window.setTimeout(() => {
        const status = button.closest('[data-install-tabs]')?.querySelector('.copy-status')
        if (status) status.textContent = ''
        button.textContent = original
      }, 1600)
    })
  }
}

function showSuccess(form) {
  const row = form.querySelector('.row')
  if (row) row.hidden = true
  const label = form.querySelector('label[for="email"]')
  if (label) label.textContent = 'You are on the list'
  const note = form.querySelector('[data-note]')
  if (note) note.textContent = "Thanks. We'll email you when new Pro features ship."
  form.dataset.sent = 'true'
}

function setupWaitlist() {
  const form = document.querySelector('#waitlist')
  if (!form) return
  const input = form.querySelector('#email')
  const note = form.querySelector('[data-note]')

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const email = input.value.trim()
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    if (!valid) {
      input.setAttribute('aria-invalid', 'true')
      note.textContent = 'Enter a full email address.'
      input.focus()
      return
    }
    input.removeAttribute('aria-invalid')
    note.textContent = 'Sending…'
    const body = new URLSearchParams(new FormData(form))
    try {
      const response = await fetch('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      })
      if (!response.ok) throw new Error(String(response.status))
      showSuccess(form)
    } catch {
      note.textContent = 'Could not send that. Try again in a moment.'
    }
  })
}

setupCopy()
setupWaitlist()

function setupDemo() {
  const video = document.querySelector('[data-demo-video]')
  const play = document.querySelector('[data-demo-play]')
  if (!video) return

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const syncButton = () => {
    if (play) play.hidden = !video.paused
  }
  const tryPlay = () => video.play().then(syncButton).catch(syncButton)

  video.addEventListener('click', () => {
    if (video.paused) tryPlay()
    else {
      video.pause()
      syncButton()
    }
  })
  if (play) {
    play.addEventListener('click', (event) => {
      event.stopPropagation()
      tryPlay()
    })
  }
  video.addEventListener('play', syncButton)
  video.addEventListener('pause', syncButton)

  if (reduceMotion) {
    video.pause()
    syncButton()
    return
  }

  video.muted = true
  tryPlay()
}

setupDemo()
setupExplainer()
setupTerminal()

function setupTerminal() {
  const root = document.querySelector('[data-session-terminal]')
  const live = document.querySelector('[data-terminal-live]')
  if (!root || !live) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const lines = [
    { kind: 'cmd', text: 'npx leftoff-ai init' },
    { kind: 'out', text: 'created  .handoff/' },
    { kind: 'out', text: 'created  .handoff/NEXT.md' },
    { kind: 'out', text: 'created  .handoff/BRIEF.md' },
    { kind: 'out', text: 'created  .handoff/DECISIONS.md' },
    { kind: 'out', text: 'created  .handoff/SESSIONS.md' },
    { kind: 'gap' },
    { kind: 'cmd', text: 'claude' },
    { kind: 'ok', text: 'Loaded .handoff/NEXT.md — resuming: …' },
  ]

  root.classList.add('is-live')
  const caret = document.createElement('span')
  caret.className = 'caret'
  let index = 0
  let char = 0

  const paint = (done) => {
    live.replaceChildren()
    for (let i = 0; i < index; i += 1) appendLine(live, lines[i], lines[i].text)
    if (!done && lines[index] && lines[index].kind !== 'gap') {
      appendLine(live, lines[index], lines[index].text.slice(0, char), caret)
    } else if (!done) {
      live.append(caret)
    }
  }

  const step = () => {
    if (index >= lines.length) {
      paint(true)
      return
    }
    const line = lines[index]
    if (line.kind === 'gap') {
      index += 1
      char = 0
      paint(false)
      window.setTimeout(step, 280)
      return
    }
    if (line.kind === 'cmd') {
      char += 1
      paint(false)
      if (char >= line.text.length) {
        index += 1
        char = 0
        window.setTimeout(step, 220)
      } else {
        window.setTimeout(step, 28)
      }
      return
    }
    char = line.text.length
    paint(false)
    index += 1
    char = 0
    window.setTimeout(step, 90)
  }

  paint(false)
  window.setTimeout(step, 360)
}

setupFoundingSpots()
setupTeam()

function setupFoundingSpots() {
  const SHOW_LIVE_COUNT_AT = 20
  const node = document.getElementById('founding-spots')
  const closed = document.getElementById('founding-closed')
  const buy = document.querySelector('#pro .buy-card:not(.buy-card-monthly) .buy')
  if (!node) return
  fetch('/api/pro/spots', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (!body?.enabled || body.sold == null) return
      if (body.closed) {
        node.textContent = `${body.sold} of ${body.limit} Founding Member spots are taken.`
        if (closed) closed.hidden = false
        if (buy) buy.hidden = true
        return
      }
      if (body.remaining <= SHOW_LIVE_COUNT_AT) {
        node.textContent = `Only ${body.remaining} of ${body.limit} Founding Member spots left.`
      }
    })
    .catch(() => {})
}

function clampSeats(value, fallback = 3) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(500, n))
}

function teamTotalText(seats, interval, rates) {
  if (interval === 'year') {
    const total = seats * rates.yearlyPerSeat
    return `${seats} seat${seats === 1 ? '' : 's'}: $${total}/year ($${rates.yearlyMonthly}/seat/mo)`
  }
  const total = seats * rates.monthly
  return `${seats} seat${seats === 1 ? '' : 's'}: $${total}/month`
}

async function startTeamCheckout({ interval, seats, button, note }) {
  if (button) button.disabled = true
  if (note) {
    note.hidden = true
    note.textContent = ''
  }
  try {
    const response = await fetch('/api/team?op=checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        interval: interval === 'year' ? 'year' : 'month',
        seats: clampSeats(seats, 1),
        attribution: getAttribution(),
        reference: referenceId(),
      }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload.url) throw new Error(payload.error || 'checkout')
    // Only ever follow a Stripe checkout address.
    if (!/^https:\/\/checkout\.stripe\.com\//.test(String(payload.url))) throw new Error('checkout')
    window.location.assign(payload.url)
  } catch {
    if (note) {
      note.hidden = false
      note.textContent = 'Team checkout could not start. Try again, or email support@leftoffai.com.'
    }
    if (button) button.disabled = false
  }
}

function bindTeamWidget(root, rates) {
  const state = { interval: 'month', seats: clampSeats(root.querySelector('[data-team-seats]')?.value, 3) }
  const price = root.querySelector('[data-team-price]')
  const priceNote = root.querySelector('[data-team-note]')
  const total = root.querySelector('[data-team-total]')
  const seatsInput = root.querySelector('[data-team-seats]')
  const start = root.querySelector('[data-team-start]')
  const note = root.querySelector('[data-team-checkout-note]')

  const paint = () => {
    if (seatsInput && document.activeElement !== seatsInput) seatsInput.value = String(state.seats)
    if (price) price.textContent = state.interval === 'year' ? `$${rates.yearlyMonthly}` : `$${rates.monthly}`
    if (priceNote) {
      priceNote.textContent = state.interval === 'year'
        ? `per seat / month, billed yearly ($${rates.yearlyPerSeat})`
        : 'per seat / month'
    }
    if (total) total.textContent = teamTotalText(state.seats, state.interval, rates)
    for (const button of root.querySelectorAll('[data-team-interval]')) {
      button.setAttribute('aria-pressed', button.dataset.teamInterval === state.interval ? 'true' : 'false')
    }
  }

  for (const button of root.querySelectorAll('[data-team-interval]')) {
    button.addEventListener('click', () => {
      state.interval = button.dataset.teamInterval === 'year' ? 'year' : 'month'
      paint()
    })
  }
  for (const button of root.querySelectorAll('[data-team-step]')) {
    button.addEventListener('click', () => {
      state.seats = clampSeats(state.seats + Number(button.dataset.teamStep))
      paint()
    })
  }
  if (seatsInput) {
    const commit = () => {
      state.seats = clampSeats(seatsInput.value, state.seats)
      paint()
    }
    seatsInput.addEventListener('change', commit)
    seatsInput.addEventListener('input', () => {
      if (seatsInput.value === '') return
      state.seats = clampSeats(seatsInput.value, state.seats)
      if (total) total.textContent = teamTotalText(state.seats, state.interval, rates)
    })
    seatsInput.addEventListener('blur', commit)
  }
  if (start) {
    start.addEventListener('click', () => startTeamCheckout({
      interval: state.interval,
      seats: state.seats,
      button: start,
      note,
    }))
  }
  paint()
  return { start, paint, rates }
}

function setupTeam() {
  const rates = { monthly: 10, yearlyPerSeat: 96, yearlyMonthly: 8 }
  const widgets = [...document.querySelectorAll('[data-team-widget]')].map((root) => bindTeamWidget(root, rates))
  if (!widgets.length) return
  const section = document.getElementById('team')
  const nav = document.querySelector('[data-team-nav]')
  const closedTeam = document.getElementById('founding-closed-team')
  const reveal = document.querySelectorAll('[data-team-reveal], [data-team-strip-link]')

  fetch('/api/team?op=config', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (!body?.enabled) return
      if (Number.isFinite(Number(body.monthly))) rates.monthly = Number(body.monthly)
      if (Number.isFinite(Number(body.yearlyPerSeat))) rates.yearlyPerSeat = Number(body.yearlyPerSeat)
      if (Number.isFinite(Number(body.yearlyMonthly))) rates.yearlyMonthly = Number(body.yearlyMonthly)
      for (const widget of widgets) widget.paint()
      if (section) section.hidden = false
      if (nav) nav.hidden = false
      for (const link of reveal) link.hidden = false
      if (closedTeam) closedTeam.hidden = false
      for (const widget of widgets) {
        if (widget.start) widget.start.hidden = false
      }
      for (const note of document.querySelectorAll('[data-team-checkout-note]')) {
        if (note.textContent.trim() === 'Team checkout is not open yet.') {
          note.hidden = true
          note.textContent = ''
        }
      }
    })
    .catch(() => {})
}

function appendLine(parent, line, text, caret) {
  const row = document.createElement('span')
  row.className = 'term-line'
  if (line.kind === 'cmd') {
    const prompt = document.createElement('span')
    prompt.className = 'prompt'
    prompt.textContent = '$ '
    row.append(prompt, text)
  } else if (line.kind === 'ok') {
    const mark = document.createElement('span')
    mark.className = 'ok'
    mark.textContent = text
    row.append(mark)
  } else if (line.kind !== 'gap') {
    const mark = document.createElement('span')
    mark.className = 'dim'
    mark.textContent = text
    row.append(mark)
  }
  if (caret) row.append(caret)
  row.append(document.createElement('br'))
  parent.append(row)
}

function setupInstallTabs() {
  for (const box of document.querySelectorAll('[data-install-tabs]')) {
    const tabs = [...box.querySelectorAll('[role="tab"]')]
    const select = (tab) => {
      for (const t of tabs) {
        const on = t === tab
        t.setAttribute('aria-selected', String(on))
        t.tabIndex = on ? 0 : -1
        document.getElementById(t.dataset.tab).hidden = !on
      }
    }
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(tab))
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
        const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
        select(next); next.focus()
      })
    })
  }
}
setupInstallTabs()


function setupExplainer() {
  const video = document.querySelector('[data-explainer-video]')
  const play = document.querySelector('[data-explainer-play]')
  const replay = document.querySelector('[data-explainer-replay]')
  const sound = document.querySelector('[data-explainer-sound]')
  if (!video) return

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const syncButton = () => {
    if (play) play.hidden = !video.paused
  }
  const syncSound = () => {
    if (!sound) return
    const on = !video.muted
    sound.setAttribute('aria-pressed', on ? 'true' : 'false')
    sound.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on')
    const label = sound.querySelector('[data-explainer-sound-label]')
    if (label) label.textContent = on ? 'Sound on' : 'Tap for sound'
    const mutedIcon = sound.querySelector('.icon-muted')
    const onIcon = sound.querySelector('.icon-on')
    if (mutedIcon) mutedIcon.hidden = on
    if (onIcon) onIcon.hidden = !on
  }
  const tryPlay = () => video.play().then(syncButton).catch(syncButton)

  video.addEventListener('click', () => {
    if (video.paused) tryPlay()
    else {
      video.pause()
      syncButton()
    }
  })
  if (play) {
    play.addEventListener('click', (event) => {
      event.stopPropagation()
      tryPlay()
    })
  }
  if (replay) {
    replay.addEventListener('click', (event) => {
      event.stopPropagation()
      video.currentTime = 0
      tryPlay()
    })
  }
  if (sound) {
    sound.addEventListener('click', (event) => {
      event.stopPropagation()
      if (video.muted) {
        const remaining = video.duration ? video.duration - video.currentTime : 0
        if (remaining && remaining < 6) video.currentTime = 0
        video.muted = false
        tryPlay()
      } else {
        video.muted = true
      }
      syncSound()
    })
  }
  video.addEventListener('play', syncButton)
  video.addEventListener('pause', syncButton)
  video.addEventListener('volumechange', syncSound)
  syncSound()

  if (reduceMotion) {
    video.pause()
    syncButton()
    return
  }

  video.muted = true
  syncSound()
  const maybePlay = (entry) => {
    if (entry.isIntersecting) tryPlay()
    else {
      video.pause()
      syncButton()
    }
  }
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(maybePlay)
    }, { threshold: 0.35 })
    observer.observe(video)
  } else {
    tryPlay()
  }
}
