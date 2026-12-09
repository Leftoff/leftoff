// Leftoff plugin hook entry. Same logic as .handoff/hooks/leftoff-hook.mjs, but the
// plugin lives outside the project, so the project root comes from Claude Code
// (CLAUDE_PROJECT_DIR or the hook input's cwd) instead of this file's location.
import { handleHook, projectRoot, readStdin } from './engine.mjs'
import { maybeAutoSync } from './pro.mjs'

const mode = process.argv[2]

if (mode === 'session-start' || mode === 'stop' || mode === 'precompact') {
  readStdin()
    .then(async (input) => {
      // Plugin only: do not read the session transcript. The CLI's own hook still
      // uses it to note test results; here the facts recorded on Stop/PreCompact
      // come from git alone (changed files and commits).
      delete input.transcript_path
      const root = projectRoot(input)
      await maybeAutoSync(root, mode, input)
      const { body } = handleHook(mode, input, { root })
      process.stdout.write(body)
    })
    .catch((error) => {
      process.stderr.write(`leftoff: ${error.message}\n`)
      process.stdout.write('{}\n')
    })
}
