import { describe, expect, it, vi } from 'vitest'
import { InputLease, VersionClock, validateCommit } from '../src/index.js'

describe('VersionClock', () => {
  it('counts every change and finds the first human one', () => {
    const clock = new VersionClock()
    const looked = clock.bump('frame').v
    clock.bump('agent')
    expect(clock.humanSince(looked)).toBeUndefined()
    const typed = clock.bump('human-input')
    clock.bump('human-message')
    expect(clock.humanSince(looked)).toEqual(typed)
    expect(clock.current).toBe(4)
  })
})

describe('validateCommit', () => {
  const target = { ref: 'e4', role: 'button', label: 'Edit', box: { x: 100, y: 100, width: 40, height: 20 } }

  it('runs when only other parts of the screen changed', () => {
    const clock = new VersionClock()
    const basedOn = clock.bump('frame').v
    clock.bump('frame', { region: { x: 0, y: 0, width: 20, height: 20 } })
    expect(validateCommit({ basedOn, target }, clock, { role: 'button', label: 'Edit', box: { x: 104, y: 98, width: 40, height: 20 } })).toEqual({ ok: true })
  })

  it('is stale once the person acted, whatever the target looks like', () => {
    const clock = new VersionClock()
    const basedOn = clock.bump('frame').v
    clock.bump('human-input')
    const check = validateCommit({ basedOn, target }, clock, { role: 'button', label: 'Edit', box: target.box })
    expect(check.ok).toBe(false)
  })

  it('is stale when the target is gone, renamed or moved', () => {
    const clock = new VersionClock()
    const basedOn = clock.bump('frame').v
    expect(validateCommit({ basedOn, target }, clock, undefined)).toMatchObject({ ok: false, reason: 'target e4 is gone' })
    expect(validateCommit({ basedOn, target }, clock, { role: 'button', label: 'Delete', box: target.box }).ok).toBe(false)
    expect(validateCommit({ basedOn, target }, clock, { role: 'button', label: 'Edit', box: { ...target.box, y: 160 } }).ok).toBe(false)
  })

  it('lets the same element move when the batch itself changed the page', () => {
    const clock = new VersionClock()
    const basedOn = clock.bump('frame').v
    clock.bump('agent')
    expect(validateCommit({ basedOn, target }, clock, { role: 'button', label: 'Edit', box: { ...target.box, y: 400 } }).ok).toBe(true)
  })
})

describe('InputLease', () => {
  it('gives the person the input at once and back after they are idle', async () => {
    vi.useFakeTimers()
    try {
      let now = 0
      const lease = new InputLease(2_000, () => now)
      expect(lease.tryAgent()).toBe(true)
      lease.human()
      expect(lease.owner).toBe('human')
      expect(lease.tryAgent()).toBe(false)
      const free = lease.whenFree()
      now = 2_000
      vi.advanceTimersByTime(2_000)
      await free
      expect(lease.owner).toBe('none')
      expect(lease.tryAgent()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hands the input back on resume', async () => {
    const lease = new InputLease(60_000)
    lease.human()
    const free = lease.whenFree()
    lease.resume()
    await free
    expect(lease.owner).toBe('none')
    lease.dispose()
  })
})
