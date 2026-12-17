import { describe, expect, it } from 'vitest'
import { advance, describe as describeIntent, guard, holdMs, isSettled, parseStep, webAddress, type Intent } from '../src/index.js'

const base: Intent = {
  id: 'i1', chunk: 1, step: { do: 'click', ref: 'e4' }, why: 'open', risk: 'low', basedOn: 3,
  target: { ref: 'e4', role: 'button', label: 'Edit' }, state: 'proposed', at: { proposed: 0 },
}

describe('lifecycle', () => {
  it('goes proposed, ready, running, done', () => {
    const done = advance(advance(advance(base, 'ready', 1), 'running', 2), 'done', 3)
    expect(done.state).toBe('done')
    expect(done.at).toEqual({ proposed: 0, ready: 1, running: 2, done: 3 })
    expect(isSettled(done.state)).toBe(true)
  })

  it('can be cancelled or go stale only before it runs', () => {
    const ready = advance(base, 'ready', 1)
    expect(advance(ready, 'cancelled', 2, 'you pressed Cancel').note).toBe('you pressed Cancel')
    expect(advance(ready, 'stale', 2).state).toBe('stale')
    const running = advance(ready, 'running', 2)
    expect(() => advance(running, 'cancelled', 3)).toThrow(/not allowed/)
  })
})

describe('guard', () => {
  const context = { origin: 'https://shop.test', allowedOrigins: new Set<string>() }

  it('lets ordinary clicks through', () => {
    expect(guard(base.step, base.target, context)).toEqual({ risk: 'low' })
  })

  it('holds clicks that send, pay or delete', () => {
    expect(guard({ do: 'click', ref: 'e9' }, { ref: 'e9', role: 'button', label: 'Place order' }, context).risk).toBe('high')
    expect(guard({ do: 'click', ref: 'e9' }, { ref: 'e9', role: 'button', label: 'Delete account' }, context).risk).toBe('high')
  })

  it('holds secrets and new sites, but not allowed ones', () => {
    expect(guard({ do: 'type', ref: 'e2', text: 'x' }, { ref: 'e2', role: 'textbox', label: 'Password' }, context).risk).toBe('high')
    expect(guard({ do: 'navigate', url: 'https://other.test/a' }, undefined, context).risk).toBe('high')
    expect(guard({ do: 'navigate', url: 'https://shop.test/cart' }, undefined, context).risk).toBe('low')
    expect(guard({ do: 'navigate', url: 'other.test' }, undefined, { ...context, allowedOrigins: new Set(['https://other.test']) }).risk).toBe('low')
  })

  it('holds addresses that are not web pages, and shells', () => {
    expect(guard({ do: 'navigate', url: 'file:///C:/Users/me/setup.exe' }, undefined, context)).toEqual({ risk: 'high', why: 'opens file:///C:/Users/me/setup.exe, which is not a web address' })
    expect(guard({ do: 'open', app: 'PowerShell' }, undefined, context).risk).toBe('high')
    expect(guard({ do: 'open', app: 'Notepad' }, undefined, context).risk).toBe('low')
    expect(webAddress('hooks.example.com/x')?.href).toBe('https://hooks.example.com/x')
    expect(webAddress('javascript:alert(1)')).toBeUndefined()
  })

  it('lets the model raise the risk, never lower it', () => {
    expect(guard(base.step, base.target, context, 'high').risk).toBe('high')
  })
})

describe('steps', () => {
  it('parses what the model sends and drops what it cannot run', () => {
    expect(parseStep({ do: 'type', ref: 'e1', text: 'hi', submit: true })).toEqual({ do: 'type', ref: 'e1', text: 'hi', submit: true })
    expect(parseStep({ do: 'click' })).toBeUndefined()
    expect(parseStep({ do: 'wait', ms: 99_999 })).toEqual({ do: 'wait', ms: 10_000 })
    expect(parseStep({ do: 'fly' })).toBeUndefined()
    expect(parseStep({ do: 'open', app: 'Notepad' })).toEqual({ do: 'open', app: 'Notepad' })
    expect(parseStep({ do: 'open', app: 'C:\\Windows\\System32\\cmd.exe' })).toBeUndefined()
    expect(parseStep({ do: 'open', app: '/bin/sh' })).toBeUndefined()
  })

  it('names steps in words and holds only pointer steps', () => {
    expect(describeIntent(base)).toBe('Click "Edit"')
    expect(holdMs({ do: 'scroll', deltaY: 300 }, undefined, undefined)).toBe(0)
    expect(holdMs(base.step, { x: 0, y: 0 }, { x: 800, y: 600, width: 10, height: 10 })).toBe(376)
  })
})
