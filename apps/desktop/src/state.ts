import type { Intent } from '@updraft/intent'

import type { LoopEvent, LoopStatus } from '@updraft/loop/types'
import type { LeaseOwner, ScreenProblem, StateMessage } from '../electron/bridge.js'

export type { LoopEvent, LoopStatus }

export interface Line {
  id: number
  from: 'you' | 'agent' | 'note'
  text: string
}

export interface View {
  status: LoopStatus
  note?: string | undefined
  intents: Intent[]
  /** Where the agent's cursor is (points of the screen), and how long the glide to the next target takes. */
  cursor?: { x: number; y: number }
  holdMs: number
  lines: Line[]
  version: number
  usage?: { ms: number; promptTokens: number; cachedTokens: number }
  lease: LeaseOwner
  /** No DeepSeek key yet: the bar asks for one. */
  needsKey: boolean
  /** Where the bar sits on the screen, where the agent's cursor rests. */
  bar?: { x: number; y: number }
  /** Updraft cannot see the screen, and why. */
  screen?: ScreenProblem
  /**
   * Where the overlay window really sits on the display, in points. macOS
   * may keep a window under the menu bar; everything drawn moves back by this.
   */
  origin?: { x: number; y: number }
}

export const initialView: View = {
  status: 'idle',
  intents: [],
  holdMs: 0,
  lines: [],
  version: 0,
  lease: 'none',
  needsKey: false,
}

export type Action = StateMessage

const MAX_INTENTS = 60
const MAX_LINES = 100

let nextLine = 0

export function reduce(view: View, action: Action): View {
  switch (action.type) {
    case 'hello':
      return { ...view, status: action.status, intents: action.intents.slice(-MAX_INTENTS), lease: action.lease, needsKey: action.needsKey, ...(action.screen ? { screen: action.screen } : {}), ...(action.origin ? { origin: action.origin } : {}) }
    case 'screen':
      return { ...view, screen: { problem: action.problem, settings: action.settings } }
    case 'overlay':
      return { ...view, origin: { x: action.x, y: action.y } }
    case 'key':
      return { ...view, needsKey: action.needsKey }
    case 'bar':
      return { ...view, bar: { x: action.x, y: action.y } }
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
      return { ...view, status: event.status, note: event.note }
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
    case 'task':
    case 'timing':
      return view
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
    case 'idle': return 'Ask Updraft to do something on your screen'
    case 'thinking': return 'Looking'
    case 'acting': return 'Acting'
    case 'paused': return 'Paused while you use your computer'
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

export type CardKind = 'key' | 'screen' | 'said' | 'human' | 'intent' | 'error'

function running(view: View): boolean {
  return !['idle', 'done', 'error'].includes(view.status)
}

/** What Updraft said last that is still to be read: a question it waits on, or an answer not dismissed. */
export function saidLine(view: View, dismissed: number): { line: Line; asking: boolean } | undefined {
  const last = view.lines.at(-1)
  if (last?.from !== 'agent') return undefined
  if (view.status === 'asking') return { line: last, asking: true }
  return !running(view) && last.id !== dismissed ? { line: last, asking: false } : undefined
}

/**
 * The cards above the bar, top to bottom. An answer or a question is never
 * pushed away by the note that the person has the computer: both show.
 */
export function cardsToShow(view: View, dismissed: number): CardKind[] {
  if (view.needsKey) return ['key']
  const cards: CardKind[] = []
  if (view.screen) cards.push('screen')
  if (saidLine(view, dismissed)) cards.push('said')
  if ((view.lease === 'human' || view.status === 'paused') && running(view)) cards.push('human')
  else if (activeIntent(view)) cards.push('intent')
  if (view.status === 'error' && !view.screen) cards.push('error')
  return cards
}
