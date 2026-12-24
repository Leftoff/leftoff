import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const rootDir = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: 'site',
  base: '/',
  server: {
    host: '127.0.0.1',
    port: 47321,
    strictPort: true,
  },
  build: {
    outDir: '../dist-site',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(rootDir, 'site/index.html'),
        thanks: resolve(rootDir, 'site/thanks.html'),
        thanksPro: resolve(rootDir, 'site/thanks-pro/index.html'),
        teamWelcome: resolve(rootDir, 'site/team/welcome/index.html'),
        faq: resolve(rootDir, 'site/faq/index.html'),
        install: resolve(rootDir, 'site/install/index.html'),
        guides: resolve(rootDir, 'site/guides/index.html'),
        guide1: resolve(rootDir, 'site/guides/claude-code-remember-context-between-sessions/index.html'),
        guide2: resolve(rootDir, 'site/guides/cursor-keeps-losing-context-project-memory/index.html'),
        guide3: resolve(rootDir, 'site/guides/claude-md-vs-cursor-rules-vs-handoff-file/index.html'),
        guide4: resolve(rootDir, 'site/guides/claude-code-compaction-keep-your-place/index.html'),
        guide5: resolve(rootDir, 'site/guides/cursor-memories-removed-what-to-use-instead/index.html'),
        guide6: resolve(rootDir, 'site/guides/claude-code-memory-md-200-line-limit/index.html'),
        guide7: resolve(rootDir, 'site/guides/mcp-memory-server/index.html'),
        guide8: resolve(rootDir, 'site/guides/claude-mem-import/index.html'),
        guide9: resolve(rootDir, 'site/guides/claude-mem-alternatives/index.html'),
        guide10: resolve(rootDir, 'site/guides/claude-md-examples/index.html'),
        guide11: resolve(rootDir, 'site/guides/claude-code-sessions/index.html'),
        compareClaudeMd: resolve(rootDir, 'site/compare/claude-md/index.html'),
        compareClaudeMem: resolve(rootDir, 'site/compare/claude-mem/index.html'),
        compareCursorRules: resolve(rootDir, 'site/compare/cursor-rules/index.html'),
        compareMemory: resolve(rootDir, 'site/compare/memory/index.html'),
        hooks: resolve(rootDir, 'site/hooks/index.html'),
        hook1: resolve(rootDir, 'site/hooks/save-where-you-left-off/index.html'),
        hook2: resolve(rootDir, 'site/hooks/git-context-on-session-start/index.html'),
        hook3: resolve(rootDir, 'site/hooks/block-rm-rf/index.html'),
        hook4: resolve(rootDir, 'site/hooks/protect-env-files/index.html'),
        hook5: resolve(rootDir, 'site/hooks/run-tests-on-stop/index.html'),
        hook6: resolve(rootDir, 'site/hooks/format-on-edit-prettier/index.html'),
        hook7: resolve(rootDir, 'site/hooks/desktop-notifications/index.html'),
        hook8: resolve(rootDir, 'site/hooks/log-session-end/index.html'),
        hook9: resolve(rootDir, 'site/hooks/claude-code-stop-hooks/index.html'),
        notFound: resolve(rootDir, 'site/404.html'),
        privacy: resolve(rootDir, 'site/privacy/index.html'),
        terms: resolve(rootDir, 'site/terms/index.html'),
      },
    },
  },
})
