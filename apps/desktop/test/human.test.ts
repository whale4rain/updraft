import { describe, expect, it } from 'vitest'
import { HumanWatch } from '../electron/human.js'

function setup() {
  let now = 0
  let acting = false
  let focused = false
  let lastInput = Number.NEGATIVE_INFINITY
  let moves = true
  const seen: string[] = []
  const watch = new HumanWatch({
    agentActing: () => acting,
    agentLastInput: () => lastInput,
    movesTakeOver: () => moves,
    bar: () => ({ x: 600, y: 900, width: 500, height: 80 }),
    barFocused: () => focused,
    onHuman: kind => seen.push(kind),
    now: () => now,
  })
  return { watch, seen, set: (state: { now?: number; acting?: boolean; focused?: boolean; lastInput?: number; moves?: boolean }) => {
    if (state.now !== undefined) now = state.now
    if (state.lastInput !== undefined) lastInput = state.lastInput
    if (state.moves !== undefined) moves = state.moves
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

  it('ignores the agent\'s own events that arrive after a short call ended', () => {
    const { watch, seen, set } = setup()
    watch.pointer({ x: 10, y: 10 })
    // A hover took 30 ms and ended before any poll saw it acting.
    set({ now: 2_000, lastInput: 1_950 })
    watch.pointer({ x: 500, y: 500 })
    expect(seen).toEqual([])
  })

  it('lets the person move to the bar to press Go without taking over', () => {
    const { watch, seen, set } = setup()
    set({ moves: false })
    watch.pointer({ x: 10, y: 10 })
    watch.pointer({ x: 500, y: 700 })
    expect(seen).toEqual([])
    // A click elsewhere still counts.
    watch.input('pointer', { x: 500, y: 700 })
    expect(seen).toEqual(['pointer'])
  })
})
