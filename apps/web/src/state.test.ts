import { describe, expect, it } from 'vitest'
import type { Intent } from '@updraft/intent'
import { activeIntent, fitRect, initialView, reduce, statusWords, upcoming } from './state.js'

const intent = (id: string, state: Intent['state'], box?: { x: number; y: number; width: number; height: number }): Intent => ({
  id, chunk: 1, step: { do: 'click', ref: 'e1' }, why: 'w', risk: 'low', basedOn: 1, state, at: {},
  ...(box ? { target: { ref: 'e1', role: 'button', label: 'Edit', box } } : {}),
})

describe('view state', () => {
  it('shows the running intent first, then the Ready one, then the rest as next', () => {
    let view = reduce(initialView, { type: 'loop', event: { type: 'intent', intent: intent('a', 'ready') } })
    view = reduce(view, { type: 'loop', event: { type: 'intent', intent: intent('b', 'proposed') } })
    expect(activeIntent(view)?.id).toBe('a')
    expect(upcoming(view).map(item => item.id)).toEqual(['b'])
    view = reduce(view, { type: 'loop', event: { type: 'intent', intent: intent('a', 'running', { x: 10, y: 20, width: 30, height: 10 }), holdMs: 0 } })
    expect(view.intents).toHaveLength(2)
    expect(view.cursor).toEqual({ x: 25, y: 25 })
  })

  it('keeps what you and the agent said, and speaks status in words', () => {
    let view = reduce(initialView, { type: 'loop', event: { type: 'you', text: 'save it' } })
    view = reduce(view, { type: 'loop', event: { type: 'say', text: 'Saved.', final: true } })
    expect(view.lines.map(line => line.from)).toEqual(['you', 'agent'])
    expect(statusWords(reduce(view, { type: 'loop', event: { type: 'status', status: 'waiting-go' } }))).toBe('Waiting for your Go')
  })

  it('fits the page inside the screen like object-fit contain', () => {
    expect(fitRect({ width: 1000, height: 1000 }, { width: 1280, height: 800 })).toEqual({ x: 0, y: 187.5, width: 1000, height: 625, scale: 0.78125 })
  })
})
