import { describe, expect, it } from 'vitest'
import type { LLMAdapter, LLMCompletion } from '@tnega/agent'
import type { ModelMessage } from '@tnega/session'
import { SUMMARY_MARK, Updraft, cutPoint, fold, type LoopEvent } from '../src/index.js'
import { act, done, setup } from './fixtures.js'

/** A model that answers compaction requests (a trailing system message) with a log, and steps otherwise. */
class CompactingModel implements LLMAdapter {
  summaries = 0
  calls: ModelMessage[][] = []
  constructor(private readonly _steps: Array<Partial<LLMCompletion>>, private readonly _promptTokens: (call: number) => number = () => 100) {}

  async complete(messages: readonly ModelMessage[]): Promise<LLMCompletion> {
    if (messages.at(-1)?.role === 'system' && messages.length > 1) {
      this.summaries += 1
      await new Promise(resolve => setTimeout(resolve, 5))
      return { finishReason: 'stop', content: `Task: test. Done: ${messages.length} messages folded.` }
    }
    this.calls.push([...messages])
    const next = this._steps.shift() ?? done('d', 'ok')
    return { finishReason: 'tool_calls', usage: { promptTokens: this._promptTokens(this.calls.length), completionTokens: 10 }, ...next }
  }
}

function pairsValid(messages: readonly ModelMessage[]): boolean {
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'tool') continue
    const owner = messages.slice(0, index).reverse().find(item => item.role !== 'tool')
    if (owner?.role !== 'assistant' || !owner.tool_calls?.some(call => call.id === message.tool_call_id)) return false
  }
  return true
}

describe('cutPoint and fold', () => {
  it('keeps the last steps whole and never splits a call from its result', () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'a', name: 'act', arguments: {} }] },
      { role: 'tool', tool_call_id: 'a', content: 'r1' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'b', name: 'act', arguments: {} }] },
      { role: 'tool', tool_call_id: 'b', content: 'r2' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c', name: 'act', arguments: {} }] },
      { role: 'tool', tool_call_id: 'c', content: 'r3' },
    ]
    expect(cutPoint(messages, 2)).toBe(4)
    const folded = fold(messages, 4, 'log')
    expect(folded.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'tool'])
    expect(folded[1]!.content.startsWith(SUMMARY_MARK)).toBe(true)
    expect(pairsValid(folded)).toBe(true)
    expect(cutPoint(messages.slice(0, 4), 2)).toBe(1)
  })
})

describe('compaction in the loop', () => {
  it('starts in the background from the early mark and applies it between steps', async () => {
    const { page, watcher } = setup()
    const steps = Array.from({ length: 6 }, (_, index) => act(`a${index}`, [{ do: 'click', ref: index % 2 ? 'e1' : 'e2', why: 'flip' }]))
    // Prompt tokens pass 55% of a 20k budget on the fifth call and stay under 80% on the sixth.
    const model = new CompactingModel(steps, call => call * 2_200)
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, compaction: { budget: 20_000, keepRecent: 2 } })
    const seen: LoopEvent[] = []
    agent.on(event => seen.push(event))
    agent.tell('flip')
    await agent.idle()
    const compacted = seen.filter(event => event.type === 'compacted')
    expect(compacted.length).toBeGreaterThan(0)
    expect(compacted[0]).toMatchObject({ mode: 'background' })
    expect(model.calls.some(call => call[1]?.content.startsWith(SUMMARY_MARK))).toBe(true)
    for (const call of model.calls) expect(pairsValid(call)).toBe(true)
    expect(agent.status).toBe('done')
  })

  it('stops and compacts in sync at the hard mark', async () => {
    const { page, watcher } = setup()
    const model = new CompactingModel([act('a1', [{ do: 'click', ref: 'e1', why: 'x' }]), act('a2', [{ do: 'click', ref: 'e2', why: 'y' }]), act('a3', [{ do: 'click', ref: 'e1', why: 'z' }])], () => 900)
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, compaction: { budget: 1_000, keepRecent: 1 } })
    const seen: LoopEvent[] = []
    agent.on(event => seen.push(event))
    agent.tell('go')
    await agent.idle()
    expect(seen.some(event => event.type === 'status' && event.status === 'compacting')).toBe(true)
    expect(seen.some(event => event.type === 'compacted' && event.mode === 'sync')).toBe(true)
  })

  it('folds a finished task when the person gives a new one', async () => {
    const { page, watcher } = setup()
    const model = new CompactingModel([act('a1', [{ do: 'click', ref: 'e1', why: 'x' }]), done('d1', 'first done'), done('d2', 'second done')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, compaction: { foldMinTokens: 10 } })
    agent.tell('first task')
    await agent.idle()
    agent.tell('second task')
    await agent.idle()
    const last = model.calls.at(-1)!
    expect(last[1]!.content.startsWith(SUMMARY_MARK)).toBe(true)
    expect(last.at(-1)!.content).toContain('second task')
    expect(last.some(message => message.content.includes('first task'))).toBe(false)
    expect(model.summaries).toBe(1)
  })
})
