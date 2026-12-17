# Updraft

A fast screen agent that lives on your screen. A small floating bar takes
what you type or say; a see-through layer over the whole screen shows the
agent's cursor gliding to its target and what it is about to do, before it
does it. You can cancel any step (Esc), say "stop", or just use your mouse:
the agent pauses the moment you do. Steps that send, pay, delete or open a
new site wait for your Go. One low-effort model (DeepSeek Flash) does
everything, and it watches the screen as live video instead of asking for a
screenshot each step.

Design: [`docs/design/updraft-design.html`](docs/design/updraft-design.html).

## Run it

```sh
git submodule update --init
pnpm install
pnpm updraft          # builds and starts the app
```

The bar appears at the bottom of your screen. On first start it asks for
your DeepSeek key (kept in the OS keychain), or set `DEEPSEEK_API_KEY`.
`Ctrl+Shift+Space` (`Cmd+Shift+Space` on a Mac) shows the bar, or hides it
when it has the keyboard; Esc in the bar hides it too. `Alt+Shift+Space`
(`Option+Shift+Space`) starts or stops talking. Change either in
`shortcuts.json` in the app's data folder, e.g.
`{ "toggle": "CommandOrControl+Shift+U", "talk": "CommandOrControl+Shift+J" }`
(Cmd+T is left alone on purpose: every browser uses it). **Talk** turns on voice: speak a task, say "go" or "cancel" for a
waiting step, "stop" to stop; Updraft says its answers and questions out
loud, and stops talking when you talk over it.

It reads and drives apps with [cua-driver](https://cua.ai/docs/cua-driver)
through tnega's computer seam (Windows and macOS; install it once, or set
`TNEGA_CUA_DRIVER`). The screen video uses the OS screen-capture permission;
Updraft's own windows are left out of the capture on Windows and macOS.
Besides the screen, Updraft can run a shell command (`run`) and read its
output. Commands that only read (`ls`, `git status`, `cat`…) run at once;
ordinary changes (`mkdir`, `git commit`, `npm install`) show for 3 seconds
and then run (Esc cancels, Enter runs now); deleting, sending or changing the
system, or reading keys, waits for your Go (Enter, or the Go button).

Each task writes a report to the app's `reports` folder (or
`UPDRAFT_REPORT_DIR`): where the time went (seeing the screen, the model,
steps, commands, holds, waiting on you) with p50 and p90, the model's tokens,
and every step with its outcome, as JSON and Markdown.
The model's thinking is off; `UPDRAFT_THINKING=low` turns it on (see
`docs/eval/2026-12-17-thinking`).

## How it works

| Package | Does |
| --- | --- |
| `packages/stream` | frames in, settle (no repaint for 150 ms), tile diff, crops, keyframes |
| `packages/intent` | the intent type, its lifecycle (Proposed → Ready → Running → Done, or Cancelled / Stale / Failed), the guard |
| `packages/versions` | one version counter, the input lease, commit validation (your input always wins) |
| `packages/loop` | the one-model loop: moments, batches of 1–4 steps with expects, compaction |
| `packages/log` | the session's durable event log and a replay check |
| `packages/model` | the one model: DeepSeek Flash at low effort |
| `packages/computer-driver` | the loop's screen on your computer: the window in front as a tree, steps as real input (tnega `ctx.computer`) |
| `packages/report` | a report per task: time per phase with p50/p90, model tokens, every step (JSON and Markdown) |
| `packages/commands` | the `run` step: one shell command on your computer, its output and exit code (the guard decides what waits for Go) |
| `packages/voice` | voice mode's decisions: which words are Go / Cancel / Stop, what to say out loud |
| `packages/browser-driver` | the loop on a headless browser, for evals and tests only |
| `apps/desktop` | the app: the overlay, the floating bar, the screen video, voice (Electron) |
| `evals/gate` | the speed gate: 6 browser tasks, Updraft against tnega's browser tools |

tnega is a pinned git submodule (`tnega/`); Updraft uses its LLM client,
computer, speech and voice-client packages and never edits them from here.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`. The browser test in
`packages/browser-driver/test` launches Chromium (set `UPDRAFT_BROWSER` to a
binary if Playwright cannot find one). `pnpm --filter @updraft/desktop smoke`
runs the real app on a virtual X screen (Linux: Xvfb, openbox, xcompmgr,
ImageMagick) next to a Chromium window, with the real model, and saves
screenshots; only cua-driver is swapped for a CDP stand-in there.
