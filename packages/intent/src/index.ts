import type { Box, TargetRead } from '@updraft/versions'

/**
 * An intent is one action the model wants to take, shown before it runs:
 * its target, a reason and what it expects to see after. The runner moves it
 * through the lifecycle; the person can cancel it while it is Ready.
 */

export type IntentStep =
  | { do: 'click'; ref: string; double?: boolean }
  | { do: 'hover'; ref: string }
  | { do: 'type'; ref: string; text: string; submit?: boolean }
  | { do: 'select'; ref: string; values: string[] }
  | { do: 'press'; key: string }
  | { do: 'scroll'; deltaY: number }
  | { do: 'navigate'; url: string }
  | { do: 'back' }
  /** Start or bring forward an app by its name (desktop only). */
  | { do: 'open'; app: string }
  /** Bring an open window to the front by its ref from the window list, e.g. w12 (desktop only). */
  | { do: 'focus'; window: string }
  /** Run a shell command and read its output (desktop only). */
  | { do: 'run'; command: string }
  | { do: 'wait'; ms: number }

export type IntentState = 'proposed' | 'ready' | 'running' | 'done' | 'cancelled' | 'stale' | 'failed'

export type Risk = 'low' | 'high'

export interface Intent {
  id: string
  /** Intents sent in one model reply share a chunk. */
  chunk: number
  step: IntentStep
  /** A few words on why, from the model. */
  why: string
  /** Text the model expects on the screen after this step. */
  expect?: string
  risk: Risk
  /** Why the guard chose the risk, when it raised it. */
  riskWhy?: string
  /** The screen version the model looked at. */
  basedOn: number
  target?: TargetRead
  state: IntentState
  /** Why it ended as cancelled, stale or failed; or what happened when done. */
  note?: string
  /** Milliseconds since the session started, per state reached. */
  at: Partial<Record<IntentState, number>>
}

const NEXT: Record<IntentState, readonly IntentState[]> = {
  proposed: ['ready', 'cancelled', 'stale'],
  ready: ['running', 'cancelled', 'stale'],
  running: ['done', 'failed'],
  done: [],
  cancelled: [],
  stale: [],
  failed: [],
}

export function isSettled(state: IntentState): boolean {
  return NEXT[state].length === 0
}

export class IntentStateError extends Error {
  override name = 'IntentStateError'
}

/** Move an intent to its next state; an illegal move is a bug and throws. */
export function advance(intent: Intent, to: IntentState, t: number, note?: string): Intent {
  if (!NEXT[intent.state].includes(to)) throw new IntentStateError(`intent ${intent.id}: ${intent.state} -> ${to} is not allowed`)
  return { ...intent, state: to, at: { ...intent.at, [to]: t }, ...(note !== undefined ? { note } : {}) }
}

/** Words on buttons and links that do something that is hard to take back. */
const RISKY_WORDS = /\b(send|submit|pay|buy|purchase|order|checkout|check out|delete|remove|erase|destroy|confirm|transfer|publish|post|tweet|share|sign out|log out|unsubscribe|cancel subscription|place order|withdraw|deploy|merge|approve)\b/iu
const SECRET_WORDS = /\b(password|passcode|pin|cvv|cvc|card number|secret|token|api key)\b/iu

export interface GuardContext {
  /** Origin of the page now, e.g. https://example.com. */
  origin: string
  /** Origins the person allowed for this session. */
  allowedOrigins: ReadonlySet<string>
}

export interface GuardVerdict {
  risk: Risk
  why?: string
}

/**
 * The address a navigate step opens: `https://` added when the model left the
 * scheme out, and only http(s); anything else (file:, a custom scheme) is
 * undefined and never opened.
 */
export function webAddress(url: string): URL | undefined {
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:/iu.test(url) ? url : `https://${url}`)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : undefined
  } catch {
    return undefined
  }
}

function originOf(url: string): string | undefined {
  return webAddress(url)?.origin
}

/** Shells and terminals: starting one is never routine. */
const SHELLS = /^(cmd|command prompt|powershell|pwsh|terminal|iterm2?|bash|zsh|sh|wt|windows terminal|regedit|registry editor)(\.exe)?$/iu

/** Commands that only read: they run without Go. Anything else waits for it. */
const READ_ONLY = /^(ls|dir|pwd|cd|echo|cat|type|head|tail|wc|grep|rg|findstr|which|where|whoami|hostname|uname|date|df|du|ps|tasklist|uptime|sw_vers|ver|stat|file|tree|get-childitem|get-content|get-process|get-location|git (status|log|diff|show))\b|^git (branch( (-a|-r|-v|-vv|--list))*|remote -v)$/iu
/** What lets a read-only command do more: writing a file, chaining another, running a substitution. */
const ESCAPES = /[>;&`]|\$\(|\|(?!\s*(grep|rg|head|tail|wc|sort|uniq|findstr|select-string|more|less)\b)/iu
/** Options that make a reading command write, delete or run something. */
/** Places that hold keys and passwords: reading them would send them to the model. */
const SECRET_PLACES = /\.ssh\b|\.aws\b|\.gnupg\b|\.netrc\b|\.env\b|id_rsa|id_ed25519|credential|keychain|\.pem\b|\b(printenv|env|set)\b/iu
const WRITING_FLAGS = /\s-(delete|exec|execdir|ok|fprint)\b|\s--output\b|\s-o\s/iu

/** Whether a command only reads, so it may run without the person's Go. */
export function readOnlyCommand(command: string): boolean {
  const text = command.trim()
  if (!text || text.includes('\n')) return false
  if (ESCAPES.test(text) || WRITING_FLAGS.test(text)) return false
  // `cd` alone reads nothing but is harmless; `find` reads too, but not with the flags above.
  return READ_ONLY.test(text) || /^find\s/iu.test(text)
}

/**
 * Local rules, no model call: a step is high risk when its target's words
 * say it sends, pays or deletes, when it types into a secret field, or when it
 * goes to a site the person has not allowed. The model can raise a step's risk
 * but never lower it.
 */
export function guard(step: IntentStep, target: TargetRead | undefined, context: GuardContext, modelRisk: Risk = 'low'): GuardVerdict {
  const label = target?.label ?? ''
  if (step.do === 'navigate') {
    const origin = originOf(step.url)
    if (origin === undefined) return { risk: 'high', why: `opens ${step.url}, which is not a web address` }
    const known = origin === context.origin || context.allowedOrigins.has(origin)
    if (!known) return { risk: 'high', why: `opens a new site (${origin})` }
  }
  if (step.do === 'open' && SHELLS.test(step.app.trim())) return { risk: 'high', why: `starts ${step.app}, which can run anything` }
  if (step.do === 'run' && !readOnlyCommand(step.command)) return { risk: 'high', why: 'runs a command that can change your computer' }
  if (step.do === 'run' && (SECRET_WORDS.test(step.command) || SECRET_PLACES.test(step.command))) return { risk: 'high', why: 'the command touches a secret' }
  if ((step.do === 'click' || step.do === 'press') && RISKY_WORDS.test(label)) {
    return { risk: 'high', why: `"${label}" may send, pay or delete` }
  }
  if (step.do === 'type' && SECRET_WORDS.test(label)) return { risk: 'high', why: `types into a secret field "${label}"` }
  if (step.do === 'type' && step.submit && RISKY_WORDS.test(label)) return { risk: 'high', why: `submits "${label}"` }
  if (modelRisk === 'high') return { risk: 'high', why: 'the model marked it risky' }
  return { risk: 'low' }
}

/** How long a low-risk intent stays Ready before it runs: the cursor glide. */
export function holdMs(step: IntentStep, from: { x: number; y: number } | undefined, box: Box | undefined, base = 250, max = 450): number {
  if (step.do === 'wait' || step.do === 'scroll' || step.do === 'back' || step.do === 'navigate' || step.do === 'press' || step.do === 'open' || step.do === 'focus' || step.do === 'run') return 0
  if (!from || !box) return base
  const distance = Math.hypot(box.x + box.width / 2 - from.x, box.y + box.height / 2 - from.y)
  return Math.round(Math.min(max, base + distance / 8))
}

/** One line a person can read: what the intent does. */
export function describe(intent: Pick<Intent, 'step' | 'target'>): string {
  const step = intent.step
  const name = intent.target ? `"${intent.target.label || intent.target.role}"` : 'ref' in step ? step.ref : ''
  switch (step.do) {
    case 'click': return `${step.double ? 'Double-click' : 'Click'} ${name}`
    case 'hover': return `Hover ${name}`
    case 'type': return `Type "${clip(step.text, 40)}" in ${name}${step.submit ? ' and press Enter' : ''}`
    case 'select': return `Choose ${step.values.map(value => `"${value}"`).join(', ')} in ${name}`
    case 'press': return `Press ${step.key}`
    case 'scroll': return `Scroll ${step.deltaY >= 0 ? 'down' : 'up'}`
    case 'navigate': return `Open ${step.url}`
    case 'back': return 'Go back'
    case 'open': return `Open the app ${step.app}`
    case 'focus': return `Switch to window ${step.window}`
    case 'run': return `Run \`${clip(step.command, 60)}\``
    case 'wait': return `Wait ${Math.round(step.ms / 100) / 10} s`
  }
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** Parse one step the model sent; undefined when it is not a step. */
export function parseStep(value: unknown): IntentStep | undefined {
  if (!value || typeof value !== 'object') return undefined
  const get = (key: string): unknown => Reflect.get(value, key)
  const ref = typeof get('ref') === 'string' ? String(get('ref')) : undefined
  switch (get('do')) {
    case 'click': return ref ? { do: 'click', ref, ...(get('double') === true ? { double: true } : {}) } : undefined
    case 'hover': return ref ? { do: 'hover', ref } : undefined
    case 'type': {
      const text = get('text')
      return ref && typeof text === 'string' ? { do: 'type', ref, text, ...(get('submit') === true ? { submit: true } : {}) } : undefined
    }
    case 'select': {
      const values = get('values')
      const list = Array.isArray(values) ? values.filter((item): item is string => typeof item === 'string') : typeof values === 'string' ? [values] : []
      return ref && list.length ? { do: 'select', ref, values: list } : undefined
    }
    case 'press': {
      const key = get('key')
      return typeof key === 'string' && key.length > 0 && key.length <= 40 ? { do: 'press', key } : undefined
    }
    case 'scroll': {
      const deltaY = Number(get('deltaY') ?? 600)
      return Number.isFinite(deltaY) ? { do: 'scroll', deltaY: Math.max(-5_000, Math.min(5_000, deltaY)) } : undefined
    }
    case 'navigate': {
      const url = get('url')
      return typeof url === 'string' && url.length > 0 ? { do: 'navigate', url } : undefined
    }
    case 'back': return { do: 'back' }
    case 'open': {
      const app = get('app')
      // An app's name, never a path: a path could start any program on the disk.
      return typeof app === 'string' && app.trim().length > 0 && app.length <= 80 && !/[\\/]/u.test(app) ? { do: 'open', app: app.trim() } : undefined
    }
    case 'focus': {
      const window = get('window')
      return typeof window === 'string' && /^w\d+$/u.test(window) ? { do: 'focus', window } : undefined
    }
    case 'run': {
      const command = get('command')
      return typeof command === 'string' && command.trim().length > 0 && command.length <= 2_000 ? { do: 'run', command: command.trim() } : undefined
    }
    case 'wait': {
      const ms = Number(get('ms') ?? 1_000)
      return Number.isFinite(ms) ? { do: 'wait', ms: Math.max(0, Math.min(10_000, ms)) } : undefined
    }
    default: return undefined
  }
}
