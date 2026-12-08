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

// ---- Home page: hero terminal demo and scroll reveals ----
document.documentElement.classList.add('js')
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

const SCENES = [
  {
    title: '~/api-server',
    lines: [
      { k: 'cmd', t: 'leftoff init' },
      { k: 'dim', t: 'Created' },
      { k: 'dim', t: '  .handoff/BRIEF.md' },
      { k: 'dim', t: '  .handoff/DECISIONS.md' },
      { k: 'dim', t: '  .handoff/SESSIONS.md' },
      { k: 'dim', t: '  .handoff/NEXT.md' },
      { k: 'dim', t: '  …' },
      { k: 'gap' },
      { k: 'ok', t: 'Commit the .handoff markdown.' },
    ],
  },
  {
    title: 'end of session',
    lines: [
      { k: 'cmd', t: 'leftoff save --did "Auth middleware" \\' },
      { k: 'cmd2', t: '    --next "Add refresh tokens" \\' },
      { k: 'cmd2', t: '    --decision "Use JWT for access tokens" \\' },
      { k: 'cmd2', t: '    --why "Stateless, no session store"' },
      { k: 'dim', t: 'saved .handoff/SESSIONS.md' },
      { k: 'dim', t: 'saved .handoff/DECISIONS.md' },
      { k: 'dim', t: 'updated .handoff/NEXT.md' },
      { k: 'gap' },
      { k: 'dim', t: '# the agent does this itself through hooks or MCP' },
    ],
  },
  {
    title: 'next day, new session, any tool',
    lines: [
      { k: 'dim', t: 'Loading project memory…' },
      { k: 'ok', t: 'Project memory from .handoff' },
      { k: 'gap' },
      { k: 'cy', p: 'Now:', t: ' Add refresh tokens' },
      { k: 'cy', p: 'Decision:', t: ' Use JWT for access tokens' },
      { k: 'cy', p: 'Why:', t: ' Stateless, no session store' },
    ],
  },
]

function renderLine(parent, line, text, caret) {
  const row = document.createElement('span')
  if (line.k === 'cmd' || line.k === 'cmd2') {
    if (line.k === 'cmd') {
      const prompt = document.createElement('span')
      prompt.className = 'prompt'
      prompt.textContent = '$ '
      row.append(prompt)
    }
    row.append(text)
  } else if (line.k === 'cy') {
    const key = document.createElement('span')
    key.className = 'cy'
    key.textContent = line.p
    row.append(key, text)
  } else if (line.k !== 'gap') {
    const mark = document.createElement('span')
    mark.className = line.k
    mark.textContent = text
    row.append(mark)
  }
  if (caret) row.append(caret)
  row.append('\n')
  parent.append(row)
}

function setupHeroDemo() {
  const root = document.querySelector('[data-demo]')
  const live = document.querySelector('[data-demo-live]')
  if (!root || !live) return
  if (reduceMotion) return
  const steps = [...root.querySelectorAll('[data-step]')]
  const title = root.querySelector('[data-demo-title]')
  const foot = root.querySelector('[data-demo-foot]')
  const replay = root.querySelector('[data-demo-replay]')
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))
  const caret = document.createElement('span')
  caret.className = 'caret'
  let run = 0

  async function play() {
    const mine = ++run
    root.classList.add('is-live')
    foot.hidden = true
    for (let s = 0; s < SCENES.length; s += 1) {
      const scene = SCENES[s]
      if (title) title.textContent = scene.title
      steps.forEach((el, i) => {
        el.classList.toggle('on', i === s)
        el.classList.toggle('done', i < s)
      })
      live.replaceChildren()
      for (const line of scene.lines) {
        if (mine !== run) return
        if (line.k === 'gap') {
          live.append('\n')
          await wait(240)
          continue
        }
        if (line.k === 'cmd' || line.k === 'cmd2') {
          const row = document.createElement('span')
          live.append(row)
          if (line.k === 'cmd') {
            const prompt = document.createElement('span')
            prompt.className = 'prompt'
            prompt.textContent = '$ '
            row.append(prompt)
          }
          const textNode = document.createTextNode('')
          row.append(textNode, caret)
          for (let c = 1; c <= line.t.length; c += 1) {
            if (mine !== run) return
            textNode.data = line.t.slice(0, c)
            await wait(line.k === 'cmd2' ? 9 : 16)
          }
          caret.remove()
          row.append('\n')
          await wait(280)
        } else {
          renderLine(live, line, line.t || '')
          await wait(line.k === 'dim' ? 90 : 160)
        }
      }
      live.append(caret)
      await wait(scene.hold || 1700)
      caret.remove()
    }
    if (mine !== run) return
    steps.forEach((el) => { el.classList.remove('on'); el.classList.add('done') })
    live.append(caret)
    foot.hidden = false
  }

  replay?.addEventListener('click', () => { play() })
  // Start once the demo is on screen, so the first scene is seen from the beginning.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); play() }
    }, { threshold: 0.4 })
    io.observe(root)
  } else {
    play()
  }
}

function setupReveal() {
  const nodes = [...document.querySelectorAll('.reveal')]
  if (!nodes.length) return
  if (reduceMotion || !('IntersectionObserver' in window)) {
    nodes.forEach((n) => n.classList.add('in'))
    return
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('in')
        io.unobserve(entry.target)
      }
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 })
  nodes.forEach((n) => io.observe(n))
}

setupHeroDemo()
setupReveal()
