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
      window.setTimeout(() => {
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
