import { describe, expect, it } from 'vitest'
import type { Intent } from '@updraft/intent'
import { spokenLine, voiceCommand, type VoiceState } from '../src/index.js'

const busy: VoiceState = { status: 'acting', ready: true, human: false }

describe('voice commands', () => {
  it('takes a few short words as commands only when they fit the moment', () => {
    expect(voiceCommand('Go!', { ...busy, status: 'waiting-go' })).toEqual({ kind: 'go' })
    // "go" with nothing waiting is a message for the agent.
    expect(voiceCommand('go', busy)).toEqual({ kind: 'tell', text: 'go' })
    expect(voiceCommand('Cancel.', busy)).toEqual({ kind: 'cancel' })
    expect(voiceCommand('cancel', { ...busy, ready: false })).toEqual({ kind: 'tell', text: 'cancel' })
    expect(voiceCommand('停下', busy)).toEqual({ kind: 'stop' })
    expect(voiceCommand('carry on', { ...busy, human: true })).toEqual({ kind: 'resume' })
  })

  it('sends anything longer to the agent as it was said', () => {
    expect(voiceCommand('  stop the music and open my calendar ', busy)).toEqual({ kind: 'tell', text: 'stop the music and open my calendar' })
    expect(voiceCommand(' ... ', busy)).toEqual({ kind: 'none' })
  })
})

describe('what Updraft says', () => {
  const intent: Intent = {
    id: 'i1', chunk: 1, step: { do: 'click', ref: 'e2' }, why: 'send', risk: 'high', riskWhy: '"Send" may send, pay or delete',
    basedOn: 1, target: { ref: 'e2', role: 'button', label: 'Send', box: { x: 0, y: 0, width: 10, height: 10 } }, state: 'ready', at: {},
  }

  it('says answers and questions, and asks for Go out loud', () => {
    expect(spokenLine({ type: 'say', text: 'Saved the hook.', final: true })).toBe('Saved the hook.')
    expect(spokenLine({ type: 'status', status: 'waiting-go', note: 'Click "Send"' }, intent)).toBe('Ready to click "Send". Say go, or cancel.')
    expect(spokenLine({ type: 'status', status: 'error', note: 'the window closed' })).toBe('I stopped: the window closed')
  })

  it('stays quiet for ordinary steps', () => {
    expect(spokenLine({ type: 'status', status: 'acting' })).toBeUndefined()
    expect(spokenLine({ type: 'intent', intent })).toBeUndefined()
  })
})
