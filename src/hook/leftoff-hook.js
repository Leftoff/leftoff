// LEFTOFF_MANAGED — rewritten by `npx leftoff-ai init`. Limits live in .handoff/config.json.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleHook, readStdin } from './engine.js'
import { maybeAutoSync } from './pro.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mode = process.argv[2]

if (mode === 'session-start' || mode === 'stop' || mode === 'precompact') {
  readStdin()
    .then(async (input) => {
      await maybeAutoSync(root, mode, input)
      const host = ['codex', 'devin'].includes(process.argv[3]) ? process.argv[3] : undefined
      const { body } = handleHook(mode, input, { root, host })
      process.stdout.write(body)
    })
    .catch((error) => {
      process.stderr.write(`leftoff: ${error.message}\n`)
      process.stdout.write('{}\n')
    })
}
