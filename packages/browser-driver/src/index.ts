import type { LLMAdapter } from '@tnega/agent'
import { PlaywrightBrowserHost, launchPageSource, type LaunchSourceOptions } from '@tnega/browser-playwright'
import { EventLog } from '@updraft/log'
import { Updraft, type ImageMode } from '@updraft/loop'
import { deepseek } from '@updraft/model'
import { Watcher } from '@updraft/stream'
import { browserDriver, screencast } from './driver.js'

export { browserAction, browserDriver, screencast } from './driver.js'

export interface BrowserRunOptions {
  /** Page to open first. */
  startUrl?: string
  launch?: LaunchSourceOptions
  llm?: LLMAdapter
  reasoningEffort?: string
  /** JSONL file for the run's events. */
  logPath?: string
  holdBaseMs?: number
  autoGo?: boolean
  images?: ImageMode
}

export interface BrowserRun {
  agent: Updraft
  browser: PlaywrightBrowserHost
  close(): Promise<void>
}

/**
 * Updraft on a headless browser, with nobody watching: the harness for evals
 * and end-to-end tests. The person's app is `apps/desktop`.
 */
export async function startBrowserRun(options: BrowserRunOptions = {}): Promise<BrowserRun> {
  const browser = new PlaywrightBrowserHost(launchPageSource({ headless: true, ...options.launch }), {
    live: { maxWidth: 1280, maxHeight: 800, quality: 60, maxFps: 15 },
  })
  await browser.page()
  if (options.startUrl) await browser.userNavigate(options.startUrl)
  const watcher = new Watcher(screencast(browser))
  // The watcher needs frames even though nobody looks at them.
  const stopFrames = browser.live.subscribe(() => {})
  await firstFrame(watcher, 5_000)
  const agent = new Updraft({
    llm: options.llm ?? deepseek(),
    driver: browserDriver(browser),
    watcher,
    surface: 'browser',
    reasoningEffort: options.reasoningEffort ?? 'low',
    log: new EventLog(options.logPath),
    ...(options.holdBaseMs !== undefined ? { holdBaseMs: options.holdBaseMs } : {}),
    ...(options.autoGo ? { autoGo: true } : {}),
    ...(options.images ? { images: options.images } : {}),
  })
  return {
    agent,
    browser,
    async close() {
      agent.stop()
      stopFrames()
      watcher.dispose()
      agent.lease.dispose()
      await browser.close()
    },
  }
}

async function firstFrame(watcher: Watcher, ms: number): Promise<void> {
  const end = Date.now() + ms
  while (!watcher.latest() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20))
}
