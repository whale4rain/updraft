import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { CompleteOptions, LLMAdapter } from '@tnega/agent'
import { computerCua } from '@tnega/computer-cua'
import { Context } from '@tnega/core'
import { SpeechError } from '@tnega/speech'
import { speechDeepSeek } from '@tnega/speech-deepseek'
import { localCommands } from '@updraft/commands'
import { computerDriver } from '@updraft/computer-driver'
import { EventLog, redactRiskyText } from '@updraft/log'
import { Updraft } from '@updraft/loop'
import { DEFAULT_MODEL, deepseek } from '@updraft/model'
import { Recorder } from '@updraft/report'
import { Watcher, type Frame, type FrameSource } from '@updraft/stream'
import type { SpeechMessage } from './bridge.js'

/**
 * Everything behind the windows: the screen video as frames, the one model,
 * tnega's computer seam for the real mouse and keys, and tnega's speech seam
 * for voice. The composition happens here, as in tnega's runtime package.
 */

export interface RuntimeOptions {
  apiKey: () => Promise<string | undefined>
  display: () => { bounds: { x: number; y: number; width: number; height: number }; scaleFactor: number }
  ownPids: () => ReadonlySet<number>
  openUrl: (url: string) => Promise<void>
  platform: NodeJS.Platform
  /** Where each session's log goes, one file per start. */
  logDir: string
  /** Where a report of each task goes (JSON and Markdown): timings, model use, steps. */
  reportDir?: string
}

/** Thinking off unless UPDRAFT_THINKING=low: as accurate on the speed gate, 12% faster per call (docs/eval/2026-12-17-thinking). */
const THINKING = process.env.UPDRAFT_THINKING === 'low' ? 'low' : 'off'

export interface InputHook {
  /** Whether a global hook for keys, clicks and wheels is running. */
  live: boolean
  stop(): void
}

export interface Runtime {
  agent: Updraft
  /** A driver call is sending input right now; only then is input on the screen the agent's. */
  sendingInput(): boolean
  /** When the last driver call ended (ms since epoch). */
  lastInputAt(): number
  frame(jpeg: Uint8Array, width: number, height: number): void
  transcribe(wav: Uint8Array): Promise<{ text?: string; error?: string }>
  speak(text: string, send: (message: SpeechMessage) => void): Promise<string>
  stopSpeaking(): void
  voices(): Promise<readonly string[]>
  /** A global input hook for keys, clicks and wheels, when the OS allows one. */
  inputHook(onInput: (kind: 'pointer' | 'keys' | 'wheel') => void): Promise<InputHook>
  close(): Promise<void>
}

/** A model whose key is read on every call, so a key saved in the bar applies at once. */
function keyedModel(apiKey: () => Promise<string | undefined>): LLMAdapter {
  let cached: { key: string; adapter: LLMAdapter } | undefined
  const current = async (): Promise<LLMAdapter> => {
    const key = await apiKey()
    if (!key) throw new Error('add your DeepSeek key in the bar first')
    if (cached?.key !== key) cached = { key, adapter: deepseek({ apiKey: key, thinking: THINKING }) }
    return cached.adapter
  }
  return {
    complete: async (messages, tools, options: CompleteOptions) => (await current()).complete(messages, tools, options),
  }
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }

const SPEECH_WORDS: Record<string, string> = {
  'no-key': 'Add your DeepSeek key first.',
  'bad-key': 'DeepSeek refused the key.',
  'no-balance': 'The DeepSeek account has no balance left.',
  busy: 'Too many recordings at once; try again.',
  'too-long': 'That was too long to recognise in one go.',
  'bad-audio': 'That recording could not be read.',
  unavailable: 'Speech recognition is not reachable right now.',
}

/** Parts a smoke test swaps: the computer seam's Provider and the model. */
export interface RuntimeParts {
  computer?: { name: string; apply: (ctx: Context) => void }
  llm?: LLMAdapter
}

export async function startRuntime(options: RuntimeOptions, parts: RuntimeParts = {}): Promise<Runtime> {
  const ctx = new Context()
  // The driver process stops when its plugin is disposed.
  const computerPlugin = parts.computer ? ctx.plugin(parts.computer) : ctx.plugin(computerCua, { observe: 'off', delivery: 'foreground', agentCursor: false })
  const speechPlugin = ctx.plugin(speechDeepSeek, { apiKey: options.apiKey })
  await computerPlugin
  await speechPlugin

  const listeners = new Set<(frame: Omit<Frame, 'seq' | 't'>) => void>()
  const source: FrameSource = {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const watcher = new Watcher(source)
  const scale = (): number => options.display().scaleFactor || 1
  const driver = computerDriver({
    computer: ctx.computer,
    map: () => {
      const display = options.display()
      // The driver reports physical pixels on Windows, points on macOS.
      return { display: display.bounds, ...(options.platform === 'win32' ? { toPoints: (value: number) => value / scale() } : {}) }
    },
    ownPids: options.ownPids,
    openUrl: options.openUrl,
    primary: options.platform === 'darwin' ? 'cmd' : 'ctrl',
  })
  let inFlight = 0
  let lastInput = 0
  const agent = new Updraft({
    llm: parts.llm ?? keyedModel(options.apiKey),
    driver: {
      tree: signal => driver.tree(signal),
      windows: signal => driver.windows ? driver.windows(signal) : Promise.resolve([]),
      async act(step, signal) {
        inFlight += 1
        try {
          return await driver.act(step, signal)
        } finally {
          inFlight -= 1
          lastInput = Date.now()
        }
      },
    },
    watcher,
    surface: 'desktop',
    os: OS_NAMES[options.platform] ?? options.platform,
    commands: localCommands({ platform: options.platform }),
    // One file per session; what was typed into a high-risk step never reaches it.
    log: new EventLog(join(options.logDir, `${new Date().toISOString().replace(/[:.]/gu, '-')}.jsonl`), { redact: redactRiskyText }),
  })

  if (options.reportDir) {
    const recorder = new Recorder({
      dir: options.reportDir,
      settings: { model: DEFAULT_MODEL, thinking: THINKING, surface: 'desktop', os: OS_NAMES[options.platform] ?? options.platform },
    })
    agent.on(event => recorder.take(event))
  }

  let speaking: AbortController | undefined
  let nextSpeech = 0

  return {
    agent,
    sendingInput: () => inFlight > 0,
    lastInputAt: () => lastInput,
    frame(jpeg, width, height) {
      if (!width || !height || !jpeg.byteLength) return
      const frame = { data: Buffer.from(jpeg).toString('base64'), width, height }
      for (const listener of listeners) listener(frame)
    },
    async transcribe(wav) {
      try {
        const transcript = await ctx.speech.transcribe({ audio: wav, type: 'audio/wav' })
        return { text: transcript.text }
      } catch (error) {
        return { error: error instanceof SpeechError ? SPEECH_WORDS[error.code] ?? error.message : error instanceof Error ? error.message : String(error) }
      }
    },
    async speak(text, send) {
      speaking?.abort()
      const controller = new AbortController()
      speaking = controller
      const id = `s${++nextSpeech}`
      void (async () => {
        try {
          const audio = await ctx.speech.speak({ text, signal: controller.signal })
          for await (const chunk of audio.chunks) {
            if (controller.signal.aborted) return
            send({ id, type: 'audio', rate: audio.sampleRate, data: chunk })
          }
          send({ id, type: 'end' })
        } catch (error) {
          if (!controller.signal.aborted) send({ id, type: 'error', message: error instanceof SpeechError ? SPEECH_WORDS[error.code] ?? error.message : String(error) })
        }
      })()
      return id
    },
    stopSpeaking() {
      speaking?.abort()
      speaking = undefined
    },
    async voices() {
      return (await ctx.speech.status()).voices
    },
    async inputHook(onInput) {
      // A prebuilt native hook (uiohook-napi). Where it cannot load, pointer moves are still seen by polling.
      const none: InputHook = { live: false, stop: () => {} }
      try {
        const hook: unknown = createRequire(import.meta.url)('uiohook-napi')
        const io = hook && typeof hook === 'object' ? Reflect.get(hook, 'uIOhook') : undefined
        if (!io || typeof io !== 'object') return none
        const on = Reflect.get(io, 'on')
        const start = Reflect.get(io, 'start')
        const stop = Reflect.get(io, 'stop')
        if (typeof on !== 'function' || typeof start !== 'function' || typeof stop !== 'function') return none
        on.call(io, 'keydown', () => onInput('keys'))
        on.call(io, 'mousedown', () => onInput('pointer'))
        on.call(io, 'wheel', () => onInput('wheel'))
        start.call(io)
        return { live: true, stop: () => { stop.call(io) } }
      } catch (error) {
        console.warn(`Updraft: no global input hook (${error instanceof Error ? error.message : String(error)}); only pointer moves pause the agent`)
        return none
      }
    },
    async close() {
      agent.stop()
      speaking?.abort()
      watcher.dispose()
      agent.lease.dispose()
      await speechPlugin.dispose()
      await computerPlugin.dispose()
    },
  }
}
