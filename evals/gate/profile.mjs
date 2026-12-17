/** Where one Updraft run spends its time: ONLY=<task id> node … evals/gate/profile.mjs */
import { PlaywrightBrowserHost } from '@tnega/browser-playwright'
import { Watcher } from '@updraft/stream'
import { startBrowserRun } from '@updraft/browser-driver'
import { deepseek } from '@updraft/model'
import { startShop } from './shop.mjs'
import { TASKS } from './tasks.mjs'
const T = {}
const wrap = (proto, name, label) => { const f = proto[name]; proto[name] = async function (...a) { const s = Date.now(); try { return await f.apply(this, a) } finally { T[label] = (T[label] ?? 0) + Date.now() - s; T[label + '#'] = (T[label + '#'] ?? 0) + 1 } } }
wrap(PlaywrightBrowserHost.prototype, 'tree', 'tree'); wrap(PlaywrightBrowserHost.prototype, 'run', 'run'); wrap(Watcher.prototype, 'settle', 'settle'); wrap(Watcher.prototype, 'waitForChange', 'waitForChange')
const task = TASKS.find(t => t.id === (process.env.ONLY ?? 'shop-settings'))
const shop = await startShop(); const base = `http://127.0.0.1:${shop.address().port}`
const server = await startBrowserRun({ llm: deepseek('deepseek-v4-flash'), holdBaseMs: 0, autoGo: true })
let model = 0, lastEnd = Date.now(), gaps = []
server.agent.on(e => { if (e.type === 'usage') { model += e.ms }; if (e.type === 'status' && e.status === 'thinking') { gaps.push(Date.now() - lastEnd) } ; if (e.type==='usage') lastEnd = Date.now(); if (e.type==='intent' && ['failed','stale'].includes(e.intent.state)) console.log(e.intent.state, e.intent.note, JSON.stringify(e.intent.step), e.intent.expect) })
const s = Date.now(); server.agent.tell(task.prompt(base)); await server.agent.idle()
console.log({ total: Date.now() - s, model, ...T, gaps })
await server.close(); shop.close(); process.exit(0)
