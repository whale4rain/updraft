import type { BrowserTree } from '@tnega/browser'
import type { Intent, IntentStep } from '@updraft/intent'

/** What the loop needs from the screen it drives. */
export interface ScreenDriver {
  /** The page as structured data: roles, names, refs and boxes. */
  tree(signal?: AbortSignal): Promise<BrowserTree>
  /** Perform one step; returns a short note (e.g. a navigation's status). */
  act(step: Exclude<IntentStep, { do: 'wait' }>, signal?: AbortSignal): Promise<{ note?: string }>
}

export type LoopStatus = 'idle' | 'thinking' | 'acting' | 'paused' | 'waiting-go' | 'asking' | 'compacting' | 'done' | 'error'

export type LoopEvent =
  | { type: 'status'; status: LoopStatus; note?: string }
  | { type: 'intent'; intent: Intent; holdMs?: number; cursor?: { x: number; y: number } }
  | { type: 'say'; text: string; final?: boolean }
  | { type: 'you'; text: string }
  | { type: 'moment'; v: number; t: number; text: string; image?: 'keyframe' | 'crop'; tokens?: number }
  | { type: 'usage'; promptTokens: number; cachedTokens: number; completionTokens: number; ms: number; contextTokens: number; window: number }
  | { type: 'compacted'; mode: 'background' | 'sync'; before: number; after: number; ms: number }
