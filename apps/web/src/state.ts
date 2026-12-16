import type { Intent } from '@updraft/intent'

/** What the server streams (see apps/server): the loop's events, frames, page and lease. */
export type LoopStatus = 'idle' | 'thinking' | 'acting' | 'paused' | 'waiting-go' | 'asking' | 'compacting' | 'done' | 'error'

export type LoopEvent =
  | { type: 'status'; status: LoopStatus; note?: string }
  | { type: 'intent'; intent: Intent; holdMs?: number; cursor?: { x: number; y: number } }
  | { type: 'say'; text: string; final?: boolean }
  | { type: 'you'; text: string }
  | { type: 'moment'; v: number; t: number; text: string; image?: 'keyframe' | 'crop' }
  | { type: 'usage'; promptTokens: number; cachedTokens: number; completionTokens: number; ms: number; contextTokens: number; window: number }
  | { type: 'compacted'; mode: 'background' | 'sync'; before: number; after: number; ms: number }

export interface Line {
  id: number
  from: 'you' | 'agent' | 'note'
  text: string
}

export interface View {
  status: LoopStatus
  note?: string
  intents: Intent[]
  /** Where the agent's cursor is (CSS px of the page), and how long the glide to the next target takes. */
  cursor?: { x: number; y: number }
  holdMs: number
  lines: Line[]
  version: number
  usage?: { ms: number; promptTokens: number; cachedTokens: number }
  lease: 'none' | 'agent' | 'human'
  page: { url: string; title: string }
}

export const initialView: View = {
  status: 'idle',
  intents: [],
  holdMs: 0,
  lines: [],
  version: 0,
  lease: 'none',
  page: { url: '', title: '' },
}

export type Action =
  | { type: 'loop'; event: LoopEvent }
  | { type: 'hello'; status: LoopStatus; intents: Intent[]; page: { url: string; title: string }; lease: View['lease'] }
  | { type: 'page'; url: string; title: string }
  | { type: 'lease'; owner: View['lease'] }

const MAX_INTENTS = 60
const MAX_LINES = 100

let nextLine = 0

export function reduce(view: View, action: Action): View {
  switch (action.type) {
    case 'hello':
      return { ...view, status: action.status, intents: action.intents.slice(-MAX_INTENTS), page: action.page, lease: action.lease }
    case 'page':
      return { ...view, page: { url: action.url, title: action.title } }
    case 'lease':
      return { ...view, lease: action.owner }
    case 'loop':
      return reduceLoop(view, action.event)
    default:
      return view
  }
}

function reduceLoop(view: View, event: LoopEvent): View {
  switch (event.type) {
    case 'status':
      return { ...view, status: event.status, ...(event.note !== undefined ? { note: event.note } : { note: undefined }) } as View
    case 'intent': {
      const index = view.intents.findIndex(intent => intent.id === event.intent.id)
      const intents = index >= 0 ? view.intents.map((intent, i) => (i === index ? event.intent : intent)) : [...view.intents, event.intent].slice(-MAX_INTENTS)
      // The cursor ends where the last running pointer step aimed.
      const box = event.intent.state === 'running' ? event.intent.target?.box : undefined
      return {
        ...view,
        intents,
        ...(event.holdMs !== undefined ? { holdMs: event.holdMs } : {}),
        ...(box ? { cursor: { x: box.x + box.width / 2, y: box.y + box.height / 2 } } : {}),
      }
    }
    case 'say':
      return { ...view, lines: [...view.lines, { id: nextLine++, from: 'agent' as const, text: event.text }].slice(-MAX_LINES) }
    case 'you':
      return { ...view, lines: [...view.lines, { id: nextLine++, from: 'you' as const, text: event.text }].slice(-MAX_LINES) }
    case 'moment':
      return { ...view, version: event.v }
    case 'usage':
      return { ...view, usage: { ms: event.ms, promptTokens: event.promptTokens, cachedTokens: event.cachedTokens } }
    case 'compacted':
      return { ...view, lines: [...view.lines, { id: nextLine++, from: 'note' as const, text: `Context compacted (${event.mode}): ${Math.round(event.before / 1000)}k → ${Math.round(event.after / 1000)}k tokens` }].slice(-MAX_LINES) }
  }
}

/** The intent the screen shows now: the one running, else the first one Ready. */
export function activeIntent(view: View): Intent | undefined {
  return view.intents.find(intent => intent.state === 'running') ?? view.intents.find(intent => intent.state === 'ready')
}

/** Intents of the latest batch that have not run yet, after the active one. */
export function upcoming(view: View): Intent[] {
  return view.intents.filter(intent => intent.state === 'proposed')
}

/** Words for the status line, plain and short. */
export function statusWords(view: View): string {
  switch (view.status) {
    case 'idle': return 'Tell Updraft what to do'
    case 'thinking': return 'Looking'
    case 'acting': return 'Acting'
    case 'paused': return 'Paused while you use the mouse'
    case 'waiting-go': return 'Waiting for your Go'
    case 'asking': return 'Waiting for your answer'
    case 'compacting': return 'Tidying its notes'
    case 'done': return 'Done'
    case 'error': return view.note ? `Stopped: ${view.note}` : 'Stopped by an error'
  }
}

const STATE_WORDS: Record<Intent['state'], string> = {
  proposed: 'Next',
  ready: 'Ready',
  running: 'Running',
  done: 'Done',
  cancelled: 'Cancelled',
  stale: 'Stale',
  failed: 'Failed',
}

export function stateWord(intent: Intent): string {
  return STATE_WORDS[intent.state]
}

/**
 * Where the page sits inside the screen element when scaled to fit
 * (object-fit: contain), so the overlay lines up with it.
 */
export function fitRect(box: { width: number; height: number }, frame: { width: number; height: number }): { x: number; y: number; width: number; height: number; scale: number } {
  if (!frame.width || !frame.height || !box.width || !box.height) return { x: 0, y: 0, width: 0, height: 0, scale: 1 }
  const scale = Math.min(box.width / frame.width, box.height / frame.height)
  const width = frame.width * scale
  const height = frame.height * scale
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height, scale }
}
