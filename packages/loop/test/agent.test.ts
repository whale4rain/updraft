import { describe, expect, it } from 'vitest'
import { ranAfterHuman } from '@updraft/log'
import { Updraft, type LoopEvent } from '../src/index.js'
import { ScriptedModel, act, done, setup, until } from './fixtures.js'

function events(agent: Updraft): LoopEvent[] {
  const list: LoopEvent[] = []
  agent.on(event => list.push(event))
  return list
}

describe('Updraft loop', () => {
  it('sees the screen, runs a batch with expects and finishes', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([
      act('a1', [{ do: 'click', ref: 'e2', why: 'open webhooks', expect: 'Webhooks' }, { do: 'wait', ms: 50, why: 'let it load' }]),
      done('d1', 'Opened webhooks.'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    const seen = events(agent)
    agent.tell('open the webhooks settings')
    await agent.idle()
    expect(page.acted).toEqual([{ do: 'click', ref: 'e2' }])
    expect(agent.intents().map(intent => intent.state)).toEqual(['done', 'done'])
    // The first request carries the task, the page in words and a keyframe.
    const first = model.calls[0]!.at(-1)!
    expect(first.content).toContain('open the webhooks settings')
    expect(first.content).toContain('[e2] button "Webhooks"')
    expect(first.attachments).toHaveLength(1)
    // The next one carries what happened and only the change.
    const second = model.calls[1]!.at(-1)!
    expect(second.role).toBe('tool')
    expect(second.content).toContain('Click "Webhooks" — done')
    expect(second.content).toContain('Webhooks dialog')
    expect(seen.some(event => event.type === 'say' && event.final && event.text === 'Opened webhooks.')).toBe(true)
    expect(agent.status).toBe('done')
  })

  it('holds a risky step until the person presses Go', async () => {
    const { page, watcher } = setup()
    const agent = new Updraft({ llm: new ScriptedModel([act('a1', [{ do: 'click', ref: 'e3', why: 'delete' }]), done('d1', 'ok')]), driver: page, watcher, holdBaseMs: 0 })
    agent.tell('delete the team')
    await until(() => agent.status === 'waiting-go')
    expect(page.acted).toEqual([])
    const held = agent.intents()[0]!
    expect(held).toMatchObject({ state: 'ready', risk: 'high' })
    agent.go(held.id)
    await agent.idle()
    expect(page.acted).toEqual([{ do: 'click', ref: 'e3' }])
  })

  it('drops the rest of a batch when the person cancels a step, and says so', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([
      act('a1', [{ do: 'click', ref: 'e1', why: 'members' }, { do: 'click', ref: 'e2', why: 'webhooks' }]),
      done('d1', 'ok'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 10_000 })
    agent.tell('open members then webhooks')
    await until(() => agent.intents().some(intent => intent.state === 'ready'))
    agent.cancel(agent.intents()[0]!.id)
    await agent.idle()
    expect(page.acted).toEqual([])
    expect(agent.intents().map(intent => intent.state)).toEqual(['cancelled', 'cancelled'])
    expect(model.calls[1]!.at(-1)!.content).toContain('cancelled: you cancelled it (not run)')
  })

  it('never runs a step the model chose before the person used the mouse', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([act('a1', [{ do: 'click', ref: 'e2', why: 'webhooks' }]), done('d1', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 200 })
    agent.lease.dispose()
    agent.tell('open webhooks')
    await until(() => agent.intents().some(intent => intent.state === 'ready'))
    agent.humanInput('click')
    agent.resume()
    await agent.idle()
    expect(page.acted).toEqual([])
    expect(agent.intents()[0]).toMatchObject({ state: 'stale', note: 'you used the mouse or keyboard after the model looked' })
    expect(ranAfterHuman(agent.log.entries())).toEqual([])
  })

  it('stops thinking when the person speaks and answers their words instead', async () => {
    const { page, watcher } = setup()
    let aborted = false
    const model = new ScriptedModel([
      (_messages, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
      }),
      act('a1', [{ do: 'click', ref: 'e2', why: 'what they said' }]),
      done('d1', 'ok'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    agent.tell('open members')
    await until(() => model.calls.length === 1)
    agent.tell('no, webhooks')
    await agent.idle()
    expect(aborted).toBe(true)
    expect(page.acted).toEqual([{ do: 'click', ref: 'e2' }])
    expect(model.calls[1]!.at(-1)!.content).toContain('no, webhooks')
  })

  it('marks a step failed when its expect never shows, and stops the batch', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([
      act('a1', [{ do: 'click', ref: 'e1', why: 'm', expect: 'Billing invoices' }, { do: 'click', ref: 'e2', why: 'w' }]),
      done('d1', 'ok'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, expectTimeoutMs: 50 })
    agent.tell('go')
    await agent.idle()
    expect(page.acted).toEqual([{ do: 'click', ref: 'e1' }])
    expect(agent.intents().map(intent => intent.state)).toEqual(['failed', 'cancelled'])
  })

  it('marks a step stale when its ref is not on the screen', async () => {
    const { page, watcher } = setup()
    const agent = new Updraft({ llm: new ScriptedModel([act('a1', [{ do: 'click', ref: 'e99', why: 'x' }]), done('d1', 'ok')]), driver: page, watcher, holdBaseMs: 0 })
    agent.tell('go')
    await agent.idle()
    expect(agent.intents()[0]).toMatchObject({ state: 'stale', note: 'ref e99 is not on the screen' })
  })

  it('reads text-rich pages as words, and adds a picture when words are thin or a step went wrong', async () => {
    const { page, watcher } = setup()
    page.buttons = Array.from({ length: 30 }, (_, index) => ({ ref: `e${index + 1}`, name: `Setting number ${index + 1} with a long label`, y: 40 + index * 30 }))
    const model = new ScriptedModel([act('a1', [{ do: 'click', ref: 'e2', why: 'x' }]), act('a2', [{ do: 'click', ref: 'e99', why: 'gone' }]), done('d', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    agent.tell('go')
    await agent.idle()
    expect(model.calls[0]!.at(-1)!.attachments).toBeUndefined()
    expect(model.calls[1]!.at(-1)!.attachments).toBeUndefined()
    expect(model.calls[2]!.at(-1)!.attachments).toHaveLength(1)
  })

  it('tells the model once when its steps keep changing nothing', async () => {
    const { page, watcher } = setup()
    const presses = Array.from({ length: 4 }, (_, index) => act(`p${index}`, [{ do: 'press', key: 'End', why: 'look further' }]))
    const model = new ScriptedModel([...presses, done('d', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    agent.tell('find it')
    await agent.idle()
    const nudges = agent.messages.filter(message => message.content.includes('changed nothing on the screen'))
    expect(nudges).toHaveLength(1)
  })

  it('ages old frames into words in one batch', async () => {
    const { page, watcher } = setup()
    const replies = Array.from({ length: 9 }, (_, index) => act(`a${index}`, [{ do: 'click', ref: index % 2 ? 'e1' : 'e2', why: 'flip' }]))
    const model = new ScriptedModel([...replies, done('d', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, maxImages: 4, images: 'changes' })
    agent.tell('flip a lot')
    await agent.idle()
    const images = (messages: readonly { attachments?: unknown[] }[]) => messages.reduce((sum, message) => sum + (message.attachments?.length ?? 0), 0)
    for (const call of model.calls) expect(images(call)).toBeLessThanOrEqual(4)
    expect(agent.messages.some(message => message.content.includes('[image dropped'))).toBe(true)
  })
})
