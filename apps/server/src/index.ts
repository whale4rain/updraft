import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { LLMAdapter } from '@tnega/agent'
import { PlaywrightBrowserHost, launchPageSource, parseLiveInput, type LaunchSourceOptions } from '@tnega/browser-playwright'
import { createLlmAdapter } from '@tnega/llm'
import { EventLog } from '@updraft/log'
import { Updraft, type ImageMode, type LoopEvent } from '@updraft/loop'
import { Watcher, type Frame } from '@updraft/stream'
import { DEMO_PAGE } from './demo.js'
import { browserDriver, screencast } from './driver.js'

export { browserAction, browserDriver, screencast } from './driver.js'

export interface UpdraftServerOptions {
  port?: number
  host?: string
  /** Page to open first. */
  startUrl?: string
  /** The built web UI; absent serves the API only. */
  webRoot?: string
  launch?: LaunchSourceOptions
  llm?: LLMAdapter
  model?: string
  reasoningEffort?: string
  /** JSONL file for the session's events. */
  logPath?: string
  holdBaseMs?: number
  autoGo?: boolean
  images?: ImageMode
  /** Serve a sample page at /demo/ and start there. */
  demo?: boolean
}

export interface UpdraftServer {
  url: string
  agent: Updraft
  browser: PlaywrightBrowserHost
  close(): Promise<void>
}

export function deepseek(model = 'deepseek-v4-flash'): LLMAdapter {
  return createLlmAdapter({
    model,
    baseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: process.env.DEEPSEEK_API_KEY ?? 'set-by-proxy',
    protocol: 'openai',
    filesApi: 'off',
    vision: true,
    maxImages: 8,
    maxTokens: 2_000,
    timeoutMs: 60_000,
  })
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.json': 'application/json',
}

/** Starts a browser, the loop and the HTTP API (SSE out, POST in) that the web UI talks to. */
export async function startUpdraft(options: UpdraftServerOptions = {}): Promise<UpdraftServer> {
  const browser = new PlaywrightBrowserHost(launchPageSource({ headless: true, ...options.launch }), {
    live: { maxWidth: 1280, maxHeight: 800, quality: 60, maxFps: 15 },
  })
  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(error => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
    })
  })
  await new Promise<void>(done => server.listen(options.port ?? 4710, options.host ?? '127.0.0.1', done))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : options.port ?? 4710
  const base = `http://${options.host ?? '127.0.0.1'}:${port}`

  await browser.page()
  const startUrl = options.startUrl ?? (options.demo ? `${base}/demo/` : undefined)
  if (startUrl) await browser.userNavigate(startUrl)
  const watcher = new Watcher(screencast(browser))
  // The watcher needs frames even when no UI is open.
  const stopFrames = browser.live.subscribe(() => {})
  await firstFrame(watcher, 5_000)
  const agent = new Updraft({
    llm: options.llm ?? deepseek(options.model),
    driver: browserDriver(browser),
    watcher,
    reasoningEffort: options.reasoningEffort ?? 'low',
    log: new EventLog(options.logPath),
    ...(options.holdBaseMs !== undefined ? { holdBaseMs: options.holdBaseMs } : {}),
    ...(options.autoGo ? { autoGo: true } : {}),
    ...(options.images ? { images: options.images } : {}),
  })

  const clients = new Set<ServerResponse>()
  const send = (res: ServerResponse, type: string, data: unknown): void => {
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const broadcast = (type: string, data: unknown): void => {
    for (const res of clients) send(res, type, data)
  }
  const stopLoop = agent.on((event: LoopEvent) => broadcast('loop', event))
  const stopFrameFeed = watcher.subscribe((frame: Frame) => broadcast('frame', { data: frame.data, width: frame.width, height: frame.height, seq: frame.seq }))
  const stopState = browser.live.subscribe(event => {
    if (event.type === 'state') broadcast('page', event)
  }, { frames: false })
  const stopLease = agent.lease.subscribe(owner => broadcast('lease', { owner }))

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://local')
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      clients.add(res)
      send(res, 'hello', { status: agent.status, intents: agent.intents(), page: browser.state(), lease: agent.lease.owner })
      const latest = watcher.latest()
      if (latest) send(res, 'frame', { data: latest.data, width: latest.width, height: latest.height, seq: latest.seq })
      req.on('close', () => clients.delete(res))
      return
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const body = await readJson(req)
      switch (url.pathname) {
        case '/api/tell': agent.tell(String(body.text ?? '')); break
        case '/api/cancel': agent.cancel(typeof body.id === 'string' ? body.id : undefined); break
        case '/api/go': if (typeof body.id === 'string') agent.go(body.id, { allowSite: body.allowSite === true }); break
        case '/api/resume': agent.resume(); break
        case '/api/stop': agent.stop(); break
        case '/api/input': {
          const input = parseLiveInput(body)
          if (!input) return reply(res, 400, { error: 'bad input' })
          // A pointer that only moves is not taking over; clicks, wheels and keys are.
          if (input.kind !== 'move') agent.humanInput(input.kind)
          await browser.live.input(input)
          break
        }
        case '/api/navigate': {
          agent.humanInput('navigate')
          await browser.userNavigate(String(body.url ?? ''))
          break
        }
        default: return reply(res, 404, { error: 'not found' })
      }
      return reply(res, 200, { ok: true })
    }
    if (req.method === 'GET' && options.demo && url.pathname.startsWith('/demo/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(DEMO_PAGE)
      return
    }
    if (req.method === 'GET' && options.webRoot) return serveStatic(options.webRoot, url.pathname, res)
    reply(res, 404, { error: 'not found' })
  }

  return {
    url: base,
    agent,
    browser,
    async close() {
      agent.stop()
      for (const res of clients) res.end()
      clients.clear()
      stopLoop()
      stopFrameFeed()
      stopState()
      stopLease()
      stopFrames()
      watcher.dispose()
      agent.lease.dispose()
      await new Promise<void>(done => server.close(() => done()))
      await browser.close()
    },
  }
}

async function firstFrame(watcher: Watcher, ms: number): Promise<void> {
  const end = Date.now() + ms
  while (!watcher.latest() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20))
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > 1_000_000) throw new Error('body too large')
    chunks.push(buffer)
  }
  if (!chunks.length) return {}
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function serveStatic(root: string, pathname: string, res: ServerResponse): void {
  const base = resolve(root)
  let file = normalize(join(base, decodeURIComponent(pathname)))
  if (file !== base && !file.startsWith(base + sep)) return reply(res, 403, { error: 'forbidden' })
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(base, 'index.html')
  if (!existsSync(file)) return reply(res, 404, { error: 'build the web UI first: pnpm build' })
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
}
