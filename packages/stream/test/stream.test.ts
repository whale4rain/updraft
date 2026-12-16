import { describe, expect, it } from 'vitest'
import { Watcher, cropFrame, diffFrames, encodeFrame, scaleFrame, type FrameSource } from '../src/index.js'

const blank = encodeFrame(160, 100, () => [240, 240, 240])
const withBox = encodeFrame(160, 100, (x, y) => (x >= 40 && x < 72 && y >= 20 && y < 44 ? [20, 20, 200] : [240, 240, 240]))

function source(): FrameSource & { push(frame: typeof blank): void } {
  const listeners = new Set<(frame: typeof blank) => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    push(frame) {
      for (const listener of listeners) listener(frame)
    },
  }
}

describe('diffFrames', () => {
  it('finds nothing between equal frames and the box that changed', () => {
    expect(diffFrames(blank, blank)).toEqual({ area: 0 })
    const diff = diffFrames(blank, withBox)
    expect(diff.region).toEqual({ x: 32, y: 16, width: 48, height: 32 })
    expect(diff.area).toBeGreaterThan(0)
    expect(diff.area).toBeLessThan(0.2)
  })
})

describe('crop and scale', () => {
  it('crops the changed region with padding and scales a frame down', () => {
    const crop = cropFrame(withBox, { x: 40, y: 20, width: 32, height: 24 }, 8)
    expect(crop.box).toEqual({ x: 32, y: 12, width: 48, height: 40 })
    const small = scaleFrame(withBox, 80)
    expect(small.width).toBe(80)
    expect(small.height).toBe(50)
  })
})

describe('Watcher', () => {
  it('settles once frames stop', async () => {
    const screen = source()
    const watcher = new Watcher(screen, { quietMs: 30 })
    screen.push(blank)
    const started = Date.now()
    const timer = setInterval(() => screen.push(blank), 10)
    setTimeout(() => clearInterval(timer), 80)
    const frame = await watcher.settle({ capMs: 1_000 })
    expect(frame?.seq).toBeGreaterThan(3)
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
    watcher.dispose()
  })

  it('gives up settling at the cap on a screen that never stops', async () => {
    const screen = source()
    const watcher = new Watcher(screen, { quietMs: 50 })
    const timer = setInterval(() => screen.push(blank), 10)
    const started = Date.now()
    await watcher.settle({ capMs: 120 })
    expect(Date.now() - started).toBeLessThan(400)
    clearInterval(timer)
    watcher.dispose()
  })

  it('wakes on a real change and ignores repaints that change nothing', async () => {
    const screen = source()
    const watcher = new Watcher(screen, { quietMs: 20 })
    screen.push(blank)
    const baseline = watcher.latest()!
    setTimeout(() => screen.push(blank), 20)
    setTimeout(() => screen.push(withBox), 80)
    const change = await watcher.waitForChange(baseline, { timeoutMs: 1_000 })
    expect(change?.region).toEqual({ x: 32, y: 16, width: 48, height: 32 })
    expect(await watcher.waitForChange(change!.frame, { timeoutMs: 60 })).toBeUndefined()
    watcher.dispose()
  })
})
