// Which agent tools are in use here. Only reads paths; never writes or runs anything.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function exists(file) {
  try {
    return fs.existsSync(file)
  } catch {
    return false
  }
}

function onPath(name, env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  return dirs.some((dir) => exts.some((ext) => exists(path.join(dir, name + ext))))
}

// LEFTOFF_DETECT=project limits detection to files in the repo (used by tests and CI).
function projectOnly(env) {
  return env.LEFTOFF_DETECT === 'project'
}

function homeOf(env) {
  return env.HOME || env.USERPROFILE || os.homedir()
}

// Codex: a project .codex folder, a Codex home folder, or the codex command.
export function detectCodex(root, env = process.env) {
  const home = homeOf(env)
  const codexHome = env.CODEX_HOME || path.join(home, '.codex')
  if (exists(path.join(root, '.codex'))) return { found: true, why: '.codex in this repo' }
  if (projectOnly(env)) return { found: false, why: '' }
  if (exists(codexHome)) return { found: true, why: env.CODEX_HOME ? '$CODEX_HOME' : '~/.codex' }
  if (onPath('codex', env)) return { found: true, why: 'codex on PATH' }
  return { found: false, why: '' }
}

// Windsurf was renamed Devin Desktop in 2026. Devin Desktop and Devin CLI read .devin/;
// older Windsurf builds keep their settings in ~/.codeium/windsurf.
export function detectWindsurf(root, env = process.env) {
  const home = homeOf(env)
  const project = ['.windsurf', '.windsurfrules', '.devin'].find((name) => exists(path.join(root, name)))
  if (project) return { found: true, why: project + ' in this repo', legacy: windsurfLegacy(env) }
  if (projectOnly(env)) return { found: false, why: '', legacy: false }
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const homes = [
    [path.join(config, 'devin'), '~/.config/devin'],
    [path.join(home, '.devin'), '~/.devin'],
    [path.join(home, '.codeium', 'windsurf'), '~/.codeium/windsurf'],
  ]
  if (env.APPDATA) homes.unshift([path.join(env.APPDATA, 'devin'), '%APPDATA%\\devin'])
  const hit = homes.find(([dir]) => exists(dir))
  if (hit) return { found: true, why: hit[1], legacy: windsurfLegacy(env) }
  for (const name of ['windsurf', 'devin']) {
    if (onPath(name, env)) return { found: true, why: name + ' on PATH', legacy: windsurfLegacy(env) }
  }
  return { found: false, why: '', legacy: false }
}

// True when only the pre-rename Windsurf settings folder is present.
export function windsurfLegacy(env = process.env) {
  if (projectOnly(env)) return false
  const home = homeOf(env)
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const devin = exists(path.join(config, 'devin')) || exists(path.join(home, '.devin')) || Boolean(env.APPDATA && exists(path.join(env.APPDATA, 'devin')))
  return !devin && exists(path.join(home, '.codeium', 'windsurf'))
}
