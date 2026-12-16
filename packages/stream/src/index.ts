import jpeg from 'jpeg-js'
import type { Box } from '@updraft/versions'

/**
 * The screen as a stream. A source pushes JPEG frames when the screen repaints
 * (Chromium's screencast sends nothing while the page is still), and the
 * watcher turns that into the few moments the model needs: the screen has
 * settled, or it changed by itself.
 */

export interface Frame {
  seq: number
  /** Milliseconds since the watcher started. */
  t: number
  /** Base64 JPEG. */
  data: string
  /** Frame size in pixels. */
  width: number
  height: number
}

export interface FrameSource {
  subscribe(listener: (frame: Omit<Frame, 'seq' | 't'>) => void): () => void
}

export interface WatcherOptions {
  /** No frame for this long means the screen has settled. */
  quietMs?: number
  now?: () => number
}

export interface Change {
  frame: Frame
  /** Changed region, in frame pixels. */
  region: Box
  /** Share of the frame that changed, 0–1. */
  area: number
}

export class Watcher {
  private _seq = 0
  private _latest: Frame | undefined
  private _lastAt = Number.NEGATIVE_INFINITY
  private readonly _quietMs: number
  private readonly _now: () => number
  private readonly _start: number
  private readonly _listeners = new Set<(frame: Frame) => void>()
  private readonly _unsubscribe: () => void

  constructor(source: FrameSource, options: WatcherOptions = {}) {
    this._quietMs = options.quietMs ?? 150
    this._now = options.now ?? Date.now
    this._start = this._now()
    this._unsubscribe = source.subscribe(raw => this._push(raw))
  }

  latest(): Frame | undefined {
    return this._latest
  }

  /** Every frame as it arrives, e.g. for a UI. */
  subscribe(listener: (frame: Frame) => void): () => void {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  /**
   * Resolves with the latest frame once no frame has arrived for `quietMs`,
   * or after `capMs` on a screen that never stops moving (a spinner, a video).
   */
  async settle(options: { quietMs?: number; capMs?: number; signal?: AbortSignal } = {}): Promise<Frame | undefined> {
    const quiet = options.quietMs ?? this._quietMs
    const cap = this._now() + (options.capMs ?? 1_500)
    for (;;) {
      if (options.signal?.aborted) return this._latest
      const now = this._now()
      const since = now - this._lastAt
      if (since >= quiet || now >= cap) return this._latest
      await sleep(Math.min(quiet - since, cap - now) + 1, options.signal)
    }
  }

  /**
   * Waits until the screen differs from `baseline` by more than `minArea` and
   * `accept` agrees, then lets it settle and returns the change. Undefined on
   * timeout or abort.
   */
  async waitForChange(
    baseline: Frame,
    options: { timeoutMs: number; minArea?: number; signal?: AbortSignal; accept?: (change: Change) => boolean | Promise<boolean> },
  ): Promise<Change | undefined> {
    const end = this._now() + options.timeoutMs
    let checked = baseline.seq
    while (this._now() < end && !options.signal?.aborted) {
      const latest = this._latest
      if (latest && latest.seq !== checked) {
        checked = latest.seq
        const settled = (await this.settle({ capMs: Math.max(0, Math.min(1_500, end - this._now())), ...(options.signal ? { signal: options.signal } : {}) })) ?? latest
        checked = settled.seq
        const diff = diffFrames(baseline, settled)
        if (diff.region && diff.area >= (options.minArea ?? 0.001)) {
          const change: Change = { frame: settled, region: diff.region, area: diff.area }
          if (!options.accept || await options.accept(change)) return change
        }
        continue
      }
      await sleep(Math.min(50, Math.max(1, end - this._now())), options.signal)
    }
    return undefined
  }

  dispose(): void {
    this._unsubscribe()
    this._listeners.clear()
  }

  private _push(raw: Omit<Frame, 'seq' | 't'>): void {
    this._seq += 1
    this._lastAt = this._now()
    const frame: Frame = { ...raw, seq: this._seq, t: this._lastAt - this._start }
    this._latest = frame
    for (const listener of this._listeners) listener(frame)
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, Math.max(0, ms))
    function done(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

// ---------------------------------------------------------------------------
// Pixels

interface Pixels {
  width: number
  height: number
  data: Uint8Array
}

const decoded = new Map<string, Pixels>()

function pixels(frame: Pick<Frame, 'data'>): Pixels {
  const key = frame.data.length > 64 ? `${frame.data.length}:${frame.data.slice(-64)}` : frame.data
  const hit = decoded.get(key)
  if (hit) return hit
  const image = jpeg.decode(Buffer.from(frame.data, 'base64'), { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 })
  const result = { width: image.width, height: image.height, data: image.data }
  decoded.set(key, result)
  if (decoded.size > 6) decoded.delete(decoded.keys().next().value ?? key)
  return result
}

/** The frame's real pixel size (the JPEG's, which can differ from the size its source reported). */
export function frameSize(frame: Pick<Frame, 'data'>): { width: number; height: number } {
  const image = pixels(frame)
  return { width: image.width, height: image.height }
}

/** Side of one comparison tile, in pixels. */
export const TILE = 16
/** Mean luminance difference (0–255) above which a tile counts as changed; JPEG noise stays under it. */
export const TILE_THRESHOLD = 6

/**
 * Where two frames differ: the bounding box of changed tiles and the share
 * of tiles that changed. Frames of different sizes differ everywhere.
 */
export function diffFrames(a: Pick<Frame, 'data' | 'width' | 'height'>, b: Pick<Frame, 'data' | 'width' | 'height'>): { region?: Box; area: number } {
  const pa = pixels(a)
  const pb = pixels(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return { region: { x: 0, y: 0, width: pb.width, height: pb.height }, area: 1 }
  const cols = Math.ceil(pa.width / TILE)
  const rows = Math.ceil(pa.height / TILE)
  let changed = 0
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      let sum = 0
      let count = 0
      const xEnd = Math.min(pa.width, (col + 1) * TILE)
      const yEnd = Math.min(pa.height, (row + 1) * TILE)
      for (let y = row * TILE; y < yEnd; y += 2) {
        for (let x = col * TILE; x < xEnd; x += 2) {
          const i = (y * pa.width + x) * 4
          sum += Math.abs(luma(pa.data, i) - luma(pb.data, i))
          count += 1
        }
      }
      if (count && sum / count > TILE_THRESHOLD) {
        changed += 1
        x0 = Math.min(x0, col * TILE)
        y0 = Math.min(y0, row * TILE)
        x1 = Math.max(x1, xEnd)
        y1 = Math.max(y1, yEnd)
      }
    }
  }
  if (!changed) return { area: 0 }
  return { region: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, area: changed / (cols * rows) }
}

function luma(data: Uint8Array, i: number): number {
  return 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0)
}

/** A smaller copy of a frame, at most `maxWidth` wide, as JPEG. */
export function scaleFrame(frame: Pick<Frame, 'data' | 'width' | 'height'>, maxWidth: number, quality = 70): { data: string; width: number; height: number } {
  const source = pixels(frame)
  if (source.width <= maxWidth) return { data: frame.data, width: source.width, height: source.height }
  const ratio = maxWidth / source.width
  const width = Math.round(source.width * ratio)
  const height = Math.max(1, Math.round(source.height * ratio))
  const out = new Uint8Array(width * height * 4)
  // Box filter: average the source pixels under each target pixel.
  for (let y = 0; y < height; y += 1) {
    const sy0 = Math.floor(y / ratio)
    const sy1 = Math.min(source.height, Math.max(sy0 + 1, Math.floor((y + 1) / ratio)))
    for (let x = 0; x < width; x += 1) {
      const sx0 = Math.floor(x / ratio)
      const sx1 = Math.min(source.width, Math.max(sx0 + 1, Math.floor((x + 1) / ratio)))
      let r = 0, g = 0, b = 0, n = 0
      for (let sy = sy0; sy < sy1; sy += 1) {
        for (let sx = sx0; sx < sx1; sx += 1) {
          const i = (sy * source.width + sx) * 4
          r += source.data[i] ?? 0
          g += source.data[i + 1] ?? 0
          b += source.data[i + 2] ?? 0
          n += 1
        }
      }
      const o = (y * width + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = 255
    }
  }
  return { data: jpeg.encode({ width, height, data: out }, quality).data.toString('base64'), width, height }
}

/** The region of a frame (frame pixels), padded and clamped, as JPEG. */
export function cropFrame(frame: Pick<Frame, 'data' | 'width' | 'height'>, region: Box, pad = 24, quality = 75): { data: string; box: Box } {
  const source = pixels(frame)
  const x = Math.max(0, Math.floor(region.x - pad))
  const y = Math.max(0, Math.floor(region.y - pad))
  const width = Math.min(source.width, Math.ceil(region.x + region.width + pad)) - x
  const height = Math.min(source.height, Math.ceil(region.y + region.height + pad)) - y
  const out = new Uint8Array(Math.max(1, width) * Math.max(1, height) * 4)
  for (let row = 0; row < height; row += 1) {
    const from = ((y + row) * source.width + x) * 4
    out.set(source.data.subarray(from, from + width * 4), row * width * 4)
  }
  return { data: jpeg.encode({ width: Math.max(1, width), height: Math.max(1, height), data: out }, quality).data.toString('base64'), box: { x, y, width, height } }
}

/** Encode raw RGBA pixels as a frame; used by tests and synthetic sources. */
export function encodeFrame(width: number, height: number, paint: (x: number, y: number) => [number, number, number], quality = 90): { data: string; width: number; height: number } {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = paint(x, y)
      const i = (y * width + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return { data: jpeg.encode({ width, height, data }, quality).data.toString('base64'), width, height }
}
