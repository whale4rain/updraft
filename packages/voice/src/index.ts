import { describe, type Intent } from '@updraft/intent'
import type { LoopEvent, LoopStatus } from '@updraft/loop/types'

/**
 * Voice mode for Updraft, without a second model: what the person says goes
 * to the one agent (or, for a few short words, straight to Go, Cancel or
 * Stop), and the agent's answers, questions and the steps that wait for Go
 * are said out loud. The microphone and the speaker are `@tnega/voice-client`;
 * recognition and speech are `ctx.speech`. This package only decides.
 */

export type VoiceCommand =
  | { kind: 'go' }
  | { kind: 'cancel' }
  | { kind: 'stop' }
  | { kind: 'resume' }
  | { kind: 'tell'; text: string }
  | { kind: 'none' }

export interface VoiceState {
  status: LoopStatus
  /** An intent is Ready and may be cancelled. */
  ready: boolean
  /** The person holds the input lease. */
  human: boolean
}

const STRIP = /[\s.,!?;:，。！？；：、'"“”‘’]+/gu

function words(text: string): string {
  return text.toLowerCase().replace(STRIP, ' ').trim()
}

const GO = new Set(['go', 'go ahead', 'yes', 'yes go', 'do it', 'ok go', 'okay go', 'send it', 'confirm', '好', '好的', '可以', '确认', '继续吧', '发吧'])
const CANCEL = new Set(['cancel', 'no', 'not that', 'wait', 'hold on', "don't", 'dont', 'skip', '取消', '不要', '等等', '别'])
const STOP = new Set(['stop', 'stop it', 'stop now', 'halt', 'enough', '停', '停下', '停止', '算了'])
const RESUME = new Set(['go on', 'carry on', 'continue', 'keep going', 'resume', '继续'])

/**
 * What an utterance means right now. Only a few exact short phrases are
 * commands, and only when they make sense in the state (Go only while a step
 * waits for it); anything longer is a message to the agent.
 */
export function voiceCommand(text: string, state: VoiceState): VoiceCommand {
  const said = words(text)
  if (!said) return { kind: 'none' }
  if (STOP.has(said) && !['idle', 'done', 'error'].includes(state.status)) return { kind: 'stop' }
  if (GO.has(said) && state.status === 'waiting-go') return { kind: 'go' }
  if (CANCEL.has(said) && state.ready) return { kind: 'cancel' }
  if (RESUME.has(said) && state.human) return { kind: 'resume' }
  return { kind: 'tell', text: text.trim() }
}

/** What to say for a loop event, if anything. Plain short sentences, read aloud as they are. */
export function spokenLine(event: LoopEvent, active?: Intent): string | undefined {
  switch (event.type) {
    case 'say':
      return event.text
    case 'status':
      if (event.status === 'waiting-go') {
        const what = active ? describe(active) : event.note
        return what ? `Ready to ${lowerFirst(what)}. Say go, or cancel.` : 'A step is waiting for your go.'
      }
      if (event.status === 'error') return event.note ? `I stopped: ${event.note}` : 'I stopped because of an error.'
      return undefined
    default:
      return undefined
  }
}

function lowerFirst(text: string): string {
  return text ? text[0]?.toLowerCase() + text.slice(1) : text
}
