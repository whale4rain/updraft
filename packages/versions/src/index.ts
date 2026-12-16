/**
 * One counter for everything that changes the screen or the task: a settled
 * frame, an agent action, the person's mouse or keys, a message from the
 * person. Intents record the version they were based on; just before one runs,
 * `validateCommit` checks what changed since (optimistic concurrency).
 */

/** A rectangle in CSS pixels, relative to the viewport. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export type VersionSource = 'frame' | 'agent' | 'human-input' | 'human-message'

export interface VersionEntry {
  v: number
  source: VersionSource
  /** Milliseconds since the clock started. */
  t: number
  /** Where the screen changed, when known. */
  region?: Box
  note?: string
}

const HISTORY = 2_000

export class VersionClock {
  private _v = 0
  private readonly _start: number
  private readonly _history: VersionEntry[] = []
  private readonly _listeners = new Set<(entry: VersionEntry) => void>()

  constructor(private readonly _now: () => number = Date.now) {
    this._start = _now()
  }

  get current(): number {
    return this._v
  }

  /** Milliseconds since the clock started. */
  elapsed(): number {
    return this._now() - this._start
  }

  bump(source: VersionSource, detail: { region?: Box; note?: string } = {}): VersionEntry {
    this._v += 1
    const entry: VersionEntry = { v: this._v, source, t: this.elapsed(), ...detail }
    this._history.push(entry)
    if (this._history.length > HISTORY) this._history.splice(0, this._history.length - HISTORY)
    for (const listener of this._listeners) listener(entry)
    return entry
  }

  /** Entries after version `v`, oldest first. */
  since(v: number): VersionEntry[] {
    return this._history.filter(entry => entry.v > v)
  }

  /** The first thing the person did after version `v`, if anything. */
  humanSince(v: number): VersionEntry | undefined {
    return this._history.find(entry => entry.v > v && (entry.source === 'human-input' || entry.source === 'human-message'))
  }

  subscribe(listener: (entry: VersionEntry) => void): () => void {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }
}

export type LeaseOwner = 'none' | 'agent' | 'human'

/**
 * Who may drive the mouse and keyboard. The agent holds it only while an
 * intent runs; the person takes it at any moment and keeps it until they have
 * been idle for `idleMs`.
 */
export class InputLease {
  private _owner: LeaseOwner = 'none'
  private _humanAt = Number.NEGATIVE_INFINITY
  private _timer: ReturnType<typeof setTimeout> | undefined
  private readonly _waiters = new Set<() => void>()
  private readonly _listeners = new Set<(owner: LeaseOwner) => void>()

  constructor(private readonly _idleMs = 2_000, private readonly _now: () => number = Date.now) {}

  get owner(): LeaseOwner {
    return this._owner
  }

  /** The person touched the input: they hold it now, whatever the agent was doing. */
  human(): void {
    this._humanAt = this._now()
    this._set('human')
    if (this._timer) clearTimeout(this._timer)
    this._timer = setTimeout(() => this._expire(), this._idleMs)
  }

  /** The person said "go on": hand the input back without waiting. */
  resume(): void {
    if (this._timer) clearTimeout(this._timer)
    this._timer = undefined
    if (this._owner === 'human') this._set('none')
  }

  /** Take the input for one intent; false while the person holds it. */
  tryAgent(): boolean {
    if (this._owner === 'human') return false
    this._set('agent')
    return true
  }

  releaseAgent(): void {
    if (this._owner === 'agent') this._set('none')
  }

  /** Resolves once the person is not holding the input. */
  async whenFree(signal?: AbortSignal): Promise<void> {
    if (this._owner !== 'human') return
    await new Promise<void>((resolve, reject) => {
      const done = (): void => {
        this._waiters.delete(done)
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = (): void => {
        this._waiters.delete(done)
        reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
      }
      this._waiters.add(done)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  subscribe(listener: (owner: LeaseOwner) => void): () => void {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  dispose(): void {
    if (this._timer) clearTimeout(this._timer)
    this._timer = undefined
  }

  private _expire(): void {
    this._timer = undefined
    if (this._owner === 'human' && this._now() - this._humanAt >= this._idleMs - 5) this._set('none')
  }

  private _set(owner: LeaseOwner): void {
    if (this._owner === owner) return
    this._owner = owner
    for (const listener of this._listeners) listener(owner)
    if (owner !== 'human') for (const waiter of [...this._waiters]) waiter()
  }
}

/** What the model read about its target when it chose the intent. */
export interface TargetRead {
  ref: string
  role: string
  label: string
  box?: Box
}

/** The same target as it is on the screen now; undefined when it is gone. */
export type TargetNow = { role: string; label: string; box?: Box } | undefined

export type CommitCheck =
  | { ok: true }
  | { ok: false; reason: string }

/** How far a target may move, in CSS pixels, and still be the same click. */
export const MOVE_TOLERANCE = 12

/**
 * Validate an intent right before it runs. The person always wins: anything
 * they did after the model looked makes the intent stale. Otherwise only the
 * intent's own target matters, so a clock ticking elsewhere does not block it.
 */
export function validateCommit(
  intent: { basedOn: number; target?: TargetRead },
  clock: VersionClock,
  now: TargetNow | 'unchecked',
): CommitCheck {
  const human = clock.humanSince(intent.basedOn)
  if (human) {
    return { ok: false, reason: human.source === 'human-message' ? 'you sent a message after the model looked' : 'you used the mouse or keyboard after the model looked' }
  }
  const target = intent.target
  if (!target || now === 'unchecked') return { ok: true }
  if (!now) return { ok: false, reason: `target ${target.ref} is gone` }
  if (now.role !== target.role || squash(now.label) !== squash(target.label)) {
    return { ok: false, reason: `target ${target.ref} changed from ${target.role} "${target.label}" to ${now.role} "${now.label}"` }
  }
  // A batch's own earlier steps may scroll or reflow the page; the same element
  // (same ref, role and name) is still the right target then.
  const agentActed = clock.since(intent.basedOn).some(entry => entry.source === 'agent')
  if (!agentActed && target.box && now.box && moved(target.box, now.box)) {
    return { ok: false, reason: `target ${target.ref} moved` }
  }
  return { ok: true }
}

function squash(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase()
}

function moved(a: Box, b: Box): boolean {
  const ca = { x: a.x + a.width / 2, y: a.y + a.height / 2 }
  const cb = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  return Math.abs(ca.x - cb.x) > MOVE_TOLERANCE || Math.abs(ca.y - cb.y) > MOVE_TOLERANCE
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}
