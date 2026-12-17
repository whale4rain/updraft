import { describe, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import { ComputerService, type ComputerAction, type ComputerActionResult, type ComputerScreenshot, type ComputerTree, type ComputerTreeOptions, type ComputerWindow } from '@tnega/computer'
import { ariaRole, chord, computerDriver, computerSteps, parseRows, toScreen, toTree, windowFrame } from '../src/index.js'

const MARKDOWN = [
  '- [0] Window "Team settings"',
  '  - [1] Edit "Address and search bar" value="https://team.test/settings" @100,10 400x20',
  '  - Group "Hooks"',
  '    - [2] Button "Save hook" [actions=[invoke]] @50,100 20x10',
  '    - [3] Edit "URL" @50,60 200x16',
  '    - StaticText "Saved https://hook.test"',
].join('\n')

// Window 2048x1280 physical px at 200%: 1024x640 points; screenshot capped at 1024 px.
const WINDOW: ComputerWindow = { id: 7, pid: 10, app: 'chrome.exe', title: 'Team', bounds: { x: 200, y: 100, width: 2048, height: 1280 }, onScreen: true }
const OWN: ComputerWindow = { id: 1, pid: 99, app: 'Updraft.exe', title: 'Updraft', bounds: { x: 0, y: 0, width: 3840, height: 2160 }, onScreen: true }
const MAP = { display: { x: 0, y: 0, width: 1920, height: 1080 }, toPoints: (value: number) => value / 2 }

class FakeComputer extends ComputerService {
  performed: ComputerAction[] = []
  reads: Array<ComputerTreeOptions | undefined> = []
  markdown = MARKDOWN
  async windows(): Promise<ComputerWindow[]> {
    return [OWN, WINDOW]
  }
  async screenshot(): Promise<ComputerScreenshot> {
    throw new Error('not used')
  }
  async zoom(): Promise<ComputerScreenshot> {
    throw new Error('not used')
  }
  override async tree(windowId: number, options?: ComputerTreeOptions): Promise<ComputerTree> {
    this.reads.push(options)
    return { windowId, app: 'chrome.exe', title: 'Team', snapshotId: 's9', markdown: this.markdown, total: 4, returned: 4, truncated: false }
  }
  protected async runAction(action: ComputerAction): Promise<ComputerActionResult> {
    this.performed.push(action)
    return { note: `${action.op} done` }
  }
}

describe('computer driver', () => {
  it('reads indented rows with refs, values and boxes', () => {
    const rows = parseRows(MARKDOWN)
    expect(rows).toHaveLength(6)
    expect(rows[1]).toMatchObject({ depth: 1, index: 1, role: 'textbox', name: 'Address and search bar', value: 'https://team.test/settings', shot: { x: 100, y: 10, width: 400, height: 20 } })
    expect(rows[2]).toMatchObject({ depth: 1, role: 'group', name: 'Hooks' })
    expect(rows[2]?.index).toBeUndefined()
    expect(rows[3]).toMatchObject({ depth: 2, index: 2, role: 'button', name: 'Save hook' })
  })

  it('nests rows into a tree in screen points, with the address as its url', () => {
    const { tree, frame } = toTree({ windowId: 7, app: 'chrome.exe', title: 'Team', snapshotId: 's9', markdown: MARKDOWN, total: 4, returned: 4, truncated: false }, WINDOW, MAP)
    // 2048 px wide window in a 1024 px screenshot, at 200%: one screenshot pixel is one point.
    expect(frame).toMatchObject({ x: 100, y: 50, scale: 1, shotWidth: 1024, shotHeight: 640 })
    expect(tree.url).toBe('https://team.test/settings')
    expect(tree.viewport).toEqual({ width: 1920, height: 1080 })
    const top = tree.nodes[0]
    if (!top || typeof top === 'string') throw new Error('no window row')
    const group = top.children[1]
    if (!group || typeof group === 'string') throw new Error('no group')
    expect(group.children[0]).toMatchObject({ role: 'button', name: 'Save hook', ref: 'e2', box: { x: 150, y: 150, width: 20, height: 10 } })
    // Fields read as textboxes, so they carry their refs; static text is words.
    expect(group.children[1]).toMatchObject({ role: 'textbox', name: 'URL', ref: 'e3' })
    expect(group.children[2]).toBe('Saved https://hook.test')
  })

  it('reads the window in front that is not Updraft, and acts with element tokens', async () => {
    const computer = new FakeComputer(new Context())
    const driver = computerDriver({ computer, map: () => MAP, ownPids: () => new Set([99]) })
    const tree = await driver.tree()
    expect(tree.title).toBe('Team (chrome.exe)')
    expect(computer.reads[0]).toMatchObject({ frames: true })
    await driver.act({ do: 'click', ref: 'e2' })
    expect(computer.performed[0]).toEqual({ op: 'click', windowId: 7, element: 's9:2' })
    await driver.act({ do: 'type', ref: 'e3', text: 'https://hook.test', submit: true })
    expect(computer.performed[1]).toEqual({ op: 'steps', windowId: 7, steps: [
      { op: 'click', windowId: 7, element: 's9:3' },
      { op: 'key', windowId: 7, keys: ['ctrl', 'a'] },
      { op: 'type', windowId: 7, text: 'https://hook.test' },
      { op: 'key', windowId: 7, keys: ['enter'] },
    ] })
    await driver.act({ do: 'hover', ref: 'e2' })
    expect(computer.performed[2]).toEqual({ op: 'hover', windowId: 7, x: 60, y: 105 })
    await driver.act({ do: 'open', app: 'Notepad' })
    expect(computer.performed[3]).toEqual({ op: 'launch', app: 'Notepad' })
  })

  it('opens addresses in the browser when the app gives a way', async () => {
    const computer = new FakeComputer(new Context())
    const opened: string[] = []
    const driver = computerDriver({ computer, map: () => MAP, openUrl: async url => { opened.push(url) } })
    await driver.act({ do: 'navigate', url: 'example.test/a' })
    expect(opened).toEqual(['https://example.test/a'])
    // Never a file or another app's scheme, even after a Go.
    await expect(driver.act({ do: 'navigate', url: 'file:///C:/setup.exe' })).rejects.toThrow('not a web address')
    expect(opened).toHaveLength(1)
    expect(computer.performed).toEqual([])
  })

  it('types into a document at the caret instead of replacing it all', async () => {
    const computer = new FakeComputer(new Context())
    computer.markdown = '- [4] Document "notes.txt" @0,40 1000x600\n'
    const driver = computerDriver({ computer, map: () => MAP, ownPids: () => new Set([99]) })
    await driver.tree()
    await driver.act({ do: 'type', ref: 'e4', text: 'call Ana' })
    expect(computer.performed[0]).toEqual({ op: 'steps', windowId: 7, steps: [
      { op: 'click', windowId: 7, element: 's9:4' },
      { op: 'type', windowId: 7, text: 'call Ana' },
    ] })
  })

  it('names Windows and macOS roles the way the page view does', () => {
    expect(['Edit', 'AXTextField', 'AXButton', 'Hyperlink', 'AXStaticText', 'TabItem', 'AXPopUpButton'].map(ariaRole)).toEqual(['textbox', 'textbox', 'button', 'link', 'text', 'tab', 'combobox'])
  })

  it('names keys the way the driver does', () => {
    expect(chord('Control+Shift+ArrowLeft')).toEqual(['ctrl', 'shift', 'left'])
    expect(chord('ControlOrMeta+L', 'cmd')).toEqual(['cmd', 'l'])
    expect(chord('Escape')).toEqual(['esc'])
    // macOS calls it Return; there Enter is the keypad key.
    expect(chord('Enter', 'cmd')).toEqual(['return'])
    expect(chord('Enter')).toEqual(['enter'])
    const last = { windowId: 7, snapshotId: 's9', frame: windowFrame(WINDOW, MAP), shots: new Map(), roles: new Map([['e3', 'textbox']]) }
    expect(computerSteps({ do: 'type', ref: 'e3', text: 'hi', submit: true }, last, 'cmd').at(-1)).toEqual({ op: 'key', windowId: 7, keys: ['return'] })
  })

  it('places boxes by the screenshot the driver measured, as on a Retina Mac', () => {
    // An 800x600 point window captured at 2x, then capped: 1024x768 px for 800x600 points.
    const mac: ComputerWindow = { ...WINDOW, bounds: { x: 100, y: 50, width: 800, height: 600 } }
    const map = { display: { x: 0, y: 0, width: 1440, height: 900 } }
    const read = { windowId: 7, app: 'Safari', title: 'Team', snapshotId: 's9', markdown: '- [5] AXButton "Save" @512,384 128x64', total: 1, returned: 1, truncated: false, frame: { width: 1024, height: 768 } }
    const { tree } = toTree(read, mac, map)
    const button = tree.nodes[0]
    if (!button || typeof button === 'string') throw new Error('no button')
    // Half the window across and down, 100x50 points: not 512 points in, as a 1:1 guess would say.
    expect(button.box).toEqual({ x: 500, y: 350, width: 100, height: 50 })
  })

  it('cuts boxes to the window and the screen, and drops ones outside both', () => {
    const frame = { x: 1300, y: 800, scale: 1, shotWidth: 400, shotHeight: 300 }
    const display = { width: 1440, height: 900 }
    // Past the window's own edge and the screen's: kept only where both overlap.
    expect(toScreen({ x: 100, y: 50, width: 600, height: 400 }, frame, display)).toEqual({ x: 1400, y: 850, width: 40, height: 50 })
    expect(toScreen({ x: -50, y: -50, width: 10, height: 10 }, frame, display)).toBeUndefined()
    expect(toScreen({ x: 200, y: 200, width: 10, height: 10 }, frame, display)).toBeUndefined()
  })

  it('lists open windows without its own, and brings an opened app to the front', async () => {
    const ctx = new Context()
    const computer = new FakeComputer(ctx)
    const driver = computerDriver({ computer, map: () => MAP, ownPids: () => new Set([99]) })
    expect(await driver.windows?.()).toEqual([{ ref: 'w7', app: 'chrome.exe', title: 'Team', front: true }])
    await driver.act({ do: 'focus', window: 'w7' })
    await driver.act({ do: 'open', app: 'Chrome' })
    expect(computer.performed).toEqual([{ op: 'focus', windowId: 7 }, { op: 'launch', app: 'Chrome' }, { op: 'focus', windowId: 7 }])
    await expect(driver.act({ do: 'focus', window: 'w3' })).rejects.toThrow(/not open/)
  })
})
