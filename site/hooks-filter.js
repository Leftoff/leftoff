// Search and filter chips for /hooks/. The list works without this script.
const search = document.getElementById('hook-search')
const cards = [...document.querySelectorAll('.hook-card')]
const count = document.getElementById('hook-count')
const empty = document.getElementById('hook-empty')
const state = { tool: 'all', purpose: 'all' }

function apply() {
  const q = (search ? search.value : '').trim().toLowerCase()
  let shown = 0
  for (const card of cards) {
    const okTool = state.tool === 'all' || card.dataset.tools.split(' ').includes(state.tool)
    const okPurpose = state.purpose === 'all' || card.dataset.purpose.split(' ').includes(state.purpose)
    const okText = !q || card.dataset.search.includes(q)
    const show = okTool && okPurpose && okText
    card.hidden = !show
    if (show) shown += 1
  }
  if (count) count.textContent = shown + ' of ' + cards.length + ' hooks'
  if (empty) empty.hidden = shown !== 0
}

for (const chip of document.querySelectorAll('.chip[data-filter]')) {
  chip.addEventListener('click', () => {
    const group = chip.dataset.filter
    state[group] = chip.dataset.value
    for (const other of document.querySelectorAll('.chip[data-filter="' + group + '"]')) {
      other.setAttribute('aria-pressed', String(other === chip))
    }
    apply()
  })
}

if (search) search.addEventListener('input', apply)
const filters = document.getElementById('hook-filters')
if (filters) filters.hidden = false
