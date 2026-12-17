import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EventLog, ranAfterHuman, readLog, redactRiskyText } from '../src/index.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('EventLog', () => {
  it('writes entries to disk and reads them back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'updraft-log-'))
    dirs.push(dir)
    const log = new EventLog(join(dir, 'a', 'session.jsonl'))
    log.write('intent', { id: 'i1', state: 'ready', basedOn: 1 }, { t: 5, v: 1 })
    log.write('intent', { id: 'i1', state: 'running', basedOn: 1 }, { t: 9, v: 2 })
    const back = readLog(join(dir, 'a', 'session.jsonl'))
    expect(back.map(entry => entry.seq)).toEqual([1, 2])
    expect(back).toEqual(log.entries())
  })

  it('keeps what was typed into a high-risk step out of the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'updraft-log-'))
    dirs.push(dir)
    const path = join(dir, 'session.jsonl')
    const log = new EventLog(path, { redact: redactRiskyText })
    log.write('intent', { id: 'i1', state: 'running', basedOn: 1, risk: 'high', step: { do: 'type', ref: 'e3', text: 'hunter2' } }, { t: 1, v: 1 })
    log.write('intent', { id: 'i2', state: 'running', basedOn: 1, risk: 'low', step: { do: 'type', ref: 'e4', text: 'hello' } }, { t: 2, v: 2 })
    const back = readLog(path)
    expect(JSON.stringify(back)).not.toContain('hunter2')
    expect(JSON.stringify(back)).toContain('hello')
    // The replay check still reads the session as it happened.
    expect(JSON.stringify(log.entries())).toContain('hunter2')
  })

  it('finds an intent that ran after the person acted', () => {
    const log = new EventLog()
    log.write('intent', { id: 'ok', state: 'running', basedOn: 1 }, { t: 0, v: 2 })
    log.write('human-input', {}, { t: 1, v: 3 })
    log.write('intent', { id: 'bad', state: 'running', basedOn: 2 }, { t: 2, v: 4 })
    log.write('intent', { id: 'fresh', state: 'running', basedOn: 3 }, { t: 3, v: 5 })
    expect(ranAfterHuman(log.entries())).toEqual(['bad'])
  })
})
