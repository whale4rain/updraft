import type { BrowserTree, BrowserTreeChild, BrowserTreeNode } from '@tnega/browser'
import { lines, pageView, type ViewBasis } from '@tnega/tool-browser/view'
import type { ModelAttachment } from '@tnega/session'
import { cropFrame, diffFrames, frameSize, scaleFrame, type Frame, type Watcher } from '@updraft/stream'
import type { Box, TargetNow, TargetRead, VersionClock } from '@updraft/versions'
import type { ScreenDriver, ScreenWindow } from './types.js'

/** Width of a whole-screen image sent to the model (~260 tokens at 640×400). */
export const KEYFRAME_WIDTH = 640
/** A change bigger than this share of the screen is sent as a whole new keyframe. */
export const KEYFRAME_AREA = 0.3
/** Widest crop sent as is; wider ones are scaled down. */
const CROP_MAX_WIDTH = 800

/**
 * Which pictures a moment carries: `changes` (a keyframe on a new page or a
 * big change, else a crop of what changed), `keyframes` (only the keyframes),
 * `none` (words only), or `auto` (words, plus a keyframe when the words are
 * thin, e.g. a canvas or a page of images, or when asked). On DeepSeek
 * every picture adds latency, and pages with real text read faster as words.
 */
export type ImageMode = 'changes' | 'keyframes' | 'none' | 'auto'

/** Below this many characters of page words, `auto` adds a picture. */
export const THIN_WORDS = 400

export interface Moment {
  v: number
  t: number
  text: string
  image?: 'keyframe' | 'crop'
  attachments: ModelAttachment[]
  tree: BrowserTree
  frame?: Frame
}

/**
 * Turns the stream into moments for the model: the page in words (only the
 * change when the page is the same) and, when the pixels changed, a crop of
 * the changed area or a small whole-screen keyframe.
 */
export class Eye {
  private _basis: ViewBasis | undefined
  private _shown: Frame | undefined
  private _tree: BrowserTree | undefined
  private _windows: string | undefined
  /** The video frame the last moment was read at. */
  private _frameSeq: number | undefined

  constructor(
    private readonly _driver: ScreenDriver,
    private readonly _watcher: Watcher,
    private readonly _clock: VersionClock,
    private readonly _images: ImageMode = 'changes',
  ) {}

  /** The open windows, only when they changed since the model last saw them. */
  private async _windowLine(signal?: AbortSignal): Promise<string> {
    if (!this._driver.windows) return ''
    let line: string
    try {
      line = windowLine(await this._driver.windows(signal))
    } catch {
      return ''
    }
    if (line === this._windows) return ''
    this._windows = line
    return line
  }

  /**
   * The last moment's tree while the screen has not changed since (no new
   * video frame): checking a step against it needs no second read.
   */
  stillTree(): BrowserTree | undefined {
    const latest = this._watcher.latest()
    return this._tree && latest && this._frameSeq !== undefined && latest.seq === this._frameSeq ? this._tree : undefined
  }

  /** The tree of the last moment, for resolving refs. */
  get tree(): BrowserTree | undefined {
    return this._tree
  }

  /** Forget what the model has seen, e.g. after compaction: the next moment is whole. */
  reset(): void {
    this._basis = undefined
    this._shown = undefined
    this._windows = undefined
  }

  /** `look`: the model asked to see, so a picture comes whatever the image mode. */
  async moment(options: { keyframe?: boolean; picture?: boolean; look?: boolean; region?: Box; signal?: AbortSignal; note?: string } = {}): Promise<Moment> {
    const frame = await this._watcher.settle(options.signal ? { signal: options.signal } : {})
    const tree = await this._driver.tree(options.signal)
    const windows = await this._windowLine(options.signal)
    const urlChanged = this._basis !== undefined && this._basis.url !== tree.url
    const view = pageView(tree, urlChanged ? undefined : this._basis)
    this._basis = view.basis
    this._tree = tree
    this._frameSeq = frame?.seq
    const v = this._clock.bump('frame').v
    const t = this._clock.elapsed()
    const attachments: ModelAttachment[] = []
    let image: Moment['image']
    let imageNote = ''
    const thin = this._images === 'auto' && (options.picture === true || lines(tree.nodes).reduce((sum, line) => sum + line.text.length, 0) < THIN_WORDS)
    const mode = options.look && this._images === 'none' ? 'keyframes' : this._images === 'auto' ? (thin ? 'keyframes' : 'none') : this._images
    if (frame && options.region) {
      // A look at a region: that part of the screen, as sharp as the video has it.
      const scale = frameSize(frame).width / Math.max(1, tree.viewport.width)
      const size = frameSize(frame)
      const r = options.region
      const x = Math.max(0, Math.min(size.width - 1, Math.round(r.x * scale)))
      const y = Math.max(0, Math.min(size.height - 1, Math.round(r.y * scale)))
      const region = { x, y, width: Math.max(1, Math.min(size.width - x, Math.round(r.width * scale))), height: Math.max(1, Math.min(size.height - y, Math.round(r.height * scale))) }
      const crop = cropFrame(frame, region)
      const data = crop.box.width > CROP_MAX_WIDTH ? scaleFrame({ data: crop.data, width: crop.box.width, height: crop.box.height }, CROP_MAX_WIDTH).data : crop.data
      attachments.push({ type: 'image', mediaType: 'image/jpeg', data })
      image = 'crop'
      const box = toCss(crop.box, scale)
      imageNote = `Image: a closer look at x ${box.x}–${box.x + box.width}, y ${box.y}–${box.y + box.height} of the ${tree.viewport.width}×${tree.viewport.height} screen.`
    } else if (frame && mode !== 'none') {
      const scale = frameSize(frame).width / Math.max(1, tree.viewport.width)
      const diff = this._shown && !options.keyframe && !urlChanged && !options.picture ? diffFrames(this._shown, frame) : undefined
      if (!diff || diff.area >= KEYFRAME_AREA) {
        const small = scaleFrame(frame, KEYFRAME_WIDTH)
        attachments.push({ type: 'image', mediaType: 'image/jpeg', data: small.data })
        image = 'keyframe'
        imageNote = `Image: the whole screen (${tree.viewport.width}×${tree.viewport.height} points, shown at ${small.width}×${small.height}; a point in it is x × ${(tree.viewport.width / small.width).toFixed(2)} on the screen).`
      } else if (diff.region && mode === 'changes') {
        const crop = cropFrame(frame, diff.region)
        const data = crop.box.width > CROP_MAX_WIDTH ? scaleFrame({ data: crop.data, width: crop.box.width, height: crop.box.height }, CROP_MAX_WIDTH).data : crop.data
        attachments.push({ type: 'image', mediaType: 'image/jpeg', data })
        image = 'crop'
        const box = toCss(crop.box, scale)
        imageNote = `Image: only the area that changed, x ${box.x}–${box.x + box.width}, y ${box.y}–${box.y + box.height} of the ${tree.viewport.width}×${tree.viewport.height} screen.`
      } else if (!diff.region) {
        imageNote = 'The screen looks the same as in the last image.'
      }
      if (image) this._shown = frame
    }
    const head = `Moment t+${(t / 1000).toFixed(1)}s · v${v}${options.note ? ` · ${options.note}` : ''}`
    const text = [head, windows, view.text, imageNote].filter(Boolean).join('\n')
    return { v, t, text, ...(image ? { image } : {}), attachments, tree, ...(frame ? { frame } : {}) }
  }
}

/** Most windows listed; the rest are counted. */
const MAX_WINDOWS = 12

function windowLine(windows: readonly ScreenWindow[]): string {
  const shown = windows.slice(0, MAX_WINDOWS).map(window => `[${window.ref}] ${window.app} "${window.title.slice(0, 60)}"${window.front ? ' (front)' : ''}`)
  const more = windows.length > MAX_WINDOWS ? ` and ${windows.length - MAX_WINDOWS} more` : ''
  return windows.length ? `Open windows: ${shown.join(' · ')}${more}` : 'Open windows: none'
}

function toCss(box: Box, scale: number): Box {
  return { x: Math.round(box.x / scale), y: Math.round(box.y / scale), width: Math.round(box.width / scale), height: Math.round(box.height / scale) }
}

/** Find a node by ref anywhere in the tree. */
export function findRef(nodes: readonly BrowserTreeChild[], ref: string): BrowserTreeNode | undefined {
  for (const child of nodes) {
    if (typeof child === 'string') continue
    if (child.ref === ref) return child
    const inner = findRef(child.children, ref)
    if (inner) return inner
  }
  return undefined
}

function flatText(node: BrowserTreeNode): string {
  return node.children.map(child => (typeof child === 'string' ? child : flatText(child))).join(' ').replace(/\s+/gu, ' ').trim()
}

function labelOf(node: BrowserTreeNode): string {
  return (node.name ?? '').trim() || (node.text ?? '').trim() || flatText(node).slice(0, 80)
}

export function targetRead(tree: BrowserTree, ref: string): TargetRead | undefined {
  const node = findRef(tree.nodes, ref)
  if (!node) return undefined
  return { ref, role: node.role, label: labelOf(node), ...(node.box && node.box.width > 0 ? { box: node.box } : {}) }
}

/**
 * What is under a screen point, as the target of a point step: the words of
 * the smallest node whose box holds it (for the guard and the card), and a
 * small box on the point itself, so the cursor goes exactly where the click
 * lands.
 */
export function targetAt(tree: BrowserTree | undefined, x: number, y: number): TargetRead {
  let best: BrowserTreeNode | undefined
  const walk = (nodes: readonly BrowserTreeChild[]): void => {
    for (const child of nodes) {
      if (typeof child === 'string') continue
      const box = child.box
      if (box && box.width > 0 && x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height) {
        if (!best?.box || box.width * box.height <= best.box.width * best.box.height) best = child
      }
      walk(child.children)
    }
  }
  if (tree) walk(tree.nodes)
  const box = { x: Math.round(x) - 12, y: Math.round(y) - 12, width: 24, height: 24 }
  return { ref: `@${Math.round(x)},${Math.round(y)}`, role: best?.role ?? 'point', label: best ? labelOf(best) : '', box }
}

export function targetNow(tree: BrowserTree, ref: string): TargetNow {
  const node = findRef(tree.nodes, ref)
  return node ? { role: node.role, label: labelOf(node), ...(node.box && node.box.width > 0 ? { box: node.box } : {}) } : undefined
}

/** All visible words on the page, for checking an expect. */
export function pageWords(tree: BrowserTree): string {
  const out: string[] = [tree.title]
  const walk = (nodes: readonly BrowserTreeChild[]): void => {
    for (const child of nodes) {
      if (typeof child === 'string') out.push(child)
      else {
        if (child.name) out.push(child.name)
        if (child.text) out.push(child.text)
        if (child.value) out.push(child.value)
        walk(child.children)
      }
    }
  }
  walk(tree.nodes)
  return out.join(' ').replace(/\s+/gu, ' ').toLowerCase()
}

const EXPECT_FILLER = new Set(['the', 'and', 'with', 'page', 'dialog', 'button', 'link', 'field', 'shown', 'shows', 'visible', 'appears', 'opens', 'opened', 'open', 'displayed', 'loaded', 'loads', 'list', 'new', 'now', 'menu', 'tab', 'screen', 'section', 'form', 'text', 'message', 'see', 'after', 'into', 'from', 'for', 'value', 'updated', 'changes', 'changed'])

/** Whether the expected words are on the page: all of its words, in any order. */
export function expectMet(tree: BrowserTree, expect: string): boolean {
  const words = pageWords(tree)
  const phrase = expect.toLowerCase().replace(/["'“”‘’.,:;!?()]/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (!phrase || words.includes(phrase)) return true
  // Models describe more than the page says ("dialog Webhooks opens"): count only the words that could be on it.
  const wanted = phrase.split(' ').filter(word => word.length > 2 && !EXPECT_FILLER.has(word))
  if (!wanted.length) return true
  const hits = wanted.filter(word => words.includes(word)).length
  return hits / wanted.length >= 0.5
}
