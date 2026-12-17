import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * The durable record of a session: every intent change and every thing the
 * person did, with the screen version it happened at, one JSON object a line.
 * A session can be read back and checked, e.g. that no stale intent ran.
 */

export interface LogEntry {
  seq: number
  /** Milliseconds since the session started. */
  t: number
  /** Screen version when it was written. */
  v: number
  type: string
  data: unknown
}

export interface EventLogOptions {
  /** Rewrites an entry's data before it reaches the file (never the in-memory entries). */
  redact?: (type: string, data: unknown) => unknown
}

export class EventLog {
  private _seq = 0
  private readonly _entries: LogEntry[] = []

  /** With a path, entries are also appended to that file as they are written. */
  constructor(private readonly _path?: string, private readonly _options: EventLogOptions = {}) {
    if (_path) mkdirSync(dirname(_path), { recursive: true })
  }

  write(type: string, data: unknown, at: { t: number; v: number }): LogEntry {
    this._seq += 1
    const entry: LogEntry = { seq: this._seq, t: at.t, v: at.v, type, data }
    this._entries.push(entry)
    if (this._path) {
      const stored = this._options.redact ? { ...entry, data: this._options.redact(type, data) } : entry
      appendFileSync(this._path, `${JSON.stringify(stored)}\n`)
    }
    return entry
  }

  entries(): readonly LogEntry[] {
    return this._entries
  }
}

/**
 * Keeps what was typed into a high-risk step (a secret field, a send) out of
 * the file: the step's text becomes dots, everything else stays.
 */
export function redactRiskyText(type: string, data: unknown): unknown {
  if (type !== 'intent' || !data || typeof data !== 'object') return data
  const step: unknown = Reflect.get(data, 'step')
  if (Reflect.get(data, 'risk') !== 'high' || !step || typeof step !== 'object' || typeof Reflect.get(step, 'text') !== 'string') return data
  return { ...data, step: { ...step, text: '•••' } }
}

export function readLog(path: string): LogEntry[] {
  return readFileSync(path, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as LogEntry)
}

interface IntentRecord {
  id: string
  state: string
  basedOn: number
}

function intentOf(entry: LogEntry): IntentRecord | undefined {
  if (entry.type !== 'intent' || !entry.data || typeof entry.data !== 'object') return undefined
  const id = Reflect.get(entry.data, 'id')
  const state = Reflect.get(entry.data, 'state')
  const basedOn = Reflect.get(entry.data, 'basedOn')
  return typeof id === 'string' && typeof state === 'string' && typeof basedOn === 'number' ? { id, state, basedOn } : undefined
}

/**
 * Replay check: an intent that started running must not have had a human
 * event (`human-input` or `human-message` entry) between the version it was
 * based on and the moment it started. Returns the ids that broke the rule.
 */
export function ranAfterHuman(entries: readonly LogEntry[]): string[] {
  const broken: string[] = []
  const humanVersions = entries.filter(entry => entry.type === 'human-input' || entry.type === 'human-message').map(entry => entry.v)
  for (const entry of entries) {
    const intent = intentOf(entry)
    if (!intent || intent.state !== 'running') continue
    if (humanVersions.some(v => v > intent.basedOn && v <= entry.v)) broken.push(intent.id)
  }
  return broken
}
