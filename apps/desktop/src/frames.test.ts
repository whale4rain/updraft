import { describe, expect, it } from 'vitest'
import { changed } from './frames.js'

const W = 192
const H = 108

function image(fill: number, patch?: { x: number; y: number; size: number; value: number }): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4).fill(fill)
  if (patch) {
    for (let y = patch.y; y < patch.y + patch.size; y++) {
      for (let x = patch.x; x < patch.x + patch.size; x++) {
        const i = (y * W + x) * 4
        data[i] = data[i + 1] = data[i + 2] = patch.value
      }
    }
  }
  return data
}

describe('frame change', () => {
  it('sends nothing for a still screen', () => {
    expect(changed(image(200), image(200))).toBe(false)
    expect(changed(image(200), image(208))).toBe(false)
  })

  it('sends a frame when a few pixels change a lot (a caret, a line of text), or the whole screen does', () => {
    expect(changed(image(200), image(200, { x: 3, y: 3, size: 2, value: 0 }))).toBe(true)
    expect(changed(image(200), image(200, { x: 3, y: 3, size: 1, value: 0 }))).toBe(false)
    expect(changed(image(200), image(150))).toBe(true)
  })
})
