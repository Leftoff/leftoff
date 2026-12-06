// Copy-to-clipboard buttons for pages that do not load main.js (the install page).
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

for (const button of document.querySelectorAll('[data-copy]')) {
  const original = button.textContent
  button.addEventListener('click', async () => {
    const node = document.getElementById(button.dataset.target)
    try {
      await copyText(node.textContent.trim().replace(/^\$\s+/, ''))
      button.textContent = 'Copied'
    } catch {
      button.textContent = 'Copy failed'
    }
    window.setTimeout(() => { button.textContent = original }, 1600)
  })
}
