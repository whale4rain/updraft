# Updraft

A fast screen agent. It watches a live screen stream instead of asking for
screenshots, shows each action's intent (target box, cursor path) as Ready
before it runs, and lets you cancel a step, take the mouse, or correct it in
words at any time. One low-effort model (DeepSeek Flash by default) does
everything.

Design: [`docs/design/updraft-design.html`](docs/design/updraft-design.html).

## Run it

```sh
git submodule update --init
pnpm install
pnpm build                      # the web UI
pnpm updraft --demo             # a sample page; or --url https://…
```

Open <http://127.0.0.1:4710>. Options: `--port`, `--model`, `--effort`
(default `low`), `--hold <ms>` (shortest Ready hold), `--headed`,
`--browser <path>`, `--log <file.jsonl>`, `--images auto|changes|keyframes|none`
(which pictures the model gets; `auto` sends words and adds a picture only
when the page has little text or a step went wrong).

The model key comes from `DEEPSEEK_API_KEY` (`DEEPSEEK_BASE_URL` to point
elsewhere). Behind an HTTPS proxy, Node needs `NODE_USE_ENV_PROXY=1` and the
proxy's CA in `NODE_EXTRA_CA_CERTS`.

## How it works

| Package | Does |
| --- | --- |
| `packages/stream` | frames in, settle (no repaint for 150 ms), tile diff, crops, keyframes |
| `packages/intent` | the intent type, its lifecycle (Proposed → Ready → Running → Done, or Cancelled / Stale / Failed), the guard |
| `packages/versions` | one version counter, the input lease, commit validation (your input always wins) |
| `packages/loop` | the one-model loop: moments, batches of 1–4 steps with expects, compaction |
| `packages/log` | the session's durable event log and a replay check |
| `apps/server` | a Playwright browser, the loop, and the HTTP API (SSE out, POST in) |
| `apps/web` | the screen-first UI |
| `evals/gate` | the speed gate: 6 browser tasks, Updraft against tnega's browser tools |

tnega is a pinned git submodule (`tnega/`); Updraft uses its LLM client and
browser packages and never edits them from here.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`. The browser test in
`apps/server/test` launches Chromium (set `UPDRAFT_BROWSER` to a binary if
Playwright cannot find one).
