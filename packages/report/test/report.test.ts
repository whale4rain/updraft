import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Intent } from '@updraft/intent'
import { Recorder, spread, toMarkdown, type RunReport } from '../src/index.js'

const intent = (state: Intent['state']): Intent => ({ id: 'i1', chunk: 1, step: { do: 'click', ref: 'e2' }, why: 'w', risk: 'low', basedOn: 1, target: { ref: 'e2', role: 'button', label: 'Save' }, state, at: {} })

describe('run report', () => {
  it('spreads timings into p50, p90 and max', () => {
    expect(spread([100, 200, 300, 400, 1000])).toEqual({ count: 5, totalMs: 2000, p50: 300, p90: 1000, max: 1000 })
    expect(spread([])).toMatchObject({ count: 0 })
  })

  it('writes one report per task, with the bottleneck first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'updraft-report-'))
    let clock = 1_000
    const reports: RunReport[] = []
    const recorder = new Recorder({ dir, now: () => clock, settings: { model: 'deepseek-v4-flash', thinking: 'off' }, onReport: report => reports.push(report) })
    recorder.take({ type: 'task', phase: 'start', text: 'save it' })
    recorder.take({ type: 'timing', phase: 'see', ms: 300 })
    recorder.take({ type: 'timing', phase: 'think', ms: 900 })
    recorder.take({ type: 'usage', promptTokens: 1200, cachedTokens: 1000, completionTokens: 40, ms: 900, contextTokens: 1240, window: 0 })
    recorder.take({ type: 'intent', intent: intent('proposed') })
    clock += 250
    recorder.take({ type: 'intent', intent: intent('running') })
    clock += 50
    recorder.take({ type: 'intent', intent: intent('done') })
    recorder.take({ type: 'timing', phase: 'person', ms: 2_000 })
    recorder.take({ type: 'say', text: 'Saved.', final: true })
    recorder.take({ type: 'task', phase: 'end', outcome: 'done', ms: 4_000 })
    await recorder.flushed()
    const report = reports[0]!
    expect(report).toMatchObject({ task: 'save it', outcome: 'done', totalMs: 4_000, personMs: 2_000, agentMs: 2_000, firstActionMs: 250, answer: 'Saved.' })
    expect(report.steps).toEqual([{ id: 'i1', do: 'click', what: 'Click "Save"', risk: 'low', state: 'done', waitedMs: 250, ranMs: 50 }])
    expect(report.model).toMatchObject({ calls: 1, promptTokens: 1200, cachedTokens: 1000 })
    const markdown = await readFile(join(dir, `${report.startedAt.replace(/[:.]/gu, '-')}.md`), 'utf8')
    expect(markdown).toContain("**Most of Updraft's time:** model, 0.9 s over 1.")
    expect(JSON.parse(await readFile(join(dir, `${report.startedAt.replace(/[:.]/gu, '-')}.json`), 'utf8'))).toEqual(report)
    expect(toMarkdown(report)).toBe(markdown)
    await rm(dir, { recursive: true, force: true })
  })
})
