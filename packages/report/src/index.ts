import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, type Intent } from '@updraft/intent'
import type { LoopEvent, TimingPhase } from '@updraft/loop'

/**
 * A report per task: where the time went (seeing, the model, steps, commands,
 * holds, the person), the spread of each, the model's tokens, and every step
 * with its outcome. Written as JSON (to compare runs) and Markdown (to read),
 * so a slow or wrong run can be traced to its bottleneck afterwards.
 */

export interface Spread {
  count: number
  totalMs: number
  p50: number
  p90: number
  max: number
}

export interface StepRow {
  id: string
  /** The step kind (`click`, `run`, …). */
  do: string
  what: string
  risk: Intent['risk']
  state: Intent['state']
  note?: string
  /** Proposed to running, and running to its end, in ms. */
  waitedMs?: number
  ranMs?: number
}

export interface RunReport {
  version: 1
  task: string
  startedAt: string
  outcome: 'done' | 'stopped' | 'error'
  totalMs: number
  /** Time that was Updraft's: the total less the person's (Go, taking the mouse). */
  agentMs: number
  personMs: number
  /** From the message to the first step that ran. */
  firstActionMs?: number
  answer?: string
  phases: Partial<Record<TimingPhase, Spread>>
  model: { calls: number; promptTokens: number; cachedTokens: number; completionTokens: number; ms: Spread }
  steps: StepRow[]
  counts: Record<Intent['state'], number>
  compactions: number
  /** How the run was set up (model, thinking, surface…), as the app passes it. */
  settings: Record<string, string | number | boolean>
}

export function spread(values: readonly number[]): Spread {
  if (!values.length) return { count: 0, totalMs: 0, p50: 0, p90: 0, max: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  return { count: sorted.length, totalMs: Math.round(sorted.reduce((sum, value) => sum + value, 0)), p50: Math.round(at(0.5)), p90: Math.round(at(0.9)), max: Math.round(sorted.at(-1) ?? 0) }
}

export interface RecorderOptions {
  settings?: RunReport['settings']
  /** Where each report goes; nothing is written without it. */
  dir?: string
  now?: () => number
  /** Called with each finished report. */
  onReport?: (report: RunReport, files?: { json: string; markdown: string }) => void
}

interface TaskState {
  text: string
  started: number
  timings: Array<{ phase: TimingPhase; ms: number }>
  usage: Array<{ ms: number; prompt: number; cached: number; completion: number }>
  intents: Map<string, Intent>
  /** When each intent first reached each state. */
  seen: Map<string, Partial<Record<Intent['state'], number>>>
  firstRun?: number
  answer?: string
  compactions: number
}

const PHASES: readonly TimingPhase[] = ['see', 'think', 'check', 'act', 'command', 'expect', 'hold', 'person']

/** Listens to the loop and writes one report per task. */
export class Recorder {
  private _task: TaskState | undefined
  private readonly _now: () => number
  private _written: Promise<void> = Promise.resolve()

  constructor(private readonly _options: RecorderOptions = {}) {
    this._now = _options.now ?? Date.now
  }

  /** Feed every loop event: `agent.on(event => recorder.take(event))`. */
  take(event: LoopEvent): void {
    if (event.type === 'task' && event.phase === 'start') {
      this._task = { text: event.text, started: this._now(), timings: [], usage: [], intents: new Map(), seen: new Map(), compactions: 0 }
      return
    }
    const task = this._task
    if (!task) return
    switch (event.type) {
      case 'timing':
        task.timings.push({ phase: event.phase, ms: event.ms })
        return
      case 'usage':
        task.usage.push({ ms: event.ms, prompt: event.promptTokens, cached: event.cachedTokens, completion: event.completionTokens })
        return
      case 'intent': {
        task.intents.set(event.intent.id, event.intent)
        const seen = task.seen.get(event.intent.id) ?? {}
        seen[event.intent.state] ??= this._now()
        task.seen.set(event.intent.id, seen)
        if (event.intent.state === 'running') task.firstRun ??= this._now()
        return
      }
      case 'say':
        if (event.final) task.answer = event.text
        return
      case 'compacted':
        task.compactions += 1
        return
      case 'task':
        if (event.phase === 'end') {
          this._task = undefined
          this._finish(task, event.outcome, event.ms)
        }
        return
      default:
    }
  }

  /** Resolves when every report so far is on disk. */
  flushed(): Promise<void> {
    return this._written
  }

  private _finish(task: TaskState, outcome: RunReport['outcome'], totalMs: number): void {
    const phases: RunReport['phases'] = {}
    const byPhase = new Map<TimingPhase, number[]>()
    for (const timing of task.timings) byPhase.set(timing.phase, [...(byPhase.get(timing.phase) ?? []), timing.ms])
    for (const [phase, values] of byPhase) phases[phase] = spread(values)
    const personMs = phases.person?.totalMs ?? 0
    const counts: RunReport['counts'] = { proposed: 0, ready: 0, running: 0, done: 0, cancelled: 0, stale: 0, failed: 0 }
    const steps: StepRow[] = [...task.intents.values()].map(intent => {
      counts[intent.state] += 1
      const seen = task.seen.get(intent.id) ?? {}
      const end = seen.done ?? seen.failed
      return {
        id: intent.id,
        do: intent.step.do,
        what: describe(intent),
        risk: intent.risk,
        state: intent.state,
        ...(intent.note ? { note: intent.note.slice(0, 300) } : {}),
        ...(seen.proposed !== undefined && seen.running !== undefined ? { waitedMs: seen.running - seen.proposed } : {}),
        ...(seen.running !== undefined && end !== undefined ? { ranMs: end - seen.running } : {}),
      }
    })
    const report: RunReport = {
      version: 1,
      task: task.text,
      startedAt: new Date(task.started).toISOString(),
      outcome,
      totalMs,
      agentMs: Math.max(0, totalMs - personMs),
      personMs,
      ...(task.firstRun !== undefined ? { firstActionMs: task.firstRun - task.started } : {}),
      ...(task.answer ? { answer: task.answer } : {}),
      phases,
      model: {
        calls: task.usage.length,
        promptTokens: task.usage.reduce((sum, call) => sum + call.prompt, 0),
        cachedTokens: task.usage.reduce((sum, call) => sum + call.cached, 0),
        completionTokens: task.usage.reduce((sum, call) => sum + call.completion, 0),
        ms: spread(task.usage.map(call => call.ms)),
      },
      steps,
      counts,
      compactions: task.compactions,
      settings: this._options.settings ?? {},
    }
    const dir = this._options.dir
    if (!dir) {
      this._options.onReport?.(report)
      return
    }
    const name = report.startedAt.replace(/[:.]/gu, '-')
    const files = { json: join(dir, `${name}.json`), markdown: join(dir, `${name}.md`) }
    this._written = this._written.then(async () => {
      await mkdir(dir, { recursive: true })
      await writeFile(files.json, `${JSON.stringify(report, null, 2)}\n`)
      await writeFile(files.markdown, toMarkdown(report))
      this._options.onReport?.(report, files)
    }).catch(error => { console.warn(`Updraft: the run report was not written (${error instanceof Error ? error.message : String(error)})`) })
  }
}

const PHASE_WORDS: Record<TimingPhase, string> = {
  see: 'Seeing the screen (settle, read, picture)',
  think: 'Model',
  check: 'Reading the screen again before a step',
  act: 'Steps on the screen',
  command: 'Commands',
  expect: 'Checking expects',
  hold: 'Ready holds and reviews',
  person: 'Waiting on you (Go, your mouse)',
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`

/** The report as a page to read: the bottleneck first. */
export function toMarkdown(report: RunReport): string {
  const phases = PHASES.flatMap(phase => {
    const value = report.phases[phase]
    return value ? [{ phase, value }] : []
  })
  phases.sort((a, b) => b.value.totalMs - a.value.totalMs)
  const slowest = phases.find(item => item.phase !== 'person')
  const lines = [
    `# Updraft run, ${report.startedAt}`,
    '',
    `**Task:** ${report.task}`,
    '',
    `**Outcome:** ${report.outcome} in ${seconds(report.totalMs)} (${seconds(report.agentMs)} Updraft, ${seconds(report.personMs)} waiting on you)${report.firstActionMs !== undefined ? `; first step ran after ${seconds(report.firstActionMs)}` : ''}.`,
    ...(report.answer ? ['', `**Answer:** ${report.answer}`] : []),
    ...(slowest ? ['', `**Most of Updraft's time:** ${PHASE_WORDS[slowest.phase].toLowerCase()}, ${seconds(slowest.value.totalMs)} over ${slowest.value.count}.`] : []),
    '',
    '## Where the time went',
    '',
    '| Phase | Count | Total | p50 | p90 | Max |',
    '|---|---:|---:|---:|---:|---:|',
    ...phases.map(({ phase, value }) => `| ${PHASE_WORDS[phase]} | ${value.count} | ${seconds(value.totalMs)} | ${value.p50} ms | ${value.p90} ms | ${value.max} ms |`),
    '',
    '## Model',
    '',
    `${report.model.calls} calls, p50 ${report.model.ms.p50} ms, p90 ${report.model.ms.p90} ms. Tokens: ${report.model.promptTokens} in (${report.model.cachedTokens} cached), ${report.model.completionTokens} out. Compactions: ${report.compactions}.`,
    '',
    '## Steps',
    '',
    '| # | Step | Risk | Outcome | Waited | Ran |',
    '|---:|---|---|---|---:|---:|',
    ...report.steps.map((step, index) => `| ${index + 1} | ${step.what.replace(/\|/gu, '\\|')} | ${step.risk} | ${step.state}${step.note ? `: ${step.note.split('\n')[0]?.replace(/\|/gu, '\\|') ?? ''}` : ''} | ${step.waitedMs ?? '–'} ms | ${step.ranMs ?? '–'} ms |`),
    '',
    `Done ${report.counts.done}, cancelled ${report.counts.cancelled}, stale ${report.counts.stale}, failed ${report.counts.failed}.`,
    '',
    '## Settings',
    '',
    ...Object.entries(report.settings).map(([key, value]) => `- ${key}: ${String(value)}`),
    '',
  ]
  return lines.join('\n')
}
