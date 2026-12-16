import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LLMAdapter, LLMCompletion } from '@tnega/agent'
import type { ModelMessage } from '@tnega/session'
import { startUpdraft, type UpdraftServer } from '../src/index.js'

const PAGE = `<!doctype html><title>Team</title><h1 id="h">Settings</h1>
<button onclick="document.getElementById('h').textContent='Webhooks'; document.getElementById('d').hidden=false">Webhooks</button>
<div id="d" hidden><label>URL <input id="u"></label><button onclick="document.getElementById('s').textContent='Saved '+document.getElementById('u').value">Save hook</button><p id="s"></p></div>`

let site: Server
let siteUrl = ''
beforeAll(async () => {
  site = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE) })
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done))
  const address = site.address()
  siteUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`
})
afterAll(() => new Promise<void>(done => site.close(() => done())))

/** Finds a ref by its name in the latest moment the model was sent. */
function refOf(messages: readonly ModelMessage[], name: string): string {
  const text = [...messages].reverse().find(message => message.role !== 'assistant' && /\[e\d+\]/u.test(message.content))?.content ?? ''
  const match = new RegExp(`\\[(e\\d+)\\] (?:button|textbox) "${name}`, 'u').exec(text)
  if (!match?.[1]) throw new Error(`no ref for ${name} in:\n${text}`)
  return match[1]
}

describe('Updraft on a real browser', () => {
  let server: UpdraftServer | undefined
  afterAll(async () => { await server?.close() })

  it('drives a page from the screencast, with refs, a batch and expects', async () => {
    const replies: Array<(messages: readonly ModelMessage[]) => Partial<LLMCompletion>> = [
      messages => ({ toolCalls: [{ id: 'a1', name: 'act', arguments: { steps: [{ do: 'click', ref: refOf(messages, 'Webhooks'), why: 'open', expect: 'Save hook' }] } }] }),
      messages => ({ toolCalls: [{ id: 'a2', name: 'act', arguments: { steps: [
        { do: 'type', ref: refOf(messages, 'URL'), text: 'https://hook.test', why: 'fill' },
        { do: 'click', ref: refOf(messages, 'Save hook'), why: 'save', expect: 'Saved https://hook.test' },
      ] } }] }),
      () => ({ toolCalls: [{ id: 'd', name: 'done', arguments: { answer: 'Saved.' } }] }),
    ]
    const seen: ModelMessage[][] = []
    const llm: LLMAdapter = {
      async complete(messages) {
        seen.push([...messages])
        const next = replies.shift()
        return { finishReason: 'tool_calls', ...(next ? next(messages) : {}) }
      },
    }
    server = await startUpdraft({ port: 0, startUrl: siteUrl, llm, holdBaseMs: 0, launch: { headless: true, ...(process.env.UPDRAFT_BROWSER ? { executablePath: process.env.UPDRAFT_BROWSER } : {}) } })
    server.agent.tell('add a webhook https://hook.test')
    await server.agent.idle()
    expect(server.agent.status).toBe('done')
    expect(server.agent.intents().map(intent => [intent.step.do, intent.state])).toEqual([['click', 'done'], ['type', 'done'], ['click', 'done']])
    const tree = await server.browser.tree()
    expect(JSON.stringify(tree.nodes)).toContain('Saved https://hook.test')
    // Every request had a picture of the screen or a crop of what changed.
    expect(seen.every(messages => messages.some(message => message.attachments?.length))).toBe(true)
  })
})
