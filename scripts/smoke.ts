/**
 * One live task on DeepSeek against a small local page. Needs network access
 * to api.deepseek.com (in a proxied container: NODE_USE_ENV_PROXY=1 and the
 * proxy's CA in NODE_EXTRA_CA_CERTS).
 */
import { createServer } from 'node:http'
import { startBrowserRun } from '../packages/browser-driver/src/index.js'

const PAGE = `<!doctype html><title>Team</title><h1 id="h">Team settings</h1>
<ul>${['Billing', 'Members', 'Roles', 'Webhooks', 'Audit log'].map(name => `<li>${name} <button onclick="openPanel('${name}')">Edit</button></li>`).join('')}</ul>
<section id="panel" hidden><h2 id="pt"></h2><label>Endpoint URL <input id="u"></label> <button onclick="setTimeout(()=>{document.getElementById('s').textContent='Saved '+document.getElementById('u').value},700)">Save</button><p id="s"></p></section>
<script>function openPanel(n){document.getElementById('panel').hidden=false;document.getElementById('pt').textContent=n}</script>`

const site = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE) })
await new Promise<void>(done => site.listen(0, '127.0.0.1', done))
const address = site.address()
const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`
const server = await startBrowserRun({ startUrl: url, holdBaseMs: 0 })
const started = Date.now()
server.agent.on(event => {
  const t = ((Date.now() - started) / 1000).toFixed(1)
  if (event.type === 'intent' && ['done', 'cancelled', 'stale', 'failed'].includes(event.intent.state)) console.log(t, event.intent.state, JSON.stringify(event.intent.step), event.intent.note ?? '')
  if (event.type === 'usage') console.log(t, 'model', `${event.ms} ms`, `in ${event.promptTokens} (cached ${event.cachedTokens})`, `out ${event.completionTokens}`)
  if (event.type === 'say') console.log(t, 'say', event.text)
  if (event.type === 'status') console.log(t, 'status', event.status, event.note ?? '')
})
server.agent.tell(process.argv[2] ?? 'Set the Webhooks endpoint URL to https://hooks.example.com/x and save it.')
await server.agent.idle()
console.log('total', ((Date.now() - started) / 1000).toFixed(1), 's')
await server.close()
site.close()
