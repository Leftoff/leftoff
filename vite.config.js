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
        faq: resolve(rootDir, 'site/faq/index.html'),
      },
    },
  },
})
