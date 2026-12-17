/**
 * Tells the person's own input from the agent's on the real screen. The OS
 * does not say who moved the mouse, so input counts as the person's only when
 * the agent is not holding the input lease (and a short grace after, while
 * its own events drain), and never when the pointer is on Updraft's bar.
 */

export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface HumanWatchOptions {
  /** Whether the agent holds the input lease now. */
  agentActing: () => boolean
  /** Where Updraft's own bar is; input there is talking to Updraft, not using the screen. */
  bar: () => Rect | undefined
  /** Keys typed while the bar has focus are a message to Updraft. */
  barFocused?: () => boolean
  /** The person used the screen. */
  onHuman: (kind: 'pointer' | 'keys' | 'wheel') => void
  /** After the agent lets go, its own events may still arrive this long. */
  graceMs?: number
  /** A move shorter than this is jitter. */
  minMove?: number
  now?: () => number
}

export function inside(point: Point, rect: Rect | undefined): boolean {
  return !!rect && point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height
}

export class HumanWatch {
  private _last: Point | undefined
  private _agentUntil = 0
  private readonly _now: () => number

  constructor(private readonly _options: HumanWatchOptions) {
    this._now = _options.now ?? Date.now
  }

  private _agentRecently(): boolean {
    const now = this._now()
    if (this._options.agentActing()) {
      this._agentUntil = now + (this._options.graceMs ?? 400)
      return true
    }
    return now < this._agentUntil
  }

  /** Feed the pointer position (polled); a real move by the person counts. */
  pointer(point: Point): void {
    const last = this._last
    this._last = point
    if (!last) return
    if (Math.hypot(point.x - last.x, point.y - last.y) < (this._options.minMove ?? 3)) return
    if (this._agentRecently() || inside(point, this._options.bar())) return
    this._options.onHuman('pointer')
  }

  /** A key, click or wheel from a global input hook. */
  input(kind: 'pointer' | 'keys' | 'wheel', at?: Point): void {
    if (this._agentRecently()) return
    if (kind === 'keys' && this._options.barFocused?.()) return
    const point = at ?? this._last
    if (point && inside(point, this._options.bar())) return
    this._options.onHuman(kind)
  }
}
