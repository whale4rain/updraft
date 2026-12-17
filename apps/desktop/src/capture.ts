import { changed, MAX_FPS, MAX_WIDTH, THUMB_HEIGHT, THUMB_WIDTH } from './frames.js'

/**
 * The hidden capture window: the screen as live video (the OS screen-capture
 * stream, not a screenshot per step), turned into JPEG frames only when the
 * picture changed, so a still screen sends nothing and the loop can tell when
 * it has settled.
 */

const THUMB_W = THUMB_WIDTH
const THUMB_H = THUMB_HEIGHT

async function run(): Promise<void> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: MAX_FPS, max: MAX_FPS } }, audio: false })
  const video = document.createElement('video')
  video.muted = true
  video.srcObject = stream
  await video.play()

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { alpha: false })
  const thumbCanvas = document.createElement('canvas')
  thumbCanvas.width = THUMB_W
  thumbCanvas.height = THUMB_H
  const thumb = thumbCanvas.getContext('2d', { alpha: false, willReadFrequently: true })
  if (!context || !thumb) throw new Error('no 2D canvas')

  let previous: Uint8ClampedArray | undefined
  let busy = false
  let lastSent = 0

  const tick = async (): Promise<void> => {
    const now = performance.now()
    if (busy || now - lastSent < 1000 / MAX_FPS || !video.videoWidth) return
    busy = true
    try {
      thumb.drawImage(video, 0, 0, THUMB_W, THUMB_H)
      const pixels = thumb.getImageData(0, 0, THUMB_W, THUMB_H).data
      if (previous && !changed(previous, pixels)) return
      previous = pixels
      const scale = Math.min(1, MAX_WIDTH / video.videoWidth)
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.7))
      if (!blob) return
      lastSent = now
      window.updraft.frame(new Uint8Array(await blob.arrayBuffer()), canvas.width, canvas.height)
    } finally {
      busy = false
    }
  }

  const onFrame = (): void => {
    void tick()
    video.requestVideoFrameCallback(onFrame)
  }
  video.requestVideoFrameCallback(onFrame)
  // A stream that stops sending frames on a still screen still gets its first one checked.
  setInterval(() => { void tick() }, 500)
}

run().catch(error => window.updraft.captureFailed(error instanceof Error ? error.message : String(error)))
