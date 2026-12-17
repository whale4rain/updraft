import type { BrowserAction, BrowserTree } from '@tnega/browser'
import type { PlaywrightBrowserHost } from '@tnega/browser-playwright'
import type { IntentStep } from '@updraft/intent'
import type { ScreenDriver } from '@updraft/loop'
import type { FrameSource } from '@updraft/stream'

/** A step as the browser seam names it. */
export function browserAction(step: Exclude<IntentStep, { do: 'wait' | 'run' | 'look' }>): BrowserAction {
  switch (step.do) {
    case 'click': return { op: 'click', ref: step.ref, ...(step.double ? { doubleClick: true } : {}) }
    case 'hover': return { op: 'hover', ref: step.ref }
    case 'type': return { op: 'type', ref: step.ref, text: step.text, ...(step.submit ? { submit: true } : {}) }
    case 'select': return { op: 'select', ref: step.ref, values: step.values }
    case 'press': return { op: 'press', key: step.key }
    case 'scroll': return { op: 'scroll', deltaY: step.deltaY }
    case 'navigate': return { op: 'navigate', url: step.url }
    case 'back': return { op: 'back' }
    case 'open': throw new Error('a browser cannot open apps; use navigate')
    case 'focus': throw new Error('a browser has one page; there is no window to switch to')
    case 'click_at':
    case 'move':
    case 'drag': throw new Error('use refs in a browser page; points are for the desktop')
  }
}

/** The loop's screen, on a Playwright browser. */
export function browserDriver(host: PlaywrightBrowserHost): ScreenDriver {
  return {
    tree: (signal?: AbortSignal): Promise<BrowserTree> => host.tree(signal ? { signal } : {}),
    async act(step, signal) {
      const result = await host.run(browserAction(step), signal ? { signal } : {})
      return result.note ? { note: result.note } : {}
    },
  }
}

/** The browser's screencast as a frame stream. */
export function screencast(host: PlaywrightBrowserHost): FrameSource {
  return {
    subscribe(listener) {
      return host.live.subscribe(event => {
        if (event.type === 'frame') listener({ data: event.data, width: event.width, height: event.height })
      })
    },
  }
}
