import { build } from 'esbuild'
import { build as viteBuild } from 'vite'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = (name) => fileURLToPath(new URL(`../out/${name}`, import.meta.url))

// The pages first: Vite empties out/renderer.
await viteBuild({ root, configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)), logLevel: 'warn' })

const shared = { bundle: true, platform: 'node', target: 'node22', sourcemap: true, logLevel: 'warning' }
await Promise.all([
  build({
    ...shared,
    format: 'esm',
    // cua-driver's MCP client, the native input hook and Electron itself load at runtime.
    external: ['electron', 'uiohook-napi'],
    banner: { js: "import { createRequire as __updraftRequire } from 'node:module'; const require = __updraftRequire(import.meta.url);" },
    entryPoints: [fileURLToPath(new URL('../electron/main.ts', import.meta.url))],
    outfile: out('main.js'),
  }),
  build({
    ...shared,
    // Sandboxed preloads run as CommonJS.
    format: 'cjs',
    external: ['electron'],
    entryPoints: [fileURLToPath(new URL('../electron/preload.ts', import.meta.url))],
    outfile: out('preload.cjs'),
  }),
])
