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
  const buy = document.querySelector('#pro .buy')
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

function setupTeam() {
  const start = document.querySelector('[data-team-start]')
  const note = document.querySelector('[data-team-checkout-note]')
  const price = document.querySelector('[data-team-price]')
  const priceNote = document.querySelector('[data-team-note]')
  const seats = document.getElementById('team-seats')
  const section = document.getElementById('team')
  const nav = document.querySelector('[data-team-nav]')
  const closedTeam = document.getElementById('founding-closed-team')
  const stripLinks = document.querySelectorAll('[data-team-strip-link]')
  if (!start || !price) return
  let interval = 'month'
  const paint = () => {
    if (interval === 'year') {
      price.textContent = '$8'
      if (priceNote) priceNote.textContent = 'per seat / month, billed yearly ($96)'
    } else {
      price.textContent = '$10'
      if (priceNote) priceNote.textContent = 'per seat / month'
    }
  }
  for (const button of document.querySelectorAll('[data-team-interval]')) {
    button.addEventListener('click', () => {
      interval = button.dataset.teamInterval
      for (const other of document.querySelectorAll('[data-team-interval]')) {
        other.setAttribute('aria-pressed', other === button ? 'true' : 'false')
      }
      paint()
    })
  }
  fetch('/api/team?op=config', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (!body?.enabled) return
      if (section) section.hidden = false
      if (nav) nav.hidden = false
      for (const link of stripLinks) link.hidden = false
      if (closedTeam) closedTeam.hidden = false
      if (note) note.hidden = true
      start.hidden = false
    })
    .catch(() => {})
  start.addEventListener('click', async () => {
    start.disabled = true
    try {
      const response = await fetch('/api/team?op=checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ interval, seats: Number(seats?.value) || 1, attribution: getAttribution(), reference: referenceId() }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || !payload.url) throw new Error(payload.error || 'checkout')
      // Only ever follow a Stripe checkout address.
      if (!/^https:\/\/checkout\.stripe\.com\//.test(String(payload.url))) throw new Error('checkout')
      window.location.assign(payload.url)
    } catch {
      if (note) {
        note.hidden = false
        note.textContent = 'Team checkout is not open yet.'
      }
      start.disabled = false
    }
  })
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
