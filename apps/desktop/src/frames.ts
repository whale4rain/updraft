/** Frames for the loop: at most this wide, at most this often. */
export const MAX_WIDTH = 1280
export const MAX_FPS = 8
/** The thumbnail compared between frames: big enough that a changed status line shows. */
export const THUMB_WIDTH = 192
export const THUMB_HEIGHT = 108

/**
 * Whether two RGBA thumbnails differ enough to send a new frame: more than
 * `minPixels` pixels whose luma moved by more than `threshold` (0–255). Video
 * noise moves pixels by a few levels; a caret or a changed line of text moves
 * a handful of pixels by a lot.
 */
export function changed(before: Uint8ClampedArray, after: Uint8ClampedArray, threshold = 24, minPixels = 3): boolean {
  if (before.length !== after.length) return true
  let moved = 0
  for (let i = 0; i < after.length; i += 4) {
    const a = 0.299 * (before[i] ?? 0) + 0.587 * (before[i + 1] ?? 0) + 0.114 * (before[i + 2] ?? 0)
    const b = 0.299 * (after[i] ?? 0) + 0.587 * (after[i + 1] ?? 0) + 0.114 * (after[i + 2] ?? 0)
    if (Math.abs(a - b) > threshold && ++moved > minPixels) return true
  }
  return false
}
