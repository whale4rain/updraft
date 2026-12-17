/**
 * Speed gate (design, Phase U2): the same 6 tasks on the same model
 * (deepseek-v4-flash, low effort): tnega's browser tools in a plain tool loop,
 * against Updraft's loop. Usage: node evals/gate/run.mjs <tnega|updraft> <reps> <out.json>
 * In a proxied container: NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=<proxy CA>.
 */
import fs from 'node:fs'
import { Context } from '@tnega/core'
import { tools } from '@tnega/tools'
import { browserPlaywright } from '@tnega/browser-playwright'
import { toolBrowser } from '@tnega/tool-browser'
import { startBrowserRun } from '@updraft/browser-driver'
import { deepseek } from '@updraft/model'
import { Recorder } from '@updraft/report'
import { startShop } from './shop.mjs'
import { TASKS, cost } from './tasks.mjs'

const MODEL = 'deepseek-v4-flash'
const MAX_STEPS = 30
/** Updraft's arm: thinking off (default) or low, to weigh speed against getting it right. */
const THINKING = process.env.THINKING === 'low' ? 'low' : 'off'

async function llm(messages, toolDefs) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer set-by-proxy' }, body: JSON.stringify({ model: MODEL, messages, tools: toolDefs, reasoning_effort: 'low' }) })
      const json = await response.json()
      if (json.choices) return json
    } catch {
      // retried below
    }
    await new Promise(resolve => setTimeout(resolve, 3000))
  }
  throw new Error('llm failed')
}

async function tnegaArm(task) {
  const shop = await startShop()
  const base = `http://127.0.0.1:${shop.address().port}`
  const ctx = new Context()
  await ctx.plugin(tools)
  const provider = await ctx.plugin(browserPlaywright, { launch: { headless: true } })
  await ctx.plugin(toolBrowser)
  const registry = ctx.get('tools')
  const defs = registry.list().filter(tool => tool.schema.name.startsWith('browser_') && tool.schema.name !== 'browser_take_screenshot').map(tool => ({ type: 'function', function: tool.schema }))
  defs.push({ type: 'function', function: { name: 'answer', description: 'Give the final answer and stop.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } })
  const messages = [{ role: 'system', content: 'You operate a web browser through tools to do what the user asks. Be efficient. Call answer when done.' }, { role: 'user', content: task.prompt(base) }]
  const usage = { hit: 0, miss: 0, out: 0, modelMs: 0 }
  const started = Date.now()
  let steps = 0
  let answer = null
  try {
    while (steps < MAX_STEPS && answer === null) {
      steps++
      const asked = Date.now()
      const json = await llm(messages, defs)
      usage.modelMs += Date.now() - asked
      const message = json.choices[0].message
      usage.hit += json.usage.prompt_cache_hit_tokens ?? 0
      usage.miss += json.usage.prompt_cache_miss_tokens ?? 0
      usage.out += json.usage.completion_tokens
      messages.push({ role: 'assistant', content: message.content ?? '', ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}), ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}) })
      if (!message.tool_calls?.length) { messages.push({ role: 'user', content: 'Use the tools; call answer when done.' }); continue }
      for (const call of message.tool_calls) {
        let args = {}
        try { args = JSON.parse(call.function.arguments || '{}') } catch { args = {} }
        let result
        if (call.function.name === 'answer') { answer = String(args.text); result = 'ok' }
        else { const out = await registry.execute(call.function.name, args, {}); result = out.ok ? String(out.output) : `Error: ${out.error?.message}` }
        messages.push({ role: 'tool', tool_call_id: call.id, content: result })
      }
    }
  } finally {
    await provider.dispose()
    shop.close()
  }
  return { steps, secs: (Date.now() - started) / 1000, ...usage, answer, ok: !!(answer && task.check(answer, shop)) }
}

async function updraftArm(task) {
  const shop = await startShop()
  const base = `http://127.0.0.1:${shop.address().port}`
  const server = await startBrowserRun({ llm: deepseek({ model: MODEL, thinking: THINKING }), holdBaseMs: 0, autoGo: true, ...(process.env.LOG_DIR ? { logPath: `${process.env.LOG_DIR}/${task.id}-${Date.now()}.jsonl` } : {}), ...(process.env.IMAGES ? { images: process.env.IMAGES } : {}) })
  const usage = { hit: 0, miss: 0, out: 0, modelMs: 0 }
  // One run report per task (REPORT_DIR): where the time went, step by step.
  if (process.env.REPORT_DIR) {
    const recorder = new Recorder({ dir: process.env.REPORT_DIR, settings: { model: MODEL, thinking: THINKING, task: task.id, surface: 'browser' } })
    server.agent.on(event => recorder.take(event))
  }
  let steps = 0
  let answer = null
  const intents = {}
  server.agent.on(event => {
    if (event.type === 'usage') {
      steps++
      usage.hit += event.cachedTokens
      usage.miss += event.promptTokens - event.cachedTokens
      usage.out += event.completionTokens
      usage.modelMs += event.ms
    }
    if (event.type === 'say' && event.final) answer = event.text
    if (event.type === 'intent' && ['done', 'failed', 'stale', 'cancelled'].includes(event.intent.state)) intents[event.intent.state] = (intents[event.intent.state] ?? 0) + 1
  })
  const started = Date.now()
  try {
    server.agent.tell(task.prompt(base))
    await Promise.race([server.agent.idle(), new Promise(resolve => setTimeout(resolve, 240_000))])
  } finally {
    await server.close()
    shop.close()
  }
  return { steps, secs: (Date.now() - started) / 1000, ...usage, intents, answer, ok: !!(answer && task.check(answer, shop)) }
}

const [arm, reps, out] = [process.argv[2], Number(process.argv[3] ?? 1), process.argv[4]]
const results = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : []
for (let rep = 0; rep < reps; rep++) {
  for (const task of TASKS.filter(item => !process.env.ONLY || process.env.ONLY.split(',').includes(item.id))) {
    try {
      const result = await (arm === 'tnega' ? tnegaArm(task) : updraftArm(task))
      const row = { task: task.id, arm: arm === 'updraft' ? `updraft-thinking-${THINKING}${process.env.IMAGES ? `-${process.env.IMAGES}` : ''}` : arm, rep, ...result, costUsd: +cost(result).toFixed(6), answer: result.answer?.slice(0, 160) }
      console.log(JSON.stringify(row))
      results.push(row)
    } catch (error) {
      console.log(task.id, 'ERR', String(error).slice(0, 300))
    }
    fs.writeFileSync(out, JSON.stringify(results, null, 1))
  }
}
process.exit(0)
