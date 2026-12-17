import type { BrowserTree } from '@tnega/browser'
import type { Intent, IntentStep } from '@updraft/intent'

/** An open window the model can switch to, by its ref (`w12`). */
export interface ScreenWindow {
  ref: string
  app: string
  title: string
  /** The window in front, whose controls the moment shows. */
  front: boolean
}

/** What the loop needs from the screen it drives. */
export interface ScreenDriver {
  /** The page as structured data: roles, names, refs and boxes. */
  tree(signal?: AbortSignal): Promise<BrowserTree>
  /** Perform one step; returns a short note (e.g. a navigation's status). */
  act(step: Exclude<IntentStep, { do: 'wait' | 'run' | 'look' }>, signal?: AbortSignal): Promise<{ note?: string }>
  /** The open windows, front first, on a screen that has several (a desktop). */
  windows?(signal?: AbortSignal): Promise<ScreenWindow[]>
}

/** Runs a shell command on the person's computer: the `run` step. */
export interface CommandRunner {
  /** The shell commands go to, for the prompt (e.g. `zsh on macOS`). */
  readonly shell: string
  run(command: string, options: { signal?: AbortSignal; timeoutMs: number }): Promise<{ code: number | null; output: string }>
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
  /** A run of the loop for the person's words: from their message to the last answer. */
  | { type: 'task'; phase: 'start'; text: string }
  | { type: 'task'; phase: 'end'; outcome: 'done' | 'stopped' | 'error'; ms: number }
  /** Where time went: seeing the screen, the model, a step, a command, checking an expect, a hold, or waiting on the person. */
  | { type: 'timing'; phase: TimingPhase; ms: number }

export type TimingPhase = 'see' | 'think' | 'check' | 'act' | 'command' | 'expect' | 'hold' | 'person'
