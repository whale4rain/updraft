import { describe, expect, it } from 'vitest'
import { HumanWatch } from '../electron/human.js'

function setup() {
  let now = 0
  let acting = false
  let focused = false
  const seen: string[] = []
  const watch = new HumanWatch({
    agentActing: () => acting,
    bar: () => ({ x: 600, y: 900, width: 500, height: 80 }),
    barFocused: () => focused,
    onHuman: kind => seen.push(kind),
    now: () => now,
  })
  return { watch, seen, set: (state: { now?: number; acting?: boolean; focused?: boolean }) => {
    if (state.now !== undefined) now = state.now
    if (state.acting !== undefined) acting = state.acting
    if (state.focused !== undefined) focused = state.focused
  } }
}

describe('telling the person from the agent', () => {
  it('counts a real pointer move as the person, not jitter', () => {
    const { watch, seen } = setup()
    watch.pointer({ x: 10, y: 10 })
    watch.pointer({ x: 11, y: 10 })
    expect(seen).toEqual([])
    watch.pointer({ x: 60, y: 40 })
    expect(seen).toEqual(['pointer'])
  })

  it('ignores input while the agent acts and a moment after', () => {
    const { watch, seen, set } = setup()
    watch.pointer({ x: 10, y: 10 })
    set({ acting: true, now: 1_000 })
    watch.pointer({ x: 300, y: 300 })
    watch.input('keys')
    set({ acting: false, now: 1_200 })
    watch.pointer({ x: 400, y: 300 })
    expect(seen).toEqual([])
    set({ now: 1_500 })
    watch.input('wheel')
    expect(seen).toEqual(['wheel'])
  })

  it('treats the bar as talking to Updraft, not using the screen', () => {
    const { watch, seen, set } = setup()
    watch.pointer({ x: 10, y: 10 })
    watch.pointer({ x: 700, y: 920 })
    watch.input('pointer', { x: 700, y: 920 })
    set({ focused: true })
    watch.input('keys', { x: 10, y: 10 })
    expect(seen).toEqual([])
  })
})
