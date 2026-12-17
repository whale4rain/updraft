/**
 * Runs Updraft's real app on a virtual X screen next to a Chromium window,
 * with the real model, and saves screenshots of the whole screen. Linux only
 * (Xvfb, openbox, xcompmgr, ImageMagick's `import`).
 *
 *   node apps/desktop/scripts/smoke.mjs [shots-dir]
 *
 * Env: SMOKE_CHROMIUM (browser binary), SMOKE_TASK (what to ask), and in a
 * proxied container NODE_USE_ENV_PROXY=1 for DeepSeek.
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const shots = process.argv[2] ?? fileURLToPath(new URL('../smoke-shots', import.meta.url))
const display = ':77'
const chromiumPath = process.env.SMOKE_CHROMIUM ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'

const PAGE = `<!doctype html><html><head><title>Team settings</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1d232b}
header{background:#fff;padding:18px 32px;box-shadow:0 1px 0 #e3e6ea}h1{margin:0;font-size:22px}
main{display:grid;grid-template-columns:240px 1fr;gap:28px;padding:28px 32px}
ul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#fff;border-radius:8px;margin-bottom:8px}
button{font:inherit;padding:6px 14px;border-radius:7px;border:0;background:#e8ebef;cursor:pointer}
section{background:#fff;border-radius:10px;padding:20px 24px}label{display:block;margin:10px 0 4px}
input{font:inherit;width:420px;padding:7px 10px;border:1px solid #cfd5dc;border-radius:7px}.row{margin-top:16px;display:flex;gap:10px}
#s{color:#1d6b52}</style></head><body><header><h1>Acme team settings</h1></header><main>
<ul>${['Billing', 'Members', 'Roles', 'Webhooks', 'Audit log'].map(name => `<li>${name} <button onclick="openPanel('${name}')">Edit ${name}</button></li>`).join('')}</ul>
<section id="panel" hidden><h2 id="pt"></h2><label for="u">Endpoint URL</label><input id="u" placeholder="https://"><div class="row"><button onclick="save()">Save</button><button onclick="ping()">Send test event</button></div><p id="s"></p></section>
<section id="none"><p>Choose a setting on the left.</p></section></main>
<script>function openPanel(n){document.getElementById('panel').hidden=false;document.getElementById('none').hidden=true;document.getElementById('pt').textContent=n}
function save(){setTimeout(()=>{document.getElementById('s').textContent='Saved '+document.getElementById('u').value},400)}
function ping(){setTimeout(()=>{document.getElementById('s').textContent='Test event sent to '+document.getElementById('u').value},400)}</script></body></html>`

function start(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, DISPLAY: display, ...env }, stdio: ['ignore', 'inherit', 'inherit'] })
  child.on('error', error => console.error(command, error.message))
  return child
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await import('./build.mjs')
await build({
  bundle: true, platform: 'node', target: 'node22', format: 'esm', logLevel: 'warning',
  external: ['electron', 'uiohook-napi', 'playwright-core'],
  banner: { js: "import { createRequire as __updraftRequire } from 'node:module'; const require = __updraftRequire(import.meta.url);" },
  entryPoints: [fileURLToPath(new URL('../test/smoke-app.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../out/smoke.js', import.meta.url)),
})

const site = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE) })
await new Promise(done => site.listen(0, '127.0.0.1', done))
const url = `http://127.0.0.1:${site.address().port}/`

if (!existsSync(chromiumPath)) throw new Error(`no Chromium at ${chromiumPath}; set SMOKE_CHROMIUM`)
const children = []
children.push(start('Xvfb', [display, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp']))
await sleep(800)
children.push(start('openbox', []))
children.push(start('xcompmgr', ['-n']))
await sleep(500)
children.push(start(chromiumPath, ['--no-sandbox', '--no-first-run', '--disable-gpu', '--remote-debugging-port=9333', `--user-data-dir=/tmp/updraft-smoke-${Date.now()}`, '--window-position=0,0', '--window-size=1920,1040', url]))
await sleep(3_000)

const electron = fileURLToPath(new URL('../node_modules/electron/dist/electron', import.meta.url))
const app = start(electron, ['--no-sandbox', '--disable-gpu', fileURLToPath(new URL('../out/smoke.js', import.meta.url))], { SMOKE_SHOTS: shots, ELECTRON_ENABLE_LOGGING: '1' })
const timeout = setTimeout(() => app.kill(), 180_000)
await new Promise(resolve => app.on('exit', resolve))
clearTimeout(timeout)
for (const child of children.reverse()) child.kill()
site.close()
console.log('shots in', shots, 'from', root)
