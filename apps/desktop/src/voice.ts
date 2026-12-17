import { encodeWav, Listener, pcmToFloat, Player } from '@tnega/voice-client'
import type { SpeechMessage, UpdraftBridge } from '../electron/bridge.js'

/** What the voice side of the bar is doing; shown as words and the meter, not a status pill. */
export type VoicePhase = 'off' | 'starting' | 'listening' | 'hearing' | 'thinking' | 'speaking'

export interface VoiceEvents {
  phase(phase: VoicePhase): void
  level(level: number): void
  /** What the person said, recognised. */
  heard(text: string): void
  problem(message: string): void
}

/**
 * Voice mode in the bar, moved from tnega's app: an always-open microphone
 * that finds where the person starts and stops talking, and a player that
 * stops the moment they talk over it. Recognition and speech run in the main
 * process on `ctx.speech`; audio is never stored.
 */
export class VoiceMode {
  private _listener: Listener | undefined
  private readonly _player = new Player()
  private _speech: string | undefined
  private _carry: Uint8Array | undefined
  private _queue: Promise<void> = Promise.resolve()
  private _stopSpeech: (() => void) | undefined
  private _phase: VoicePhase = 'off'

  constructor(private readonly _bridge: UpdraftBridge, private readonly _events: VoiceEvents) {}

  get on(): boolean {
    return this._phase !== 'off'
  }

  private _set(phase: VoicePhase): void {
    this._phase = phase
    this._events.phase(phase)
  }

  async start(): Promise<void> {
    if (this.on) return
    this._set('starting')
    await this._player.unlock()
    this._stopSpeech = this._bridge.onSpeech(message => this._audio(message))
    const listener = new Listener({
      onSpeechStart: () => {
        // Barge-in: the person talks, Updraft stops talking.
        this.silence()
        this._set('hearing')
      },
      onUtterance: samples => { void this._utterance(samples) },
      onLevel: level => this._events.level(level),
    })
    this._listener = listener
    try {
      await listener.start()
      this._set('listening')
    } catch (error) {
      this._listener = undefined
      this._set('off')
      const name = error instanceof Error ? error.name : ''
      this._events.problem(name === 'NotAllowedError' ? 'Updraft may not use the microphone.' : name === 'NotFoundError' ? 'No microphone found.' : 'The microphone could not start.')
    }
  }

  async stop(): Promise<void> {
    this.silence()
    this._stopSpeech?.()
    this._stopSpeech = undefined
    const listener = this._listener
    this._listener = undefined
    this._set('off')
    await listener?.stop()
  }

  /** Say `text` out loud, after anything already being said is dropped. */
  async say(text: string): Promise<void> {
    if (!this.on || !text.trim()) return
    this.silence()
    this._speech = await this._bridge.speak(text)
  }

  /** Stop talking now. */
  silence(): void {
    if (this._speech) this._bridge.stopSpeaking()
    this._speech = undefined
    this._carry = undefined
    this._player.stop()
    if (this._listener) this._listener.guarded = false
    if (this._phase === 'speaking') this._set('listening')
  }

  private _audio(message: SpeechMessage): void {
    if (message.id !== this._speech) return
    if (message.type === 'error') {
      this._events.problem(message.message)
      this.silence()
      return
    }
    if (message.type === 'end') {
      // Back to listening once the queued audio has played.
      void this._queue.then(() => {
        if (this._speech === message.id) {
          this._speech = undefined
          if (this._listener) this._listener.guarded = false
          if (this._phase === 'speaking') this._set('listening')
        }
      })
      return
    }
    const { samples, carry } = pcmToFloat(message.data, this._carry)
    this._carry = carry
    if (!samples.length) return
    if (this._listener) this._listener.guarded = true
    if (this._phase !== 'speaking') this._set('speaking')
    this._queue = this._player.play(samples, message.rate)
  }

  private async _utterance(samples: Float32Array): Promise<void> {
    if (!this._listener) return
    this._set('thinking')
    const result = await this._bridge.transcribe(encodeWav(samples))
    if (!this._listener) return
    this._set('listening')
    if (result.error) this._events.problem(result.error)
    else if (result.text?.trim()) this._events.heard(result.text.trim())
  }
}
