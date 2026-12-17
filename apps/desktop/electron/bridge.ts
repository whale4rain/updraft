import type { Intent } from '@updraft/intent'
import type { LoopEvent, LoopStatus } from '@updraft/loop/types'

/** The one bridge between Updraft's windows and its main process (`window.updraft`). */

export type LeaseOwner = 'none' | 'agent' | 'human'

export type StateMessage =
  | { type: 'hello'; status: LoopStatus; intents: Intent[]; lease: LeaseOwner; needsKey: boolean; voices: readonly string[]; screen?: ScreenProblem; origin?: { x: number; y: number } }
  | { type: 'loop'; event: LoopEvent }
  | { type: 'lease'; owner: LeaseOwner }
  | { type: 'key'; needsKey: boolean }
  /** Where the bar is on the overlay, so the agent's cursor starts from it. */
  | { type: 'bar'; x: number; y: number }
  /** Where the overlay window really is on its display (macOS keeps windows under the menu bar). */
  | { type: 'overlay'; x: number; y: number }
  /** A global shortcut for the bar: start or stop talking. */
  | { type: 'shortcut'; action: 'talk' | 'enter' }
  /** Updraft cannot see the screen; `settings` says the OS has a page to allow it. */
  | ({ type: 'screen' } & ScreenProblem)

export interface ScreenProblem {
  problem: string
  /** The OS has a settings page to allow screen recording (macOS). */
  settings: boolean
}

export type SpeechMessage =
  | { id: string; type: 'audio'; rate: number; data: Uint8Array }
  | { id: string; type: 'end' }
  | { id: string; type: 'error'; message: string }

export interface UpdraftBridge {
  /** The first state, once the runtime is ready. */
  hello(): Promise<StateMessage>
  tell(text: string): void
  cancel(id?: string): void
  go(id: string, allowSite?: boolean): void
  resume(): void
  stop(): void
  /** The bar's content size; the window follows it. */
  barSize(width: number, height: number): void
  hide(): void
  quit(): void
  /** Save a DeepSeek key; false when it is empty or cannot be stored safely. */
  setKey(key: string): Promise<boolean>
  /** Show the key card again, to replace a wrong or revoked key. */
  changeKey(): void
  /** Open the OS page that allows screen recording (macOS). */
  openScreenSettings(): void
  transcribe(wav: Uint8Array): Promise<{ text?: string; error?: string }>
  /** Start saying `text`; its audio arrives on `onSpeech` under the returned id. */
  speak(text: string): Promise<string>
  stopSpeaking(): void
  /** The capture window's latest screen frame (JPEG). */
  frame(jpeg: Uint8Array, width: number, height: number): void
  /** The capture window could not start the screen video. */
  captureFailed(message: string): void
  onState(listener: (message: StateMessage) => void): () => void
  onSpeech(listener: (message: SpeechMessage) => void): () => void
}

export const CHANNELS = {
  hello: 'updraft:hello',
  tell: 'updraft:tell',
  cancel: 'updraft:cancel',
  go: 'updraft:go',
  resume: 'updraft:resume',
  stop: 'updraft:stop',
  barSize: 'updraft:bar-size',
  hide: 'updraft:hide',
  quit: 'updraft:quit',
  setKey: 'updraft:set-key',
  changeKey: 'updraft:change-key',
  openScreenSettings: 'updraft:open-screen-settings',
  transcribe: 'updraft:transcribe',
  speak: 'updraft:speak',
  stopSpeaking: 'updraft:stop-speaking',
  frame: 'updraft:frame',
  captureFailed: 'updraft:capture-failed',
  state: 'updraft:state',
  speech: 'updraft:speech',
} as const
