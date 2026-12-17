import { describe, expect, it } from 'vitest'
import { Updraft, type CommandRunner, type LoopEvent, type ScreenWindow } from '../src/index.js'
import { ScriptedModel, act, done, setup, until } from './fixtures.js'

function says(agent: Updraft): string[] {
  const list: string[] = []
  agent.on((event: LoopEvent) => { if (event.type === 'say') list.push(event.text) })
  return list
}

describe('every message gets an answer', () => {
  it('starts a new task for words sent after Stop', async () => {
    const { page, watcher } = setup()
    let release: () => void = () => {}
    const model = new ScriptedModel([
      (_messages, signal) => new Promise((_resolve, reject) => {
        release = () => reject(new Error('aborted'))
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }),
      done('d1', 'It is 3 pm.'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    const said = says(agent)
    agent.tell('open settings')
    await until(() => agent.status === 'thinking')
    agent.stop()
    agent.tell('what time is it?')
    release()
    await agent.idle()
    expect(said).toEqual(['It is 3 pm.'])
    expect(model.calls.at(-1)!.at(-1)!.content).toContain('what time is it?')
  })

  it('asks the model again when it replies with nothing, then says something', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([{ content: '' }, { content: '' }])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    const said = says(agent)
    agent.tell('hi')
    await agent.idle()
    expect(model.calls).toHaveLength(2)
    expect(model.calls[1]!.at(-1)!.content).toMatch(/replied with nothing/)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(/no answer/)
  })

  it('passes on words written beside steps, and fills an empty done', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([
      { content: 'Opening members first.', toolCalls: [{ id: 'a1', name: 'act', arguments: { steps: [{ do: 'click', ref: 'e1', why: 'members' }] } }] },
      { content: 'Two members.', toolCalls: [{ id: 'd1', name: 'done', arguments: { answer: '' } }] },
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0 })
    const said = says(agent)
    agent.tell('how many members?')
    await agent.idle()
    expect(said).toEqual(['Opening members first.', 'Two members.'])
  })
})

describe('desktop steps', () => {
  it('runs a command and gives the model its output; one that changes things waits for Go', async () => {
    const { page, watcher } = setup()
    const ran: string[] = []
    const commands: CommandRunner = {
      shell: 'zsh on macOS',
      run: async command => {
        ran.push(command)
        return { code: 0, output: command === 'ls' ? 'notes.txt\n' : '' }
      },
    }
    const model = new ScriptedModel([
      act('a1', [{ do: 'run', command: 'ls', why: 'see files' }]),
      act('a2', [{ do: 'run', command: 'rm notes.txt', why: 'clean up' }]),
      done('d1', 'ok'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, surface: 'desktop', os: 'macOS', commands })
    expect(agent.messages[0]!.content).toContain('(macOS)')
    expect(agent.messages[0]!.content).toContain('zsh on macOS')
    agent.tell('tidy my folder')
    await until(() => agent.status === 'waiting-go')
    expect(ran).toEqual(['ls'])
    expect(model.calls[1]!.at(-1)!.content).toContain('exit 0\nnotes.txt')
    agent.go(agent.intents().find(intent => intent.state === 'ready')!.id)
    await agent.idle()
    expect(ran).toEqual(['ls', 'rm notes.txt'])
  })

  it('lists open windows only when they change, and switches with focus', async () => {
    const { page, watcher } = setup()
    const list: ScreenWindow[] = [
      { ref: 'w1', app: 'Notes', title: 'Groceries', front: true },
      { ref: 'w2', app: 'Safari', title: 'Example', front: false },
    ]
    const focused: string[] = []
    const driver = {
      tree: page.tree.bind(page),
      windows: async () => list,
      act: async (step: Parameters<typeof page.act>[0]) => {
        if (step.do === 'focus') {
          focused.push(step.window)
          return { note: 'Safari is in front' }
        }
        return page.act(step)
      },
    }
    const model = new ScriptedModel([act('a1', [{ do: 'click', ref: 'e1', why: 'x' }]), act('a2', [{ do: 'focus', window: 'w2', why: 'use Safari' }]), done('d1', 'ok')])
    const agent = new Updraft({ llm: model, driver, watcher, holdBaseMs: 0, surface: 'desktop' })
    agent.tell('switch to Safari')
    await agent.idle()
    expect(model.calls[0]!.at(-1)!.content).toContain('Open windows: [w1] Notes "Groceries" (front) · [w2] Safari "Example"')
    expect(model.calls[1]!.at(-1)!.content).not.toContain('Open windows')
    expect(focused).toEqual(['w2'])
  })
})

describe('points, looks, reviews and timings', () => {
  it('reads the words under a point, so a risky click at a point still waits for Go', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([act('a1', [{ do: 'click_at', x: 30, y: 190, why: 'the red one' }]), done('d1', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, surface: 'desktop' })
    agent.tell('delete it')
    await until(() => agent.status === 'waiting-go')
    expect(agent.intents()[0]).toMatchObject({ risk: 'high', target: { label: 'Delete team', box: { x: 18, y: 178, width: 24, height: 24 } } })
    agent.cancel()
    await agent.idle()
  })

  it('runs a step under review by itself after a few seconds, or at once on Go', async () => {
    const { page, watcher } = setup()
    const ran: string[] = []
    const commands: CommandRunner = { shell: 'bash on Linux', run: async command => { ran.push(command); return { code: 0, output: '' } } }
    const model = new ScriptedModel([
      act('a1', [{ do: 'run', command: 'mkdir notes', why: 'a folder' }]),
      act('a2', [{ do: 'run', command: 'touch notes/a.md', why: 'a file' }]),
      done('d1', 'ok'),
    ])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, surface: 'desktop', commands, reviewMs: 80 })
    const timings: string[] = []
    agent.on(event => { if (event.type === 'timing') timings.push(event.phase) })
    agent.tell('make a notes folder')
    await until(() => ran.length === 1)
    expect(agent.intents()[0]).toMatchObject({ risk: 'review', state: 'done' })
    await until(() => agent.intents().some(intent => intent.state === 'ready' && intent.step.do === 'run' && intent.step.command.startsWith('touch')))
    agent.go(agent.intents().find(intent => intent.state === 'ready')!.id)
    await agent.idle()
    expect(ran).toEqual(['mkdir notes', 'touch notes/a.md'])
    expect(timings).toEqual(expect.arrayContaining(['see', 'think', 'hold', 'command']))
  })

  it('sends a picture after a look, and says how the task went', async () => {
    const { page, watcher } = setup()
    const model = new ScriptedModel([act('a1', [{ do: 'look', why: 'check the canvas' }]), done('d1', 'ok')])
    const agent = new Updraft({ llm: model, driver: page, watcher, holdBaseMs: 0, images: 'none' })
    const tasks: LoopEvent[] = []
    agent.on(event => { if (event.type === 'task') tasks.push(event) })
    agent.tell('what is drawn there?')
    await agent.idle()
    expect(model.calls[1]!.at(-1)!.attachments).toHaveLength(1)
    expect(tasks.map(event => event.type === 'task' ? event.phase : '')).toEqual(['start', 'end'])
    expect(tasks[1]).toMatchObject({ outcome: 'done' })
  })
})
