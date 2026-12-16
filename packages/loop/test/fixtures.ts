import type { LLMAdapter, LLMCompletion } from '@tnega/agent'
import type { BrowserTree, BrowserTreeNode } from '@tnega/browser'
import type { ModelMessage } from '@tnega/session'
import type { IntentStep } from '@updraft/intent'
import { Watcher, encodeFrame, type FrameSource } from '@updraft/stream'
import type { ScreenDriver } from '../src/index.js'

/** A tiny fake page: a list of buttons and a heading that steps change. */
export class FakePage implements ScreenDriver {
  heading = 'Settings'
  buttons: Array<{ ref: string; name: string; y: number }> = [
    { ref: 'e1', name: 'Members', y: 100 },
    { ref: 'e2', name: 'Webhooks', y: 140 },
    { ref: 'e3', name: 'Delete team', y: 180 },
  ]
  acted: Array<Exclude<IntentStep, { do: 'wait' }>> = []
  private readonly _listeners = new Set<(frame: { data: string; width: number; height: number }) => void>()
  private _paint = 0
  readonly source: FrameSource = {
    subscribe: listener => {
      this._listeners.add(listener)
      return () => this._listeners.delete(listener)
    },
  }

  repaint(): void {
    this._paint += 1
    const shade = 60 + (this._paint * 40) % 180
    const frame = encodeFrame(64, 40, (x, y) => (y < 10 && x < 32 ? [shade, 30, 30] : [240, 240, 240]))
    for (const listener of this._listeners) listener(frame)
  }

  async tree(): Promise<BrowserTree> {
    const nodes: BrowserTreeNode[] = [
      { role: 'heading', name: this.heading, ref: 'e0', level: 1, children: [], box: { x: 10, y: 10, width: 200, height: 30 } },
      ...this.buttons.map(button => ({ role: 'button', name: button.name, ref: button.ref, children: [], box: { x: 20, y: button.y, width: 100, height: 24 } })),
    ]
    return { url: 'https://app.test/settings', title: 'Team', nodes, viewport: { width: 64, height: 40 }, scrollY: 0, pageHeight: 40 }
  }

  async act(step: Exclude<IntentStep, { do: 'wait' }>): Promise<{ note?: string }> {
    this.acted.push(step)
    if (step.do === 'click') {
      const button = this.buttons.find(item => item.ref === step.ref)
      if (button) this.heading = `${button.name} dialog`
      this.repaint()
    }
    return {}
  }
}

export type Reply = Partial<LLMCompletion> | ((messages: readonly ModelMessage[], signal?: AbortSignal) => Promise<Partial<LLMCompletion>>)

/** A scripted model: each call takes the next reply. */
export class ScriptedModel implements LLMAdapter {
  calls: ModelMessage[][] = []
  constructor(private readonly _replies: Reply[]) {}

  async complete(messages: readonly ModelMessage[], _tools: unknown, options: { signal?: AbortSignal }): Promise<LLMCompletion> {
    this.calls.push([...messages])
    const next = this._replies.shift()
    if (!next) return { finishReason: 'stop', toolCalls: [{ id: `d${this.calls.length}`, name: 'done', arguments: { answer: 'out of script' } }] }
    const reply = typeof next === 'function' ? await next(messages, options.signal) : next
    return { finishReason: 'tool_calls', usage: { promptTokens: 100, completionTokens: 10, cachedTokens: 50 }, ...reply }
  }
}

export function act(id: string, steps: unknown[]): Partial<LLMCompletion> {
  return { toolCalls: [{ id, name: 'act', arguments: { steps } }] }
}

export function done(id: string, answer: string): Partial<LLMCompletion> {
  return { toolCalls: [{ id, name: 'done', arguments: { answer } }] }
}

export function setup(page = new FakePage()): { page: FakePage; watcher: Watcher } {
  const watcher = new Watcher(page.source, { quietMs: 5 })
  page.repaint()
  return { page, watcher }
}

/** Resolves when `check` is true, polling. */
export async function until(check: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
