#!/usr/bin/env node
// Local self-check for the directory edition of the Claude Code plugin
// (plugins/leftoff-directory). It mirrors the content rules the claude.ai plugin
// directory applies to organizations that are not Verified: markdown/text/json/yaml/images
// only, no hooks, no MCP servers, no scripts, no package launchers, no credentials.
// It lives outside the plugin folder on purpose. Usage:
//   node scripts/check-directory-plugin.mjs [plugin-dir]
// Exit code 0 when clean, 1 when a rule is broken.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOWED_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico'])
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico'])
// Extensionless files the directory accepts.
export const ALLOWED_BARE_NAMES = new Set(['license', 'licence', '.gitignore'])
export const MAX_NON_IMAGE_BYTES = 500 * 1024

// Fields Claude Code reads from plugin.json, minus every field that adds code or credentials
// (hooks, mcpServers, lspServers, monitors, channels, userConfig, outputStyles, workflows,
// experimental, types) and minus "network", which the directory rejects. Plus the listing-only
// fields and the free-form keys the directory allows.
export const ALLOWED_MANIFEST_KEYS = new Set([
  '$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license',
  'keywords', 'metadata', 'icon', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'termsOfServiceUrl',
  'defaultEnabled', 'engines', 'dependencies', 'skills', 'commands', 'agents',
  'categories', 'tags', 'contributors', '_comment', '$comment',
])
export const CODE_MANIFEST_KEYS = ['hooks', 'mcpServers', 'lspServers', 'monitors', 'channels', 'userConfig', 'outputStyles', 'workflows', 'experimental', 'types', 'network']

const FORBIDDEN_NAMES = [
  /^claude\.md$/i, /^agents\.md$/i,
  /^package\.json$/i, /^package-lock\.json$/i, /^npm-shrinkwrap\.json$/i, /^yarn\.lock$/i, /^pnpm-lock\.yaml$/i, /^bun\.lockb?$/i,
  /^requirements.*\.txt$/i, /^pyproject\.toml$/i, /^pipfile(\.lock)?$/i, /^poetry\.lock$/i, /^uv\.lock$/i, /^setup\.py$/i,
  /^gemfile(\.lock)?$/i, /^cargo\.(toml|lock)$/i, /^go\.(mod|sum)$/i, /^composer\.(json|lock)$/i,
  /^\.npmrc$/i, /^bunfig\.toml$/i, /^uv\.toml$/i, /^\.nvmrc$/i,
  /^\.mcp\.json$/i, /^\.lsp\.json$/i,
]
const FORBIDDEN_DIRS = new Set(['hooks', 'scripts', 'bin', 'runtime', 'monitors', 'workflows', 'themes', 'output-styles', 'node_modules', '.claude', '.git'])
const LAUNCHERS = /\b(npx|uvx|pipx|bunx|bun|pnpx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec|uv\s+run)\b/i
const SHELL_INLINE = /^(?:sudo\s+|\$\s+)?(?:node|python3?|bash|sh|zsh|git|curl|wget|cd|ls|cat|rm|mv|cp|chmod|echo|make|pip3?|npm|yarn|pnpm|deno|ruby|perl)\s/
const CODE_LINE = /^\s*(?:import\s.+\sfrom\s|import\s+['"]|export\s+(?:default|const|function|async|class)\b|const\s+\w+\s*=|let\s+\w+\s*=|var\s+\w+\s*=|function\s+\w+\s*\(|async\s+function\b|def\s+\w+\s*\(|class\s+\w+[\s:({]|#include\b|package\s+\w+;?$|\$\s+\S|sudo\s|curl\s|wget\s)/

function walk(dir, base = dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, base))
    else out.push({ full, rel: path.relative(base, full).split(path.sep).join('/'), symlink: entry.isSymbolicLink() })
  }
  return out
}

function stripFences(text) {
  // Returns the lines outside fenced code blocks, with line numbers.
  const lines = text.split(/\r?\n/)
  const outside = []
  let fence = null
  lines.forEach((line, index) => {
    const m = line.match(/^\s*(\x60{3,}|~{3,})/)
    if (m) {
      if (!fence) fence = m[1][0]
      else if (m[1][0] === fence) fence = null
      return
    }
    if (!fence) outside.push({ line, number: index + 1 })
  })
  return outside
}

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  return m ? m[1] : ''
}

export function checkPlugin(dir) {
  const problems = []
  const add = (file, message) => problems.push({ file, message })
  if (!fs.existsSync(dir)) return [{ file: dir, message: 'plugin folder does not exist' }]
  const files = walk(dir)
  let nonImageBytes = 0

  for (const { full, rel, symlink } of files) {
    const name = path.basename(rel)
    const ext = path.extname(name).toLowerCase()
    const segments = rel.split('/')
    if (symlink) add(rel, 'symbolic links are not allowed')
    for (const segment of segments.slice(0, -1)) {
      if (FORBIDDEN_DIRS.has(segment)) add(rel, 'folder "' + segment + '/" is not allowed in the directory edition')
    }
    if (FORBIDDEN_NAMES.some((pattern) => pattern.test(name))) add(rel, 'file name is not allowed (package manager, instructions or server file)')
    if (/^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name) || segments.includes('__MACOSX')) add(rel, 'system file')
    const bare = ALLOWED_BARE_NAMES.has(name.toLowerCase())
    if (!ext && !bare) add(rel, 'file has no extension and is not LICENSE or .gitignore')
    else if (ext && !ALLOWED_EXTENSIONS.has(ext)) add(rel, 'extension ' + ext + ' is not allowed (markdown, text, JSON, YAML and images only)')

    const buffer = fs.readFileSync(full)
    if (!IMAGE_EXTENSIONS.has(ext)) nonImageBytes += buffer.length
    if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) add(rel, 'starts with #!')
    if (IMAGE_EXTENSIONS.has(ext)) continue
    if (buffer.includes(0)) add(rel, 'contains a NUL byte')
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } catch {
      add(rel, 'is not valid UTF-8')
      continue
    }

    if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
      text.split(/\r?\n/).forEach((line, index) => {
        if (/(^|[^\x60])@/.test(line)) add(rel + ':' + (index + 1), 'unescaped @ (put a backtick before each @)')
        const launcher = line.match(LAUNCHERS)
        if (launcher) add(rel + ':' + (index + 1), 'names a package launcher (' + launcher[1] + '); point to the install page instead')
      })
      for (const { line, number } of stripFences(text)) {
        if (CODE_LINE.test(line)) add(rel + ':' + number, 'code line outside a fenced block')
        if (/^\s*!/.test(line)) add(rel + ':' + number, 'line starts with ! (shell line)')
        for (const span of line.matchAll(/\x60([^\x60]+)\x60/g)) {
          if (SHELL_INLINE.test(span[1])) add(rel + ':' + number, 'inline code looks like a shell command: ' + span[1])
        }
      }
      if (/^(commands|agents)\//.test(rel) && ext === '.md') {
        const fm = frontmatter(text)
        for (const key of ['hooks', 'mcpServers', 'allowed-tools', 'allowedTools', 'tools', 'disallowed-tools']) {
          if (new RegExp('^' + key + '\\s*:', 'm').test(fm)) add(rel, 'frontmatter key "' + key + '" is not allowed in commands or agents')
        }
      }
    }
  }

  if (nonImageBytes >= MAX_NON_IMAGE_BYTES) add('.', 'non-image files total ' + nonImageBytes + ' bytes; the limit is under ' + MAX_NON_IMAGE_BYTES)

  const dotClaudePlugin = files.filter((f) => f.rel.startsWith('.claude-plugin/'))
  for (const f of dotClaudePlugin) {
    const name = path.basename(f.rel).toLowerCase()
    const ext = path.extname(name)
    if (!(name === 'plugin.json' || name === 'marketplace.json' || IMAGE_EXTENSIONS.has(ext))) add(f.rel, '.claude-plugin/ may contain only plugin.json, marketplace.json and images')
  }

  const manifestFile = path.join(dir, '.claude-plugin', 'plugin.json')
  let manifest = null
  if (!fs.existsSync(manifestFile)) add('.claude-plugin/plugin.json', 'missing')
  else {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    } catch (error) {
      add('.claude-plugin/plugin.json', 'invalid JSON: ' + error.message)
    }
  }
  if (manifest) {
    for (const key of Object.keys(manifest)) {
      if (CODE_MANIFEST_KEYS.includes(key)) add('.claude-plugin/plugin.json', 'field "' + key + '" is not allowed (code, credentials or hosts)')
      else if (!ALLOWED_MANIFEST_KEYS.has(key)) add('.claude-plugin/plugin.json', 'field "' + key + '" is outside the allowed list')
    }
    if (typeof manifest.name !== 'string' || !/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(manifest.name)) add('.claude-plugin/plugin.json', 'name must be lowercase letters, digits and hyphens')
    for (const key of ['description', 'version', 'author']) if (!manifest[key]) add('.claude-plugin/plugin.json', 'missing ' + key)
    for (const key of ['homepage', 'repository', 'supportUrl', 'documentationUrl', 'privacyPolicyUrl', 'termsOfServiceUrl']) {
      if (manifest[key] != null && !/^https:\/\/\S+$/.test(String(manifest[key]))) add('.claude-plugin/plugin.json', key + ' must be an https:// URL')
    }
    if (manifest.icon) {
      const icon = path.resolve(dir, String(manifest.icon))
      if (!icon.startsWith(path.resolve(dir)) || !fs.existsSync(icon)) add('.claude-plugin/plugin.json', 'icon points at a missing file or outside the plugin')
    } else add('.claude-plugin/plugin.json', 'missing icon')
    if (!manifest.license && !files.some((f) => /^licen[sc]e/i.test(f.rel))) add('.', 'no license')
  }

  const readme = files.find((f) => /^readme(\.md)?$/i.test(f.rel))
  if (!readme) add('README.md', 'missing')
  else {
    const prose = stripFences(fs.readFileSync(readme.full, 'utf8')).map((l) => l.line).join(' ')
    const words = prose.split(/\s+/).filter(Boolean).length
    if (words < 40) add(readme.rel, 'README has only ' + words + ' words outside code blocks; at least 40 are needed')
  }
  if (!files.some((f) => /^licen[sc]e/i.test(f.rel)) && !manifest?.license) add('LICENSE', 'missing')
  return problems
}

const here = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === here) {
  const repo = path.resolve(path.dirname(here), '..')
  const dir = path.resolve(process.argv[2] || path.join(repo, 'plugins', 'leftoff-directory'))
  const problems = checkPlugin(dir)
  if (problems.length) {
    for (const p of problems) console.error(p.file + ': ' + p.message)
    console.error('\n' + problems.length + ' problem' + (problems.length === 1 ? '' : 's') + ' in ' + path.relative(process.cwd(), dir))
    process.exit(1)
  }
  console.log('directory plugin check passed: ' + path.relative(process.cwd(), dir))
}
