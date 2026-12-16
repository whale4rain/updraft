import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { startUpdraft } from './index.js'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4710' },
    url: { type: 'string' },
    model: { type: 'string' },
    effort: { type: 'string', default: 'low' },
    log: { type: 'string' },
    headed: { type: 'boolean', default: false },
    demo: { type: 'boolean', default: false },
    hold: { type: 'string' },
    images: { type: 'string', description: 'auto | changes | keyframes | none' },
    browser: { type: 'string', description: 'Path to a Chromium-based browser' },
  },
})

const here = dirname(fileURLToPath(import.meta.url))
const server = await startUpdraft({
  port: Number(values.port),
  ...(values.url ? { startUrl: values.url } : {}),
  ...(values.model ? { model: values.model } : {}),
  reasoningEffort: values.effort,
  demo: values.demo,
  ...(values.images === 'auto' || values.images === 'changes' || values.images === 'keyframes' || values.images === 'none' ? { images: values.images } : {}),
  ...(values.hold ? { holdBaseMs: Number(values.hold) } : {}),
  webRoot: join(here, '..', '..', 'web', 'dist'),
  logPath: values.log ?? join(process.cwd(), '.updraft', `session-${Date.now()}.jsonl`),
  launch: { headless: !values.headed, ...(values.browser ? { executablePath: values.browser } : {}) },
})
console.log(`Updraft is watching at ${server.url}`)
const shutdown = (): void => { void server.close().finally(() => process.exit(0)) }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
