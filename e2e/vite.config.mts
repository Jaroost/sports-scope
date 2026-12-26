import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

// Sert uniquement le harnais de test visuel. `root` = racine du dépôt pour réutiliser son
// node_modules (vue, bootstrap, maplibre…) ; ni vite-plugin-ruby ni Rails ici.
const root = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig({
  root,
  plugins: [vue()],
  optimizeDeps: { entries: ['e2e/harness/index.html'] },
  cacheDir: fileURLToPath(new URL('./.vite-cache', import.meta.url)),
  server: { host: '127.0.0.1', port: 4173, strictPort: true, fs: { allow: [root] } },
})
