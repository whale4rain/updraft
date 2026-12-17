# Updraft development guide

Updraft is a fast screen agent: a live screen stream in, one low-effort model,
every action shown as an intent (Ready, then Running) that the person can
cancel or override. The design is `docs/design/updraft-design.html`.

## Boundary with tnega

- tnega is in `tnega/` (git submodule, pinned). Updraft uses its packages
  (`@tnega/llm`, `@tnega/browser*`, `@tnega/tool-browser/view`, …) as they are.
- Never edit files under `tnega/` from this repository. When Updraft needs a
  hook, add a generic one in tnega (a PR there), then pin the new commit here.
- Never use the name of OpenAI's product this was inspired by in names, files
  or text.

## Rules

- One package, one job (the root `README.md` lists them). The loop talks to
  the screen only through `ScreenDriver` and a `FrameSource`, so the browser
  can be swapped for a desktop driver later.
- The person always wins: anything they do bumps the version clock, and an
  intent based on an older version never runs (`validateCommit`). Keep the
  replay check (`ranAfterHuman`) passing.
- High-risk steps (send, pay, delete, secrets, new sites) wait for Go. Shell
  commands come in three tiers: reading runs, ordinary changes run after a
  short review (cancel with Esc, run now with Enter), deleting, sending or
  changing the system waits for Go. The model may raise a risk, never lower it.
- Keep the model's prompt prefix stable between steps (cache); images age into
  words only in batches or at compaction.
- TypeScript strict, no `any`, type assertions or lint-disable comments to get
  past an error. Tests sit in each package's `test/`; web tests next to the
  source.
- Updraft is an app on the person's screen (`apps/desktop`): a floating bar
  and a click-through overlay. Never a web page or a demo site.
- UI: colours only from the variables in `apps/desktop/src/tokens.css`, light and
  dark together; pink is reserved for the agent (its cursor, target and the
  things that need the person). Words on buttons; every control reachable by
  keyboard; motion respects `prefers-reduced-motion`.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`. Conventional Commits, subjects
under 72 characters.
