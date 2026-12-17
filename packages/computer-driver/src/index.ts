import type { BrowserBox, BrowserTree, BrowserTreeChild, BrowserTreeNode } from '@tnega/browser'
import type { ComputerService, ComputerStep, ComputerTree, ComputerWindow } from '@tnega/computer'
import { webAddress, type IntentStep } from '@updraft/intent'
import type { ScreenDriver, ScreenWindow } from '@updraft/loop'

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

/**
 * `shot` is the size of the screenshot the boxes were measured in, as the
 * driver reports it. Without it the size is guessed from the window's bounds,
 * which is wrong on Retina (captured at 2x): boxes would land too far right and
 * down, and too big.
 */
export function windowFrame(window: ComputerWindow, map: ScreenMap, shotMax = 1024, shot?: { width: number; height: number }): WindowFrame {
  const toPoints = map.toPoints ?? ((value: number) => value)
  const { width, height } = window.bounds
  const shrink = Math.min(1, shotMax / Math.max(1, width, height))
  const shotWidth = shot && shot.width > 0 ? shot.width : Math.max(1, Math.round(width * shrink))
  const shotHeight = shot && shot.height > 0 ? shot.height : Math.max(1, Math.round(height * shrink))
  return {
    x: toPoints(window.bounds.x) - map.display.x,
    y: toPoints(window.bounds.y) - map.display.y,
    scale: toPoints(width) / shotWidth,
    shotWidth,
    shotHeight,
  }
}

/**
 * A screenshot box in screen points, cut to the window and the display: a box
 * the driver reports outside them (an off-screen row, a scrolled-away item)
 * is no place to aim at, and the overlay must never draw past the screen.
 * Undefined when nothing of it is left.
 */
export function toScreen(box: BrowserBox, frame: WindowFrame, display?: { width: number; height: number }): BrowserBox | undefined {
  const x1 = Math.max(0, box.x) * frame.scale
  const y1 = Math.max(0, box.y) * frame.scale
  const x2 = Math.min(frame.shotWidth, box.x + box.width) * frame.scale
  const y2 = Math.min(frame.shotHeight, box.y + box.height) * frame.scale
  let left = frame.x + x1
  let top = frame.y + y1
  let right = frame.x + x2
  let bottom = frame.y + y2
  if (display) {
    left = Math.max(0, left)
    top = Math.max(0, top)
    right = Math.min(display.width, right)
    bottom = Math.min(display.height, bottom)
  }
  if (right - left < 1 || bottom - top < 1) return undefined
  return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) }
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
  const frame = windowFrame(window, map, shotMax, read.frame)
  const display = { width: map.display.width, height: map.display.height }
  const place = (shot: BrowserBox | undefined): { box?: BrowserBox } => {
    const box = shot ? toScreen(shot, frame, display) : undefined
    return box ? { box } : {}
  }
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
      if (row.name ?? row.value) siblings.push({ role: 'paragraph', name: row.name ?? row.value ?? '', ...place(row.shot), children: [] })
      continue
    }
    const node: BrowserTreeNode = {
      role: row.role,
      ...(row.name ? { name: row.name } : {}),
      ...(row.index !== undefined ? { ref: `e${row.index}` } : {}),
      ...(row.value ? { value: row.value } : {}),
      ...place(row.shot),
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
    // macOS names the key Return; Enter is the keypad key there.
    if (lower === 'enter' || lower === 'return') return primary === 'cmd' ? 'return' : 'enter'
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
/**
 * A screen point (the overlay's and the moment's frame) as a pixel of the
 * front window's screenshot, which is where pointer input is aimed. A point
 * outside that window cannot be reached through it.
 */
export function shotPoint(x: number, y: number, frame: WindowFrame): { x: number; y: number } {
  const px = Math.round((x - frame.x) / frame.scale)
  const py = Math.round((y - frame.y) / frame.scale)
  if (px < 0 || py < 0 || px >= frame.shotWidth || py >= frame.shotHeight) {
    throw new Error(`${Math.round(x)}, ${Math.round(y)} is outside the window in front; focus the window there first`)
  }
  return { x: px, y: py }
}

export function computerSteps(step: Exclude<IntentStep, { do: 'wait' | 'navigate' | 'open' | 'focus' | 'run' | 'look' }>, last: Last, primary: 'ctrl' | 'cmd' = 'ctrl'): ComputerStep[] {
  const windowId = last.windowId
  const enter = primary === 'cmd' ? 'return' : 'enter'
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
      ...(step.submit ? [{ op: 'key' as const, windowId, keys: [enter] }] : []),
    ]
    case 'select': return [
      { op: 'click', windowId, element: element(step.ref) },
      { op: 'type', windowId, text: step.values[0] ?? '' },
      { op: 'key', windowId, keys: [enter] },
    ]
    case 'press': return [{ op: 'key', windowId, keys: chord(step.key, primary) }]
    case 'scroll': return [{ op: 'scroll', windowId, direction: step.deltaY >= 0 ? 'down' : 'up', amount: Math.max(1, Math.round(Math.abs(step.deltaY) / 120)), ...center(undefined) }]
    case 'back': return [{ op: 'key', windowId, keys: primary === 'cmd' ? ['cmd', '['] : ['alt', 'left'] }]
    case 'click_at': return [{ op: 'click', windowId, ...shotPoint(step.x, step.y, last.frame), ...(step.right ? { button: 'right' as const } : {}), ...(step.double ? { count: 2 } : {}) }]
    case 'move': return [{ op: 'hover', windowId, ...shotPoint(step.x, step.y, last.frame) }]
    case 'drag': return [{ op: 'drag', windowId, from: shotPoint(step.x, step.y, last.frame), to: shotPoint(step.toX, step.toY, last.frame) }]
  }
}

/** Ref of a window in the list the model sees. */
export function windowRef(window: Pick<ComputerWindow, 'id'>): string {
  return `w${window.id}`
}

export function computerDriver(options: ComputerDriverOptions): ScreenDriver & { front(signal?: AbortSignal): Promise<ComputerWindow | undefined> } {
  const { computer } = options
  const primary = options.primary ?? 'ctrl'
  const shotMax = options.shotMax ?? 1024
  let last: Last | undefined

  /** Windows the agent may use, front first: on screen, big enough, not Updraft's own. */
  async function usable(signal?: AbortSignal): Promise<ComputerWindow[]> {
    const own = options.ownPids?.() ?? new Set<number>()
    const windows = await computer.windows(signal ? { signal } : {})
    return windows.filter(window => window.onScreen && !own.has(window.pid) && window.bounds.width > 40 && window.bounds.height > 40)
  }

  async function front(signal?: AbortSignal): Promise<ComputerWindow | undefined> {
    return (await usable(signal))[0]
  }

  /** Bring a window forward; a launch leaves its app in the background. */
  async function focus(windowId: number, signal?: AbortSignal): Promise<string> {
    const result = await computer.act({ op: 'focus', windowId }, signal ? { signal } : {})
    return result.note
  }

  return {
    front,
    async windows(signal): Promise<ScreenWindow[]> {
      return (await usable(signal)).map((window, index) => ({ ref: windowRef(window), app: window.app, title: window.title, front: index === 0 }))
    },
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
        const name = step.app.toLowerCase().replace(/\.(exe|app)$/u, '')
        const opened = result.windowId ?? (await usable(signal)).find(window => window.app.toLowerCase().includes(name) || window.title.toLowerCase().includes(name))?.id
        if (opened !== undefined) await focus(opened, signal)
        return { note: opened !== undefined ? `${result.note}; it is in front` : result.note }
      }
      if (step.do === 'focus') {
        const id = Number(/^w(\d+)$/u.exec(step.window)?.[1])
        const window = (await usable(signal)).find(item => item.id === id)
        if (!window) throw new Error(`window ${step.window} is not open; read the window list again`)
        await focus(window.id, signal)
        return { note: `${window.app} is in front` }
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
          { op: 'key', windowId, keys: [primary === 'cmd' ? 'return' : 'enter'] },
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
