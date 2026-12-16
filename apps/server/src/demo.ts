/** A small settings page to try Updraft on without the internet: `pnpm updraft --demo`. */
export const DEMO_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Team settings</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f4f8fa;color:#14232b}main{max-width:720px;margin:40px auto;padding:0 24px}
h1{font-size:26px;margin:0 0 16px}li{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #dde8ec}
ul{list-style:none;padding:0;margin:0 0 24px}button{font:inherit;border:0;border-radius:8px;padding:6px 14px;background:#e1ecf0;cursor:pointer}
section{background:#fff;border-radius:12px;padding:16px 20px;box-shadow:0 2px 8px rgba(0,0,0,.06)}label{display:block;margin:8px 0}input{font:inherit;width:100%;padding:8px;border:1px solid #c9d8de;border-radius:8px}
.danger{background:#fde2e2}</style></head><body><main>
<h1>Team settings</h1>
<ul>${['Billing', 'Members', 'Roles', 'Webhooks', 'Audit log'].map(name => `<li>${name}<button onclick="openPanel('${name}')" aria-label="Edit ${name}">Edit</button></li>`).join('')}</ul>
<section id="panel" hidden><h2 id="pt"></h2><label>Endpoint URL <input id="u"></label><label>Secret name <input id="n"></label>
<button onclick="save()">Save</button> <button class="danger" onclick="document.getElementById('s').textContent='Deleted'">Delete</button><p id="s" role="status"></p></section>
</main><script>function openPanel(n){document.getElementById('panel').hidden=false;document.getElementById('pt').textContent=n;document.getElementById('s').textContent=''}
function save(){document.getElementById('s').textContent='Saving…';setTimeout(()=>{document.getElementById('s').textContent='Saved '+document.getElementById('u').value},900)}</script></body></html>`
