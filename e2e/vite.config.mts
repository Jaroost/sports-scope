import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

// Sert uniquement le harnais de test visuel. `root` = racine du dépôt pour réutiliser son
// node_modules (vue, bootstrap, maplibre…) ; ni vite-plugin-ruby ni Rails ici.
const root = fileURLToPath(new URL('..', import.meta.url))

type Tree = { [k: string]: unknown }
const merge = (a: Tree, b: Tree): Tree => {
  for (const [k, v] of Object.entries(b)) {
    a[k] = v && typeof v === 'object' && a[k] && typeof a[k] === 'object' ? merge(a[k] as Tree, v as Tree) : v
  }
  return a
}

// Les JSON de traduction (app/javascript/locales) sont générés par Rails au boot : périmés
// dès que les YAML changent sans redémarrage. Le harnais les reconstruit donc depuis
// config/locales/*.yml (fusionnés par-dessus l'export existant, qui apporte les clés des gems).
const freshLocales = () => ({
  name: 'fresh-locales',
  enforce: 'pre' as const,
  // Id virtuel en `.js` : le plugin JSON de Vite reparse sinon notre module comme du JSON.
  resolveId(source: string) {
    const m = source.split('?')[0].match(/locales\/(fr|en)\.json$/)
    return m ? `\0fresh-locales-${m[1]}.js` : null
  },
  load(id: string) {
    const m = id.match(/^\0fresh-locales-(fr|en)\.js$/)
    if (!m) return null
    let base: Tree = {}
    try { base = JSON.parse(readFileSync(`${root}app/javascript/locales/${m[1]}.json`, 'utf8')) } catch { /* pas encore exporté */ }
    const yml = parse(readFileSync(`${root}config/locales/${m[1]}.yml`, 'utf8')) as Tree
    return `export default ${JSON.stringify(merge(base, yml))}`
  },
})

export default defineConfig({
  root,
  plugins: [freshLocales(), vue()],
  optimizeDeps: { entries: ['e2e/harness/index.html'] },
  cacheDir: fileURLToPath(new URL('./.vite-cache', import.meta.url)),
  // Les tests passent par un build + `vite preview` : une page charge quelques fichiers au lieu des
  // centaines de modules du serveur de dev. `server` reste pour mettre au point le harnais à la main.
  build: {
    outDir: fileURLToPath(new URL('./.vite-dist', import.meta.url)),
    emptyOutDir: true,
    copyPublicDir: false,
    // Inutiles ici, et coûteux à produire à chaque lancement.
    minify: false,
    reportCompressedSize: false,
    rollupOptions: { input: `${root}e2e/harness/index.html` },
  },
  server: { host: '127.0.0.1', port: 4173, strictPort: true, fs: { allow: [root] } },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
})
