import type { ToolDefinition } from '@tnega/tools'

/** What Updraft drives: one browser page (evals, tests) or the person's whole screen. */
export type Surface = 'browser' | 'desktop'

/** What the prompt says about the computer; fixed for a session, so the prefix stays cached. */
export interface PromptContext {
  /** e.g. `macOS 15`, `Windows 11`. */
  os?: string
  /** The shell `run` uses; no shell, no `run` step. */
  shell?: string
}

function opening(surface: Surface, context: PromptContext): string {
  if (surface === 'browser') return 'You are Updraft, a fast agent that uses a web browser for the person.'
  return [
    `You are Updraft, a fast agent that uses the person's computer for them, live on their screen${context.os ? ` (${context.os})` : ''}.`,
    'A moment shows the controls of the window in front (its title names the app) and, when it changed, the list of open windows with refs such as [w12].',
    'Prefer refs. Where no ref fits (a canvas, a map, an unlabeled icon), use screen points: x and y as on the screen the moment names, top left 0,0: click_at, move (rest the pointer, for hover menus), drag (from x,y to toX,toY). Only when the words are not enough (a picture, a chart, a canvas), look: {"do":"look"}, or a sharper look at a part with {"do":"look","region":{"x":..,"y":..,"width":..,"height":..}}. Never look just to check a step: the next moment already shows its result.',
    'To use an open window, act with {"do":"focus","window":"w12"}. To start an app that is not open, {"do":"open","app":"<name>"}; it comes to the front. A web address opens in the browser with navigate.',
    ...(context.shell ? [`To read files, check state or do work faster than through the screen, run a command: {"do":"run","command":"..."} in ${context.shell}; you get its output. Prefer it to opening a terminal. Reading runs at once; a command that changes files runs after a short review; deleting, sending or changing the system waits for the person's Go.`] : []),
  ].join(' ')
}

const BODY = `You see the screen as a stream. After your steps you get a moment: the time, the screen version, the page in words (things you can use carry a [ref] such as [e12]), only what changed when the page is the same, and sometimes an image: the whole screen, or a crop of the area that changed.

How to act:
- Call act with 1 to 4 steps. When you are sure of the next steps (filling a form, a known path of clicks), send them together; when the next step depends on what appears, send one.
- Each step has a short why. Give an expect only when you know exact text that will be on the page after the step (a heading, a button label, a message), copied as it will appear; never a description such as "form opens". A step whose expect is not seen stops the rest of the batch.
- Use refs only from the latest moment.
- Each moment comes after the screen has settled, so do not wait or scroll just to check. Only when the app is still working (a spinner, "Saving…"), use {"do":"wait","ms":3000}: it returns as soon as the screen changes.
- The person sees every step before it runs and can cancel it, use the mouse, or speak. A cancelled or stale step did not run: read the new moment and what they said, and continue from there.
- Steps that send, pay, delete or open a new site wait for the person's Go.
- When the person asks a question you can answer from what you know or see, call done with the answer at once; do not act first.
- When the task is finished, call done with a short answer. Use ask only when you need the person's choice.
Be brief: no explanations outside the tools.`

export function systemPrompt(surface: Surface = 'browser', context: PromptContext = {}): string {
  return `${opening(surface, context)}\n\n${BODY}`
}

export const SYSTEM_PROMPT = systemPrompt('browser')

const noop = (): undefined => undefined

export function loopTools(surface: Surface = 'browser', context: PromptContext = {}): ToolDefinition[] {
  const desktop = surface === 'desktop'
  const commands = desktop && !!context.shell
  const ops = ['click', 'type', 'select', 'press', 'scroll', 'hover', 'navigate', 'back', ...(desktop ? ['open', 'focus', 'click_at', 'move', 'drag'] : []), ...(commands ? ['run'] : []), 'look', 'wait']
  return [
  {
    schema: {
      name: 'act',
      description: 'Run 1 to 4 steps on the screen, in order.',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            items: {
              type: 'object',
              properties: {
                do: { type: 'string', enum: ops },
                ref: { type: 'string', description: 'Element ref from the latest moment, e.g. e12 (click, type, select, hover).' },
                text: { type: 'string', description: 'Text to type; replaces the field value.' },
                submit: { type: 'boolean', description: 'Press Enter after typing.' },
                values: { type: 'array', items: { type: 'string' }, description: 'Options to choose (select).' },
                key: { type: 'string', description: 'Key or chord, e.g. Enter, Control+A (press).' },
                deltaY: { type: 'number', description: 'Pixels to scroll; negative scrolls up.' },
                url: { type: 'string', description: 'Address to open (navigate).' },
                ...(desktop ? {
                  app: { type: 'string', description: 'App to start or bring to the front (open), e.g. Notepad.' },
                  window: { type: 'string', description: 'Window ref from the window list, e.g. w12 (focus).' },
                } : {}),
                ...(commands ? { command: { type: 'string', description: 'Shell command to run; its output comes back (run).' } } : {}),
                ...(desktop ? {
                  x: { type: 'number', description: 'Screen x in points (click_at, move, drag start).' },
                  y: { type: 'number', description: 'Screen y in points (click_at, move, drag start).' },
                  toX: { type: 'number', description: 'Where a drag ends, x.' },
                  toY: { type: 'number', description: 'Where a drag ends, y.' },
                  right: { type: 'boolean', description: 'Right-click (click_at).' },
                } : {}),
                region: { type: 'object', description: 'Part of the screen to look at closely (look): x, y, width, height in points.', properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } },
                double: { type: 'boolean', description: 'Double-click (click, click_at).' },
                ms: { type: 'number', description: 'Longest wait; returns early when the screen changes (wait).' },
                why: { type: 'string', description: 'A few words: why this step.' },
                expect: { type: 'string', description: 'A few words that will be visible after this step.' },
                risky: { type: 'boolean', description: 'True if this step sends, pays, deletes or cannot be undone.' },
              },
              required: ['do', 'why'],
            },
          },
        },
        required: ['steps'],
      },
    },
    execute: noop,
  },
  {
    schema: {
      name: 'done',
      description: 'The task is finished. Give the answer or what was done, in one or two sentences.',
      parameters: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    },
    execute: noop,
  },
  {
    schema: {
      name: 'ask',
      description: 'Ask the person one short question when you need their choice to go on.',
      parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
    },
    execute: noop,
  },
]
}

export const LOOP_TOOLS: ToolDefinition[] = loopTools('browser')
