import type { BrowserBox, BrowserTree, BrowserTreeChild, BrowserTreeNode } from '@tnega/browser'
import type { ComputerService, ComputerStep, ComputerTree, ComputerWindow } from '@tnega/computer'
import { webAddress, type IntentStep } from '@updraft/intent'
import type { ScreenDriver } from '@updraft/loop'

/**
 * The loop's screen on the person's own computer, through tnega's computer
 * seam (`ctx.computer`, cua-driver on Windows and macOS). Each read is the
 * window in front, as a tree whose refs (`e12`) stand for the driver's element
 * tokens and whose boxes are in screen points, the same frame as the overlay
 * and the screen video.
 */

/** Where a window's screenshot pixels land on the screen, in the overlay's points. */
export interface ScreenMap {
  /** Screen bounds of the display the overlay covers, in points. */
  display: { x: number; y: number; width: number; height: number }
  /**
   * Turns a window's bounds as the driver reports them into points. On Windows
   * the driver reports physical pixels, so this divides by the scale factor;
   * on macOS bounds are already points.
   */
  toPoints?: (value: number) => number
}

export interface ComputerDriverOptions {
  computer: ComputerService
  map: () => ScreenMap
  /** Process ids whose windows are Updraft's own (the bar, the overlay): never the target. */
  ownPids?: () => ReadonlySet<number>
  /** Opens a web address in the person's browser. */
  openUrl?: (url: string) => Promise<void>
  /** `cmd` on macOS, `ctrl` elsewhere: the modifier of select-all and the address bar. */
  primary?: 'ctrl' | 'cmd'
  /** The largest side of the screenshot the driver measures boxes in (tnega's computer-cua uses 1024). */
  shotMax?: number
}

/** One row of a parsed tree, before nesting. */
interface Row {
  depth: number
  index?: number
  role: string
  name?: string
  value?: string
  /** In the window's screenshot pixels. */
  shot?: BrowserBox
}

const ROW = /^(\s*)-\s+(?:\[(\d+)\]\s+)?(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/u
const BOX = /\s@(-?\d+),(-?\d+)\s+(\d+)x(\d+)\s*$/u
const VALUE = /\bvalue=("(?:[^"\\]|\\.)*"|\S+)/u

function unquote(value: string): string {
  if (!value.startsWith('"')) return value
  try {
    const parsed: unknown = JSON.parse(value)
    return typeof parsed === 'string' ? parsed : value.slice(1, -1)
  } catch {
    return value.slice(1, -1)
  }
}

/** The driver's indented Markdown rows as flat rows with depth. */
export function parseRows(markdown: string): Row[] {
  const rows: Row[] = []
  for (const line of markdown.split('\n')) {
    const match = ROW.exec(line)
    if (!match) continue
    const [, indent = '', index, role = '', name, restRaw = ''] = match
    let rest = restRaw
    let shot: BrowserBox | undefined
    const box = BOX.exec(rest)
    if (box) {
      shot = { x: Number(box[1]), y: Number(box[2]), width: Number(box[3]), height: Number(box[4]) }
      rest = rest.slice(0, box.index)
    }
    const value = VALUE.exec(rest)?.[1]
    rows.push({
      depth: Math.floor(indent.length / 2),
      ...(index !== undefined ? { index: Number(index) } : {}),
      role: ariaRole(role),
      ...(name !== undefined ? { name: unquote(`"${name}"`) } : {}),
      ...(value !== undefined ? { value: unquote(value) } : {}),
      ...(shot ? { shot } : {}),
    })
  }
  return rows
}

/** How screenshot pixels of a window turn into screen points. */
export interface WindowFrame {
  /** Window origin on the display, in points. */
  x: number
  y: number
  /** Points per screenshot pixel. */
  scale: number
  /** Screenshot size in pixels. */
  shotWidth: number
  shotHeight: number
}

export function windowFrame(window: ComputerWindow, map: ScreenMap, shotMax = 1024): WindowFrame {
  const toPoints = map.toPoints ?? ((value: number) => value)
  const { width, height } = window.bounds
  const shrink = Math.min(1, shotMax / Math.max(1, width, height))
  const shotWidth = Math.max(1, Math.round(width * shrink))
  const shotHeight = Math.max(1, Math.round(height * shrink))
  return {
    x: toPoints(window.bounds.x) - map.display.x,
    y: toPoints(window.bounds.y) - map.display.y,
    scale: toPoints(width) / shotWidth,
    shotWidth,
    shotHeight,
  }
}

function toScreen(box: BrowserBox, frame: WindowFrame): BrowserBox {
  return {
    x: Math.round(frame.x + box.x * frame.scale),
    y: Math.round(frame.y + box.y * frame.scale),
    width: Math.round(box.width * frame.scale),
    height: Math.round(box.height * frame.scale),
  }
}

/**
 * Accessibility roles as the loop's page view names them (ARIA): Windows UI
 * Automation and macOS AX roles mapped to the words the view knows, so fields
 * and buttons carry their refs and static text reads as text.
 */
const ROLES: Record<string, string> = {
  edit: 'textbox', textfield: 'textbox', textarea: 'textbox', axtextfield: 'textbox', axtextarea: 'textbox', axsearchfield: 'searchbox',
  pushbutton: 'button', splitbutton: 'button', axbutton: 'button', axmenubutton: 'button',
  hyperlink: 'link', axlink: 'link',
  axcheckbox: 'checkbox', radiobutton: 'radio', axradiobutton: 'radio',
  axcombobox: 'combobox', axpopupbutton: 'combobox',
  axmenuitem: 'menuitem', tabitem: 'tab', axtab: 'tab', axslider: 'slider', axheading: 'heading',
  axstatictext: 'text', statictext: 'text', static: 'text', label: 'text',
}

export function ariaRole(role: string): string {
  const key = role.toLowerCase().replace(/[^a-z]/gu, '')
  return ROLES[key] ?? key
}

/** An address bar's value, when the window in front is a browser. */
function addressOf(rows: readonly Row[]): string | undefined {
  const bar = rows.find(row => (row.role === 'textbox' || row.role === 'combobox') && /address|url|search bar|地址/iu.test(row.name ?? '') && row.value)
  return bar?.value
}

/**
 * The window's rows as the loop's tree: refs `e<N>` for rows the driver can
 * act on, boxes in screen points.
 */
export function toTree(read: ComputerTree, window: ComputerWindow, map: ScreenMap, shotMax = 1024): { tree: BrowserTree; frame: WindowFrame } {
  const frame = windowFrame(window, map, shotMax)
  const rows = parseRows(read.markdown)
  const root: BrowserTreeNode[] = []
  const stack: Array<{ depth: number; node: BrowserTreeNode }> = []
  for (const row of rows) {
    while (stack.length && (stack.at(-1)?.depth ?? -1) >= row.depth) stack.pop()
    const parent = stack.at(-1)?.node
    const siblings: BrowserTreeChild[] = parent ? parent.children : root
    // Static text is words on the screen, not a control.
    if (row.role === 'text' && row.index === undefined) {
      const words = row.value ?? row.name
      if (words) siblings.push(words)
      continue
    }
    if (row.role === 'text') {
      if (row.name ?? row.value) siblings.push({ role: 'paragraph', name: row.name ?? row.value ?? '', ...(row.shot ? { box: toScreen(row.shot, frame) } : {}), children: [] })
      continue
    }
    const node: BrowserTreeNode = {
      role: row.role,
      ...(row.name ? { name: row.name } : {}),
      ...(row.index !== undefined ? { ref: `e${row.index}` } : {}),
      ...(row.value ? { value: row.value } : {}),
      ...(row.shot ? { box: toScreen(row.shot, frame) } : {}),
      children: [],
    }
    siblings.push(node)
    stack.push({ depth: row.depth, node })
  }
  const address = addressOf(rows)
  return {
    frame,
    tree: {
      url: address ?? `app:${window.app}`,
      title: `${window.title} (${window.app})`,
      nodes: root,
      viewport: { width: map.display.width, height: map.display.height },
      scrollY: 0,
      pageHeight: map.display.height,
    },
  }
}

/** `Control+Shift+A` as the driver's chord, modifiers first. */
export function chord(key: string, primary: 'ctrl' | 'cmd' = 'ctrl'): string[] {
  return key.split('+').map(part => part.trim()).filter(Boolean).map(part => {
    const lower = part.toLowerCase()
    if (lower === 'control' || lower === 'ctrl') return 'ctrl'
    if (lower === 'meta' || lower === 'command' || lower === 'cmd') return 'cmd'
    if (lower === 'controlormeta' || lower === 'mod') return primary
    if (lower === 'alt' || lower === 'option') return 'alt'
    if (lower === 'arrowleft') return 'left'
    if (lower === 'arrowright') return 'right'
    if (lower === 'arrowup') return 'up'
    if (lower === 'arrowdown') return 'down'
    if (lower === 'escape') return 'esc'
    return lower
  })
}

interface Last {
  windowId: number
  snapshotId: string
  frame: WindowFrame
  /** Screenshot-pixel boxes by ref, for hover and scroll. */
  shots: Map<string, BrowserBox>
  /** Roles by ref, to tell a one-line field from a document. */
  roles?: Map<string, string>
}

/** Taller than this (points) is a text area or a document, not a one-line field. */
const ONE_LINE_MAX = 48

/**
 * Whether typing may replace the field's whole value (select all, then type),
 * as in the browser: only for one-line fields. In a document, select-all would
 * select the whole document, so the text goes in at the caret instead.
 */
export function replacesValue(ref: string, last: Last): boolean {
  const role = last.roles?.get(ref)
  if (role !== undefined && !['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(role)) return false
  const box = last.shots.get(ref)
  return !box || box.height * last.frame.scale <= ONE_LINE_MAX
}

/**
 * The driver's steps for one intent step, in the window it was read from.
 * Exported for tests; `navigate` and `open` are handled by the driver itself.
 */
export function computerSteps(step: Exclude<IntentStep, { do: 'wait' | 'navigate' | 'open' }>, last: Last, primary: 'ctrl' | 'cmd' = 'ctrl'): ComputerStep[] {
  const windowId = last.windowId
  const element = (ref: string): string => {
    const index = /^e(\d+)$/u.exec(ref)?.[1]
    if (index === undefined) throw new Error(`unknown ref ${ref}`)
    return `${last.snapshotId}:${index}`
  }
  const center = (ref: string | undefined): { x: number; y: number } => {
    const box = ref ? last.shots.get(ref) : undefined
    if (box) return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
    return { x: Math.round(last.frame.shotWidth / 2), y: Math.round(last.frame.shotHeight / 2) }
  }
  switch (step.do) {
    case 'click': return [{ op: 'click', windowId, element: element(step.ref), ...(step.double ? { count: 2 } : {}) }]
    case 'hover': return [{ op: 'hover', windowId, ...center(step.ref) }]
    case 'type': return [
      { op: 'click', windowId, element: element(step.ref) },
      // A one-line field's value is replaced, as in the browser; a document is typed into at the caret.
      ...(replacesValue(step.ref, last) ? [{ op: 'key' as const, windowId, keys: [primary, 'a'] }] : []),
      { op: 'type', windowId, text: step.text },
      ...(step.submit ? [{ op: 'key' as const, windowId, keys: ['enter'] }] : []),
    ]
    case 'select': return [
      { op: 'click', windowId, element: element(step.ref) },
      { op: 'type', windowId, text: step.values[0] ?? '' },
      { op: 'key', windowId, keys: ['enter'] },
    ]
    case 'press': return [{ op: 'key', windowId, keys: chord(step.key, primary) }]
    case 'scroll': return [{ op: 'scroll', windowId, direction: step.deltaY >= 0 ? 'down' : 'up', amount: Math.max(1, Math.round(Math.abs(step.deltaY) / 120)), ...center(undefined) }]
    case 'back': return [{ op: 'key', windowId, keys: primary === 'cmd' ? ['cmd', '['] : ['alt', 'left'] }]
  }
}

export function computerDriver(options: ComputerDriverOptions): ScreenDriver & { front(signal?: AbortSignal): Promise<ComputerWindow | undefined> } {
  const { computer } = options
  const primary = options.primary ?? 'ctrl'
  const shotMax = options.shotMax ?? 1024
  let last: Last | undefined

  async function front(signal?: AbortSignal): Promise<ComputerWindow | undefined> {
    const own = options.ownPids?.() ?? new Set<number>()
    const windows = await computer.windows(signal ? { signal } : {})
    return windows.find(window => window.onScreen && !own.has(window.pid) && window.bounds.width > 40 && window.bounds.height > 40)
  }

  return {
    front,
    async tree(signal) {
      const map = options.map()
      const window = await front(signal)
      if (!window) {
        last = undefined
        return { url: 'app:desktop', title: 'Desktop', nodes: ['No window is open.'], viewport: { width: map.display.width, height: map.display.height }, scrollY: 0, pageHeight: map.display.height }
      }
      const read = await computer.tree(window.id, { frames: true, ...(signal ? { signal } : {}) })
      const { tree, frame } = toTree(read, window, map, shotMax)
      const shots = new Map<string, BrowserBox>()
      const roles = new Map<string, string>()
      for (const row of parseRows(read.markdown)) {
        if (row.index === undefined) continue
        roles.set(`e${row.index}`, row.role)
        if (row.shot) shots.set(`e${row.index}`, row.shot)
      }
      last = { windowId: window.id, snapshotId: read.snapshotId, frame, shots, roles }
      return tree
    },
    async act(step, signal) {
      const call = signal ? { signal } : {}
      if (step.do === 'open') {
        const result = await computer.act({ op: 'launch', app: step.app }, call)
        return { note: result.note }
      }
      if (step.do === 'navigate') {
        // Only web addresses, never a file or another app's scheme.
        const address = webAddress(step.url)
        if (!address) throw new Error(`${step.url} is not a web address`)
        if (options.openUrl) {
          await options.openUrl(address.href)
          return { note: `opened ${address.href} in the browser` }
        }
        if (!last) throw new Error('no window to navigate in')
        const windowId = last.windowId
        const result = await computer.act({ op: 'steps', windowId, steps: [
          { op: 'key', windowId, keys: [primary, 'l'] },
          { op: 'type', windowId, text: address.href },
          { op: 'key', windowId, keys: ['enter'] },
        ] }, call)
        return { note: result.note }
      }
      if (!last) throw new Error('read the screen before acting')
      const steps = computerSteps(step, last, primary)
      const result = steps.length === 1 && steps[0]
        ? await computer.act(steps[0], call)
        : await computer.act({ op: 'steps', windowId: last.windowId, steps }, call)
      return result.note ? { note: result.note } : {}
    },
  }
}
