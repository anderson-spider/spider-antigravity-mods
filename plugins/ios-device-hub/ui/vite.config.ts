import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const rootDir = dirname(fileURLToPath(import.meta.url))
const pluginManifest = JSON.parse(readFileSync(resolve(rootDir, '../plugin.json'), 'utf8')) as { version?: string }
const pluginVersion = typeof pluginManifest.version === 'string' && pluginManifest.version.trim() ? pluginManifest.version.trim() : '0.0.0'

export default defineConfig({
  root: rootDir,
  plugins: [react(), viteSingleFile()],
  define: {
    __PLUGIN_VERSION__: JSON.stringify(pluginVersion),
  },
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: resolve(rootDir, 'app.html'),
    },
  },
})
