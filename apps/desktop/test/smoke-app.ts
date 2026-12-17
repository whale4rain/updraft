/**
 * Updraft's real app on a real (virtual) screen, for screenshots and a live
 * check: the overlay, the bar, the screen video and the real model. Only the
 * computer seam is swapped: instead of cua-driver, a Provider that reads and
 * clicks a Chromium window over CDP, so it runs where cua-driver cannot be
 * installed. Built and started by `scripts/smoke.mjs`.
 */
import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { chromium, type Page } from 'playwright-core'
import type { Context } from '@tnega/core'
import { ComputerService, type ComputerAction, type ComputerActionResult, type ComputerScreenshot, type ComputerStep, type ComputerTree, type ComputerWindow } from '@tnega/computer'
import { CHANNELS } from '../electron/bridge.js'
import { runApp } from '../electron/app.js'
import { startRuntime, type Runtime } from '../electron/runtime.js'

const CDP = process.env.SMOKE_CDP ?? 'http://127.0.0.1:9333'
const SHOTS = process.env.SMOKE_SHOTS ?? join(process.cwd(), 'smoke-shots')
const TASK = process.env.SMOKE_TASK ?? 'Set the Webhooks endpoint URL to https://hooks.example.com/x, then send a test event.'
const QUESTION = process.env.SMOKE_QUESTION ?? 'How many entries are in the /etc folder on this computer? Use a command, then just tell me the number.'
const CHANGE = process.env.SMOKE_CHANGE ?? 'Make a folder named updraft-smoke in /tmp with a command.'
const SHOT_MAX = 1024

mkdirSync(SHOTS, { recursive: true })

function shot(name: string): Promise<void> {
  return new Promise(resolve => execFile('import', ['-window', 'root', join(SHOTS, `${name}.png`)], () => resolve()))
}

interface Element { index: number; role: string; name: string; value?: string; x: number; y: number; width: number; height: number }

/** The page's readable and usable parts with their boxes; a string, so this file needs no DOM types. */
const READ_PAGE = `(() => {
  const found = []
  for (const node of document.querySelectorAll('h1, h2, p, li, label, button, input')) {
    const rect = node.getBoundingClientRect()
    if (!rect.width || !rect.height || node.offsetParent === null) continue
    const tag = node.tagName.toLowerCase()
    const role = tag === 'button' ? 'button' : tag === 'input' ? 'edit' : tag === 'li' ? 'listitem' : tag === 'h1' || tag === 'h2' ? 'heading' : 'text'
    const name = tag === 'input' ? ((node.labels && node.labels[0] && node.labels[0].textContent) || node.placeholder) : ((node.childNodes[0] && node.childNodes[0].textContent) || '').trim()
    if (!name && role !== 'edit') continue
    const item = { role, name, x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    if (tag === 'input') item.value = node.value
    found.push(item)
  }
  return found
})()`

class PageComputer extends ComputerService {
  private elements: Element[] = []
  private snapshot = 0

  constructor(ctx: Context, private readonly page: Page, private readonly bounds: () => Promise<ComputerWindow['bounds']>) {
    super(ctx)
  }

  async windows(): Promise<ComputerWindow[]> {
    return [{ id: 1, pid: 1, app: 'chromium', title: await this.page.title(), bounds: await this.bounds(), onScreen: true }]
  }

  async screenshot(): Promise<ComputerScreenshot> {
    throw new Error('the smoke computer has no screenshots; Updraft watches the screen video')
  }

  async zoom(): Promise<ComputerScreenshot> {
    return this.screenshot()
  }

  override async tree(windowId: number): Promise<ComputerTree> {
    const frame = await this.bounds()
    // Chrome's own bar sits above the page: page boxes move down by it.
    const top = await this.page.evaluate<number>('window.outerHeight - window.innerHeight')
    const shrink = Math.min(1, SHOT_MAX / Math.max(frame.width, frame.height))
    const list: Array<Omit<Element, 'index'>> = await this.page.evaluate(READ_PAGE)
    this.elements = list.map((item, index) => ({ ...item, index, y: item.y + top }))
    this.snapshot += 1
    const markdown = [`- [${this.elements.length}] Document "${await this.page.title()}"`, ...this.elements.map(item => {
      const value = item.value !== undefined ? ` value=${JSON.stringify(item.value)}` : ''
      const box = `@${Math.round(item.x * shrink)},${Math.round(item.y * shrink)} ${Math.round(item.width * shrink)}x${Math.round(item.height * shrink)}`
      return `  - [${item.index}] ${item.role} ${JSON.stringify(item.name)}${value} ${box}`
    })].join('\n')
    return { windowId, app: 'chromium', title: await this.page.title(), snapshotId: `s${this.snapshot}`, markdown, frame: { width: Math.round(frame.width * shrink), height: Math.round(frame.height * shrink) }, total: this.elements.length, returned: this.elements.length, truncated: false }
  }

  private async step(step: ComputerStep): Promise<void> {
    const target = (token: string | undefined): Element => {
      const index = Number(token?.split(':')[1])
      const element = this.elements.find(item => item.index === index)
      if (!element) throw new Error(`no element ${token}`)
      return element
    }
    const top = await this.page.evaluate<number>('window.outerHeight - window.innerHeight')
    switch (step.op) {
      case 'click': {
        const element = target(step.element)
        await this.page.mouse.click(element.x + element.width / 2, element.y - top + element.height / 2, { clickCount: step.count ?? 1 })
        return
      }
      case 'type': await this.page.keyboard.type(step.text, { delay: 8 }); return
      case 'key': await this.page.keyboard.press(step.keys.map(key => (key === 'ctrl' ? 'Control' : key === 'enter' ? 'Enter' : key === 'esc' ? 'Escape' : key.length === 1 ? key : key[0]?.toUpperCase() + key.slice(1))).join('+')); return
      case 'scroll': await this.page.mouse.wheel(0, (step.direction === 'up' ? -1 : 1) * 120 * (step.amount ?? 3)); return
      default: return
    }
  }

  protected async runAction(action: ComputerAction): Promise<ComputerActionResult> {
    if (action.op === 'steps') {
      for (const step of action.steps) await this.step(step)
      return { note: `ran ${action.steps.length} steps` }
    }
    if (action.op === 'click' || action.op === 'type' || action.op === 'key' || action.op === 'scroll' || action.op === 'hover') {
      await this.step(action)
      return { note: `${action.op} done` }
    }
    if (action.op === 'focus') return { note: 'chromium is in front', windowId: action.windowId }
    return { note: `${action.op} is not part of the smoke` }
  }
}

const browser = await chromium.connectOverCDP(CDP)
const page = browser.contexts()[0]?.pages()[0]
if (!page) throw new Error('no page in the smoke browser')
const session = await page.context().newCDPSession(page)
const bounds = async (): Promise<ComputerWindow['bounds']> => {
  const { windowId } = await session.send('Browser.getWindowForTarget')
  const { bounds: b } = await session.send('Browser.getWindowBounds', { windowId })
  return { x: b.left ?? 0, y: b.top ?? 0, width: b.width ?? 0, height: b.height ?? 0 }
}

// A fake microphone, allowed without a prompt, for the Talk screenshot.
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')

let runtime: Runtime | undefined
runApp(async options => {
  runtime = await startRuntime(options, {
    computer: { name: 'smoke-computer', apply: (ctx: Context) => { new PageComputer(ctx, page, bounds) } },
  })
  const agent = runtime.agent
  const taken = new Set<string>()
  const take = (name: string, delay = 0): void => {
    if (taken.has(name)) return
    taken.add(name)
    setTimeout(() => { void shot(name) }, delay)
  }
  const started = Date.now()
  let finished = 0
  agent.on(event => {
    const t = ((Date.now() - started) / 1000).toFixed(1)
    if (event.type === 'status') console.log(t, 'status', event.status, event.note ?? '')
    if (event.type === 'intent') console.log(t, 'intent', event.intent.state, JSON.stringify(event.intent.step), event.intent.note ?? '')
    if (event.type === 'usage') console.log(t, 'model', `${event.ms} ms`)
    if (event.type === 'say') console.log(t, 'say', event.text)
    if (event.type === 'intent' && event.intent.state === 'ready' && event.intent.target) take('2-ready', 120)
    if (event.type === 'intent' && event.intent.state === 'ready' && event.intent.risk === 'review') take('7-review', 900)
    // The person grabs the mouse while a step is Ready: that step goes stale and Updraft waits.
    // Xvfb's pointer cannot be moved from here, so this enters where the pointer watch would.
    if (event.type === 'intent' && event.intent.state === 'ready' && event.intent.step.do === 'type' && !taken.has('5-you-have-it')) {
      agent.humanInput('pointer')
      take('5-you-have-it', 400)
    }
    if (event.type === 'status' && event.status === 'waiting-go') {
      take('3-waiting-go', 500)
      // The person says Go after a look.
      setTimeout(() => {
        const ready = agent.intents().find(intent => intent.state === 'ready')
        if (ready) agent.go(ready.id)
      }, 2_500)
    }
    if (event.type === 'status' && event.status === 'error') {
      take('4-done', 800)
      setTimeout(() => app.quit(), 2_000)
    }
    if (event.type === 'status' && event.status === 'done') {
      finished += 1
      if (finished === 1) {
        take('4-done', 800)
        // A question next: it must get an answer, even with the person on the mouse.
        setTimeout(() => agent.tell(QUESTION), 2_500)
      } else if (finished === 2) {
        agent.humanInput('pointer')
        take('6-answer-stays', 600)
        // A command that changes files: it runs by itself after a short review.
        setTimeout(() => agent.tell(CHANGE), 2_500)
      } else {
        take('8-after-review', 600)
        // Talk on a fake microphone (a tone): the bar shows its live level.
        setTimeout(() => {
          // Every page is titled Updraft; only the bar acts on the shortcut.
          for (const window of BrowserWindow.getAllWindows()) window.webContents.send(CHANNELS.state, { type: 'shortcut', action: 'talk' })
          take('9-talking', 2_000)
          setTimeout(() => app.quit(), 3_500)
        }, 1_500)
      }
    }
  })
  setTimeout(() => { void shot('1-idle') }, 2_500)
  setTimeout(() => agent.tell(TASK), 3_500)
  return runtime
})
