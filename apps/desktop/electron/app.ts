import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, session, shell, systemPreferences, type Display } from 'electron'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { CHANNELS, type LeaseOwner, type ScreenProblem, type StateMessage } from './bridge.js'
import { HumanWatch } from './human.js'
import type { Runtime, RuntimeOptions } from './runtime.js'
import { readKey, readShortcuts, saveKey } from './settings.js'

/**
 * Updraft on the person's screen. Three windows, none of them a web page you
 * browse:
 *
 * - the **overlay**: see-through, click-through, over the whole display; it
 *   draws the agent's cursor, its target and the edge glow while it works;
 * - the **bar**: a small floating pill to type or talk to Updraft, with the
 *   step waiting for Go above it;
 * - the **capture** window: hidden; it turns the screen video into frames.
 *
 * Updraft's own windows are kept out of screen capture (Windows and macOS),
 * so the agent never sees its own cursor.
 */

const here = fileURLToPath(new URL('.', import.meta.url))
const page = (name: string): string => join(here, 'renderer', 'pages', `${name}.html`)
const preload = join(here, 'preload.cjs')

const BAR_WIDTH = 560
const BAR_MARGIN = 28

let overlay: BrowserWindow | undefined
let bar: BrowserWindow | undefined
let capture: BrowserWindow | undefined
let runtime: Runtime | undefined
let display: Display | undefined

function secure(): Electron.WebPreferences {
  return { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
}

function send(message: StateMessage): void {
  for (const window of [overlay, bar]) if (window && !window.isDestroyed()) window.webContents.send(CHANNELS.state, message)
}

let overlayOrigin: { x: number; y: number } | undefined

function createOverlay(target: Display): BrowserWindow {
  const window = new BrowserWindow({
    ...target.bounds,
    // macOS moves a window below the menu bar unless it may be larger than the screen.
    enableLargerThanScreen: true,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    title: 'Updraft overlay',
    webPreferences: secure(),
  })
  window.setIgnoreMouseEvents(true)
  window.setAlwaysOnTop(true, 'screen-saver')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  window.setContentProtection(true)
  void window.loadFile(page('overlay'))
  window.once('ready-to-show', () => {
    window.setBounds(target.bounds)
    window.showInactive()
    // Whatever the OS did with it, the overlay draws in the display's points.
    const placed = window.getBounds()
    overlayOrigin = { x: placed.x - target.bounds.x, y: placed.y - target.bounds.y }
    send({ type: 'overlay', ...overlayOrigin })
  })
  return window
}

function createBar(target: Display): BrowserWindow {
  const area = target.workArea
  const window = new BrowserWindow({
    width: BAR_WIDTH,
    height: 72,
    x: Math.round(area.x + (area.width - BAR_WIDTH) / 2),
    y: area.y + area.height - 72 - BAR_MARGIN,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    title: 'Updraft',
    webPreferences: secure(),
  })
  window.setAlwaysOnTop(true, 'screen-saver', 1)
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  window.setContentProtection(true)
  void window.loadFile(page('bar'))
  window.once('ready-to-show', () => window.show())
  window.on('move', () => sendBar())
  return window
}

function sendBar(): void {
  if (!bar || !display || bar.isDestroyed()) return
  const bounds = bar.getBounds()
  send({ type: 'bar', x: bounds.x + bounds.width / 2 - display.bounds.x, y: bounds.y - display.bounds.y })
}

function createCapture(): BrowserWindow {
  const window = new BrowserWindow({
    show: false,
    width: 320,
    height: 200,
    skipTaskbar: true,
    title: 'Updraft capture',
    webPreferences: { ...secure(), backgroundThrottling: false },
  })
  void window.loadFile(page('capture'))
  return window
}

/** Enter lets the step that waits for the person run (Go, or run a review now); only while one waits. */
function syncEnter(waiting: string | undefined, lease: LeaseOwner): void {
  const want = waiting !== undefined && lease !== 'human'
  const has = globalShortcut.isRegistered('Enter')
  if (want && !has) {
    globalShortcut.register('Enter', () => {
      // In the bar, Enter still sends what the person typed; the bar decides.
      if (bar && !bar.isDestroyed() && bar.isFocused()) {
        send({ type: 'shortcut', action: 'enter' })
        return
      }
      const ready = runtime?.agent.intents().find(intent => intent.state === 'ready' && intent.risk !== 'low')
      if (ready) runtime?.agent.go(ready.id)
    })
  } else if (!want && has) {
    globalShortcut.unregister('Enter')
  }
}

/** Escape cancels the step that is Ready, or stops the agent; only while the agent has the screen. */
function syncShortcuts(status: string, lease: LeaseOwner): void {
  const agentBusy = ['thinking', 'acting', 'waiting-go', 'compacting'].includes(status) && lease !== 'human'
  const has = globalShortcut.isRegistered('Escape')
  if (agentBusy && !has) {
    globalShortcut.register('Escape', () => {
      const ready = runtime?.agent.intents().find(intent => intent.state === 'ready')
      if (ready) runtime?.agent.cancel(ready.id)
      else runtime?.agent.stop()
    })
  } else if (!agentBusy && has) {
    globalShortcut.unregister('Escape')
  }
}

const SCREEN_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'

/** The last screen problem, for a page that says hello after it was sent. */
let screenIssue: ScreenProblem | undefined

/** Words for a screen that cannot be seen, with the fix where the OS has one. */
function screenProblem(detail: string): StateMessage {
  const mac = process.platform === 'darwin'
  screenIssue = {
    problem: mac
      ? 'Updraft cannot see your screen. Allow it under Screen Recording in System Settings, then quit and open Updraft again.'
      : `Updraft cannot see your screen: ${detail}`,
    settings: mac,
  }
  return { type: 'screen', ...screenIssue }
}

/** Show the bar and put the cursor in it, or hide it when it already has the keyboard. */
function toggleBar(): void {
  if (!bar || bar.isDestroyed()) return
  if (bar.isVisible() && !bar.isMinimized() && bar.isFocused()) {
    bar.hide()
    return
  }
  showBar()
}

function showBar(): void {
  if (!bar || bar.isDestroyed()) return
  if (bar.isMinimized()) bar.restore()
  bar.show()
  bar.focus()
}

/** Opens Updraft's windows on the primary display and wires them to a runtime. */
export async function startApp(createRuntime: (options: RuntimeOptions) => Promise<Runtime>): Promise<void> {
  display = screen.getPrimaryDisplay()
  const primary = display

  // Screen video for the capture window, and the microphone for the bar; nothing else.
  // Without the permission (macOS), the sources call fails: the capture page must hear no, not wait forever.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then(sources => {
      const source = sources.find(item => item.display_id === String(primary.id)) ?? sources[0]
      if (!source) send(screenProblem('no screen to record'))
      callback(source ? { video: source } : {})
    }).catch((error: unknown) => {
      send(screenProblem(error instanceof Error ? error.message : String(error)))
      callback({})
    })
  })
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const ours = contents === bar?.webContents || contents === capture?.webContents
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes ?? [] : []
    callback(ours && permission === 'media' && mediaTypes.every(type => type === 'audio'))
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission) => permission === 'media' && contents === bar?.webContents)

  // The pages may load before the runtime is ready: every handler is in place first, and
  // each page asks for its first state (`hello`) once it is listening.
  let resolveReady: (value: Runtime) => void = () => {}
  const ready = new Promise<Runtime>(resolve => { resolveReady = resolve })
  let status = 'idle'
  let lease: LeaseOwner = 'none'
  const greet = async (): Promise<StateMessage> => {
    const current = await ready
    return {
      type: 'hello',
      status: current.agent.status,
      intents: current.agent.intents(),
      lease: current.agent.lease.owner,
      needsKey: !(await readKey()),
      voices: await current.voices(),
      ...(screenIssue ? { screen: screenIssue } : {}),
      ...(overlayOrigin ? { origin: overlayOrigin } : {}),
    }
  }
  ipcMain.handle(CHANNELS.hello, async () => {
    const message = await greet()
    setTimeout(sendBar, 0)
    return message
  })
  ipcMain.on(CHANNELS.tell, (_event, text: string) => { if (text.trim()) runtime?.agent.tell(text.trim()) })
  ipcMain.on(CHANNELS.cancel, (_event, id: string | undefined) => runtime?.agent.cancel(id))
  ipcMain.on(CHANNELS.go, (_event, id: string, allowSite: boolean) => runtime?.agent.go(id, { allowSite }))
  ipcMain.on(CHANNELS.resume, () => runtime?.agent.resume())
  ipcMain.on(CHANNELS.stop, () => runtime?.agent.stop())
  ipcMain.on(CHANNELS.hide, () => bar?.hide())
  ipcMain.on(CHANNELS.quit, () => app.quit())
  ipcMain.on(CHANNELS.barSize, (_event, width: number, height: number) => {
    if (!bar || bar.isDestroyed() || !display) return
    const area = display.workArea
    const old = bar.getBounds()
    const w = Math.max(320, Math.min(Math.round(width), area.width))
    const h = Math.max(48, Math.min(Math.round(height), area.height))
    if (w === old.width && h === old.height) return
    // The bar grows upward: its bottom edge stays where the person put it.
    bar.setBounds({ x: Math.round(old.x + (old.width - w) / 2), y: old.y + old.height - h, width: w, height: h })
  })
  ipcMain.handle(CHANNELS.setKey, async (_event, key: string) => {
    const saved = await saveKey(key)
    if (saved) send({ type: 'key', needsKey: false })
    return saved
  })
  ipcMain.on(CHANNELS.changeKey, () => send({ type: 'key', needsKey: true }))
  ipcMain.on(CHANNELS.openScreenSettings, () => {
    if (process.platform === 'darwin') void shell.openExternal(SCREEN_SETTINGS)
  })
  ipcMain.handle(CHANNELS.transcribe, async (_event, wav: Uint8Array) => (await ready).transcribe(wav))
  ipcMain.handle(CHANNELS.speak, async (event, text: string) => (await ready).speak(text, message => {
    if (!event.sender.isDestroyed()) event.sender.send(CHANNELS.speech, message)
  }))
  ipcMain.on(CHANNELS.stopSpeaking, () => runtime?.stopSpeaking())
  ipcMain.on(CHANNELS.frame, (event, jpeg: Uint8Array, width: number, height: number) => {
    if (event.sender === capture?.webContents) runtime?.frame(jpeg, width, height)
  })
  ipcMain.on(CHANNELS.captureFailed, (event, message: string) => {
    if (event.sender === capture?.webContents) send(screenProblem(message))
  })

  overlay = createOverlay(primary)
  bar = createBar(primary)
  capture = createCapture()

  runtime = await createRuntime({
    apiKey: () => readKey(),
    display: () => primary,
    ownPids: () => new Set([process.pid, ...app.getAppMetrics().map(metric => metric.pid)]),
    openUrl: url => shell.openExternal(url),
    platform: process.platform,
    logDir: join(app.getPath('userData'), 'sessions'),
    reportDir: process.env.UPDRAFT_REPORT_DIR ?? join(app.getPath('userData'), 'reports'),
  })
  const current = runtime
  const agent = current.agent
  const waitingId = (): string | undefined => agent.intents().find(intent => intent.state === 'ready' && intent.risk !== 'low')?.id
  agent.on(event => {
    if (event.type === 'status') {
      status = event.status
      syncShortcuts(status, lease)
    }
    if (event.type === 'intent') syncEnter(waitingId(), lease)
    send({ type: 'loop', event })
  })
  agent.lease.subscribe(owner => {
    lease = owner
    syncShortcuts(status, lease)
    syncEnter(waitingId(), lease)
    send({ type: 'lease', owner })
  })

  let hookLive = false
  const human = new HumanWatch({
    // Not the whole lease: while a step only waits as Ready, the person's input must still win.
    agentActing: () => current.sendingInput(),
    agentLastInput: () => current.lastInputAt(),
    // With the hook, clicks and keys say who has the computer; a move to the bar to press Go is not taking over.
    movesTakeOver: () => !hookLive && status !== 'waiting-go' && status !== 'asking',
    bar: () => (bar && !bar.isDestroyed() ? bar.getBounds() : undefined),
    barFocused: () => !!bar && !bar.isDestroyed() && bar.isFocused(),
    onHuman: kind => {
      if (!['idle', 'done', 'error'].includes(status)) agent.humanInput(kind)
    },
  })
  const poll = setInterval(() => human.pointer(screen.getCursorScreenPoint()), 60)
  const hook = await current.inputHook(kind => human.input(kind, screen.getCursorScreenPoint()))
  hookLive = hook.live
  app.on('will-quit', () => {
    clearInterval(poll)
    hook.stop()
  })
  resolveReady(current)

  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied') send(screenProblem('not allowed'))

  const shortcuts = await readShortcuts()
  const bind = (accelerator: string, run: () => void): void => {
    try {
      if (!globalShortcut.register(accelerator, run)) console.warn(`Updraft: ${accelerator} is taken by another app`)
    } catch (error) {
      console.warn(`Updraft: ${accelerator} is not a shortcut (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  bind(shortcuts.toggle, toggleBar)
  bind(shortcuts.talk, () => {
    showBar()
    send({ type: 'shortcut', action: 'talk' })
  })
}

/** Run Updraft as the app: one instance, quit with its last window. */
export function runApp(createRuntime: (options: RuntimeOptions) => Promise<Runtime>): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
  } else {
    app.on('second-instance', showBar)
    app.whenReady().then(() => startApp(createRuntime)).catch(error => {
      console.error(error)
      app.quit()
    })
    app.on('will-quit', () => {
      globalShortcut.unregisterAll()
      void runtime?.close()
    })
    app.on('window-all-closed', () => app.quit())
  }
}
