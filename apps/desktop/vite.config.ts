import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const page = (name: string): string => fileURLToPath(new URL(`./pages/${name}.html`, import.meta.url))

/** The three windows' pages, loaded from disk by Electron: relative paths, no server. */
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'out/renderer',
    emptyOutDir: true,
    rollupOptions: { input: { bar: page('bar'), overlay: page('overlay'), capture: page('capture') } },
  },
})
