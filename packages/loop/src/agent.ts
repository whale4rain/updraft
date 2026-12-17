import type { LLMAdapter, LLMCompletion } from '@tnega/agent'
import type { ModelMessage, ModelToolCall } from '@tnega/session'
import type { ToolDefinition } from '@tnega/tools'
import { REVIEW_MS, advance, describe, guard, holdMs, isSettled, parseStep, type Intent, type IntentState, type IntentStep } from '@updraft/intent'
import { EventLog } from '@updraft/log'
import type { Watcher } from '@updraft/stream'
import { InputLease, VersionClock, validateCommit } from '@updraft/versions'
import { DEFAULT_COMPACTION, cutPoint, estimateTokens, fold, summarize, type CompactionPolicy } from './compact.js'
import { Eye, expectMet, type ImageMode, targetAt, targetNow, targetRead, type Moment } from './observe.js'
import { loopTools, systemPrompt, type Surface } from './prompt.js'
import type { CommandRunner, LoopEvent, LoopStatus, ScreenDriver } from './types.js'

export interface UpdraftOptions {
  llm: LLMAdapter
  driver: ScreenDriver
  watcher: Watcher
  model?: string
  reasoningEffort?: string
  clock?: VersionClock
  lease?: InputLease
  log?: EventLog
  /** Shortest Ready hold for a pointer step, in ms; 0 runs at once (tests). */
  holdBaseMs?: number
  /** How long a step's expect may take to show up. */
  expectTimeoutMs?: number
  /** Run high-risk steps without waiting for Go (unattended evals only). */
  autoGo?: boolean
  /** Sites the person allowed for this session. */
  allowedOrigins?: string[]
  /** Model calls per task before the loop gives up. */
  maxSteps?: number
  /** Most images kept in context; older frames age into their words in one batch. */
  maxImages?: number
  maxTokens?: number
  /** Which pictures moments carry; default `auto` (see `ImageMode`). */
  images?: ImageMode
  /** When to fold older moments into a task log; false turns compaction off. */
  compaction?: Partial<CompactionPolicy> | false
  /** A browser page (default) or the person's whole screen: picks the prompt and the steps offered. */
  surface?: Surface
  /** The operating system, named in the prompt (desktop). */
  os?: string
  /** Shell commands for the `run` step (desktop); without it there is no `run`. */
  commands?: CommandRunner
  /** Longest a command may run, in ms. */
  commandTimeoutMs?: number
  /** How long a step under review runs by itself after, in ms (see `REVIEW_MS`). */
  reviewMs?: number
}

interface PendingCompaction {
  cut: number
  started: number
  log?: string
  failed?: boolean
  promise: Promise<void>
}

type Decision = 'go' | 'cancel'

interface Waiting {
  intent: Intent
  resolve: (decision: Decision, note: string) => void
}

/** Moments in a row with no change before the loop tells the model. */
const QUIET_NUDGE = 3

/** Characters of command output the model gets; the middle of longer output is cut. */
const COMMAND_OUTPUT = 4_000

const STOP_NOTE = 'not run: an earlier step in this batch stopped'

export class Updraft {
  readonly clock: VersionClock
  readonly lease: InputLease
  readonly log: EventLog
  readonly messages: ModelMessage[]
  private readonly _eye: Eye
  private readonly _listeners = new Set<(event: LoopEvent) => void>()
  private readonly _inbox: string[] = []
  private readonly _waiting = new Map<string, Waiting>()
  private readonly _intents = new Map<string, Intent>()
  private readonly _allowed: Set<string>
  private _status: LoopStatus = 'idle'
  private _thinking: AbortController | undefined
  private _running: Promise<void> | undefined
  private _messageArrived: (() => void) | undefined
  private _chunk = 0
  private _nextId = 0
  private _cursor: { x: number; y: number } | undefined
  private _stopped = false
  private _lastUsage: { promptTokens: number; completionTokens: number } | undefined
  private _pending: PendingCompaction | undefined
  private _quiet = 0
  private _taskFinished = false
  /** A look step asked for a picture in the next moment, maybe of a region. */
  private _look: { region?: { x: number; y: number; width: number; height: number } } | undefined
  private _taskStarted = 0
  private readonly _policy: CompactionPolicy | undefined
  private readonly _tools: ToolDefinition[]

  constructor(private readonly _options: UpdraftOptions) {
    const context = { ...(_options.os ? { os: _options.os } : {}), ...(_options.commands ? { shell: _options.commands.shell } : {}) }
    this.messages = [{ role: 'system', content: systemPrompt(_options.surface, context) }]
    this._tools = loopTools(_options.surface, context)
    this.clock = _options.clock ?? new VersionClock()
    this.lease = _options.lease ?? new InputLease()
    this.log = _options.log ?? new EventLog()
    this._allowed = new Set(_options.allowedOrigins ?? [])
    this._policy = _options.compaction === false ? undefined : { ...DEFAULT_COMPACTION, ..._options.compaction }
    this._eye = new Eye(_options.driver, _options.watcher, this.clock, _options.images ?? 'auto')
    this.lease.subscribe(owner => {
      if (owner === 'human' && this._status === 'acting') this._setStatus('paused', 'you have the mouse')
    })
  }

  get status(): LoopStatus {
    return this._status
  }

  intents(): Intent[] {
    return [...this._intents.values()]
  }

  on(listener: (event: LoopEvent) => void): () => void {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  /** The person said something: a new task, a correction, or an answer. It always wins. */
  tell(text: string): void {
    const trimmed = text.trim()
    if (!trimmed) return
    this.clock.bump('human-message', { note: trimmed.slice(0, 80) })
    this._write('human-message', { text: trimmed })
    this._emit({ type: 'you', text: trimmed })
    this._inbox.push(trimmed)
    // A message after Stop is a new task, not part of the stopped one.
    this._stopped = false
    for (const waiting of [...this._waiting.values()]) waiting.resolve('cancel', 'you sent a message')
    this._thinking?.abort(new Error('the person sent a message'))
    this._messageArrived?.()
    this._kick()
  }

  /** Start the loop unless it runs; when it ends with words still waiting, it starts again. */
  private _kick(): void {
    if (this._running) return
    this._running = this._drive().finally(() => {
      this._running = undefined
      if (this._inbox.length) this._kick()
    })
  }

  /** The person used the mouse or keyboard on the screen. */
  humanInput(kind = 'input'): void {
    this.clock.bump('human-input', { note: kind })
    this._write('human-input', { kind })
    this.lease.human()
  }

  /** Hand the input back before the idle time runs out ("go on"). */
  resume(): void {
    this.lease.resume()
  }

  /** Cancel a Ready intent (or every waiting one); the rest of its batch does not run. */
  cancel(id?: string): void {
    for (const waiting of [...this._waiting.values()]) {
      if (id === undefined || waiting.intent.id === id) waiting.resolve('cancel', 'you cancelled it')
    }
  }

  /** Let a held high-risk intent run; `allowSite` also allows its site for the session. */
  go(id: string, options: { allowSite?: boolean } = {}): void {
    const waiting = this._waiting.get(id)
    if (!waiting) return
    if (options.allowSite && waiting.intent.step.do === 'navigate') {
      const origin = safeOrigin(waiting.intent.step.url)
      if (origin) this._allowed.add(origin)
    }
    waiting.resolve('go', 'you pressed Go')
  }

  /** Stop the current task: cancel waiting steps and the model call. */
  stop(): void {
    if (!this._running) return
    this._stopped = true
    // Words sent before Stop belong to what was stopped.
    this._inbox.length = 0
    this.cancel()
    this._thinking?.abort(new Error('stopped'))
    this._messageArrived?.()
  }

  /** Resolves when the loop has nothing left to do. */
  async idle(): Promise<void> {
    while (this._running) await this._running
  }

  // -------------------------------------------------------------------------

  private async _drive(): Promise<void> {
    this._taskStarted = Date.now()
    this._emit({ type: 'task', phase: 'start', text: this._inbox.join('\n').slice(0, 500) })
    let outcome: 'done' | 'stopped' | 'error' = 'done'
    try {
      while (this._inbox.length && !this._stopped) await this._task()
      if (this._stopped) outcome = 'stopped'
      if (!this._stopped && this._status !== 'error') this._setStatus('done')
    } catch (error) {
      outcome = 'error'
      this._setStatus('error', error instanceof Error ? error.message : String(error))
    } finally {
      this._emit({ type: 'task', phase: 'end', outcome, ms: Date.now() - this._taskStarted })
      this._stopped = false
      if (this._status !== 'error' && this._status !== 'done') this._setStatus('idle')
    }
  }

  private async _task(): Promise<void> {
    const maxSteps = this._options.maxSteps ?? 40
    let nudged = false
    for (let step = 0; step < maxSteps && !this._stopped; step += 1) {
      if (this._inbox.length) await this._takeMessages()
      await this._compactAtBoundary()
      const basedOn = this.clock.current
      this._setStatus('thinking')
      const completion = await this._think()
      if (!completion) continue
      const calls = completion.toolCalls ?? []
      this.messages.push({
        role: 'assistant',
        content: completion.content ?? '',
        ...(completion.reasoning ? { reasoning: completion.reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.map((call): ModelToolCall => ({ id: call.id, name: call.name, arguments: call.arguments })) } : {}),
      })
      if (!calls.length) {
        const said = completion.content?.trim()
        // An empty reply would leave the person with nothing: ask the model once for words.
        if (!said && !nudged) {
          nudged = true
          this.messages.push({ role: 'user', content: 'You replied with nothing. Answer the person now: call done with the answer, ask a question, or act.' })
          continue
        }
        this._emit({ type: 'say', text: said || 'I have no answer to that. Could you say it another way?', final: true })
        this._taskFinished = true
        return
      }
      // Words the model wrote beside its steps are for the person too.
      const aside = completion.content?.trim()
      if (aside && !calls.some(call => call.name === 'done' || call.name === 'ask')) this._emit({ type: 'say', text: aside })
      let finished = false
      let acted = false
      const results: string[] = []
      for (const call of calls) {
        const args = record(call.arguments)
        if (call.name === 'done') {
          const answer = text(args.answer) || completion.content?.trim() || 'Done.'
          this._emit({ type: 'say', text: answer, final: true })
          results.push('Finished.')
          finished = true
        } else if (call.name === 'ask') {
          const question = text(args.question) || completion.content?.trim() || 'What should I do next?'
          this._emit({ type: 'say', text: question })
          results.push('Asked the person; their answer follows.')
        } else if (call.name === 'act') {
          acted = true
          results.push(await this._act(args.steps, basedOn))
        } else {
          results.push(`Unknown tool ${call.name}.`)
        }
      }
      // After a step that failed or went stale, show the screen too: words may have misled.
      const troubled = this.intents().some(intent => intent.chunk === this._chunk && (intent.state === 'failed' || intent.state === 'stale'))
      const look = this._look
      this._look = undefined
      const moment = acted && !finished ? await this._moment({ picture: troubled || !!look, ...(look ? { look: true } : {}), ...(look?.region ? { region: look.region } : {}) }) : undefined
      // Steps that change nothing, again and again, mean the model is searching: say so once.
      this._quiet = moment && /\nNo change in the (page|viewport)\./u.test(moment.text) ? this._quiet + 1 : 0
      const nudge = this._quiet === QUIET_NUDGE ? `\n\nYour last ${QUIET_NUDGE} steps changed nothing on the screen. If the answer is in the page words you already have, read them again and finish; otherwise try a different way.` : ''
      calls.forEach((call, index) => {
        const last = index === calls.length - 1
        this.messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: last && moment ? `${results[index] ?? ''}\n\n${moment.text}${nudge}` : results[index] ?? '',
          ...(last && moment?.attachments.length ? { attachments: moment.attachments } : {}),
        })
      })
      if (finished) {
        this._taskFinished = true
        return
      }
      if (calls.some(call => call.name === 'ask') && !this._inbox.length) {
        this._setStatus('asking')
        await new Promise<void>(resolve => { this._messageArrived = resolve })
        this._messageArrived = undefined
      }
    }
    if (!this._stopped) this._emit({ type: 'say', text: `Stopped after ${maxSteps} steps without finishing.`, final: true })
  }

  private async _takeMessages(): Promise<void> {
    // A new task after a finished one: fold the finished task to a few lines first.
    if (this._taskFinished && this._policy && this._tokens() >= this._policy.foldMinTokens) {
      await this._compactNow(this.messages.length)
    }
    this._taskFinished = false
    const text = this._inbox.splice(0).join('\n')
    const moment = await this._moment()
    this.messages.push({ role: 'user', content: `${text}\n\n${moment.text}`, ...(moment.attachments.length ? { attachments: moment.attachments } : {}) })
  }

  private async _moment(options: { keyframe?: boolean; picture?: boolean; look?: boolean; region?: { x: number; y: number; width: number; height: number } } = {}): Promise<Moment> {
    const started = Date.now()
    const moment = await this._eye.moment(options)
    this._emit({ type: 'timing', phase: 'see', ms: Date.now() - started })
    this._emit({ type: 'moment', v: moment.v, t: moment.t, text: moment.text, ...(moment.image ? { image: moment.image } : {}) })
    return moment
  }

  private async _think(): Promise<LLMCompletion | undefined> {
    this._ageImages()
    const controller = new AbortController()
    this._thinking = controller
    const started = Date.now()
    try {
      const completion = await this._options.llm.complete(this.messages, this._tools, {
        signal: controller.signal,
        ...(this._options.model ? { model: this._options.model } : {}),
        ...(this._options.reasoningEffort ? { reasoningEffort: this._options.reasoningEffort } : {}),
        ...(this._options.maxTokens ? { maxTokens: this._options.maxTokens } : {}),
      })
      this._emit({ type: 'timing', phase: 'think', ms: Date.now() - started })
      if (completion.usage) {
        this._lastUsage = completion.usage
        this._emit({
          type: 'usage',
          promptTokens: completion.usage.promptTokens,
          cachedTokens: completion.usage.cachedTokens ?? 0,
          completionTokens: completion.usage.completionTokens,
          ms: Date.now() - started,
          contextTokens: completion.usage.promptTokens + completion.usage.completionTokens,
          window: 0,
        })
      }
      return completion
    } catch (error) {
      // The person spoke or pressed Stop: drop this call, the loop picks up their words.
      if (controller.signal.aborted) return undefined
      throw error
    } finally {
      if (this._thinking === controller) this._thinking = undefined
    }
  }

  private _tokens(): number {
    return Math.max(this.contextTokens(), estimateTokens(this.messages))
  }

  /** Start a background summary of everything but the last few steps. */
  private _startCompaction(): void {
    const policy = this._policy
    if (!policy || this._pending) return
    const cut = cutPoint(this.messages, policy.keepRecent)
    if (cut <= 2) return
    const snapshot = this.messages.slice(0, cut)
    const pending: PendingCompaction = {
      cut,
      started: Date.now(),
      promise: summarize(this._options.llm, snapshot, policy.keepRecent, { tools: this._tools, ...(this._options.model ? { model: this._options.model } : {}) })
        .then(log => { pending.log = log })
        .catch(() => { pending.failed = true }),
    }
    this._pending = pending
  }

  /**
   * Between steps: apply a finished background summary; start one from the
   * early mark; stop and compact in sync from the hard mark.
   */
  private async _compactAtBoundary(): Promise<void> {
    const policy = this._policy
    if (!policy) return
    const tokens = this._tokens()
    if (this._pending?.log !== undefined || this._pending?.failed) {
      this._applyCompaction('background')
      return
    }
    if (tokens >= policy.hardRatio * policy.budget) {
      this._startCompaction()
      if (!this._pending) return
      this._setStatus('compacting')
      await this._pending.promise
      this._applyCompaction('sync')
      return
    }
    if (tokens >= policy.earlyRatio * policy.budget) this._startCompaction()
  }

  /** Fold up to `cut` now, waiting for the summary. */
  private async _compactNow(cut: number): Promise<void> {
    if (this._pending) await this._pending.promise
    if (this._pending) this._applyCompaction('background')
    if (cut <= 2) return
    this._setStatus('compacting')
    const started = Date.now()
    const before = this._tokens()
    let log: string
    try {
      log = await summarize(this._options.llm, this.messages.slice(0, cut), 0, { tools: this._tools, ...(this._options.model ? { model: this._options.model } : {}) })
    } catch {
      return
    }
    this._replace(fold(this.messages, cut, log))
    this._emit({ type: 'compacted', mode: 'sync', before, after: estimateTokens(this.messages), ms: Date.now() - started })
  }

  private _applyCompaction(mode: 'background' | 'sync'): void {
    const pending = this._pending
    this._pending = undefined
    if (!pending || pending.log === undefined) return
    const before = this._tokens()
    this._replace(fold(this.messages, pending.cut, pending.log))
    this._emit({ type: 'compacted', mode, before, after: estimateTokens(this.messages), ms: Date.now() - pending.started })
  }

  private _replace(messages: ModelMessage[]): void {
    this.messages.splice(0, this.messages.length, ...messages)
    this._lastUsage = undefined
    // The next moment is whole again, with a keyframe.
    this._eye.reset()
  }

  /** Tokens of the last request and reply; what the context holds now. */
  contextTokens(): number {
    return this._lastUsage ? this._lastUsage.promptTokens + this._lastUsage.completionTokens : 0
  }

  /**
   * Frames age into words in one batch: when the context holds `maxImages`,
   * all but the last two lose their image (their words stay). Doing it rarely
   * keeps the cached prefix stable between batches.
   */
  private _ageImages(): void {
    const max = this._options.maxImages ?? 8
    const withImages = this.messages.map((message, index) => ({ message, index })).filter(item => item.message.attachments?.length)
    const count = withImages.reduce((sum, item) => sum + (item.message.attachments?.length ?? 0), 0)
    if (count < max) return
    for (const item of withImages.slice(0, -2)) {
      const aged: ModelMessage = { ...item.message, content: `${item.message.content}\n[image dropped; the words above describe that moment]` }
      delete aged.attachments
      this.messages[item.index] = aged
    }
  }

  // -------------------------------------------------------------------------
  // Running a batch of intents

  private async _act(rawSteps: unknown, basedOn: number): Promise<string> {
    this._setStatus('acting')
    this._chunk += 1
    const chunk = this._chunk
    const tree = this._eye.tree
    const origin = tree ? safeOrigin(tree.url) ?? '' : ''
    const list = Array.isArray(rawSteps) ? rawSteps.slice(0, 4) : []
    if (!list.length) return 'No steps were given.'
    const intents: Intent[] = []
    const lines: string[] = []
    list.forEach((raw, index) => {
      const step = parseStep(raw)
      const fields = record(raw)
      if (!step) {
        lines.push(`${index + 1}. not understood: ${JSON.stringify(raw).slice(0, 120)}`)
        return
      }
      const ref = 'ref' in step ? step.ref : undefined
      // A point step's target is what is under the point, so the guard reads its words too.
      const point = step.do === 'click_at' || step.do === 'move' || step.do === 'drag' ? { x: step.x, y: step.y } : undefined
      const target = ref && tree ? targetRead(tree, ref) : point ? targetAt(tree, point.x, point.y) : undefined
      const verdict = guard(step, target, { origin, allowedOrigins: this._allowed }, fields.risky === true ? 'high' : 'low')
      const intent: Intent = {
        id: `i${++this._nextId}`,
        chunk,
        step,
        why: String(fields.why ?? '').slice(0, 120),
        ...(typeof fields.expect === 'string' && fields.expect.trim() ? { expect: fields.expect.trim().slice(0, 120) } : {}),
        risk: verdict.risk,
        ...(verdict.why ? { riskWhy: verdict.why } : {}),
        basedOn,
        ...(target ? { target } : {}),
        state: 'proposed',
        at: { proposed: this.clock.elapsed() },
      }
      this._update(intent)
      if (ref && !target) {
        this._move(intent, 'stale', `ref ${ref} is not on the screen`)
        return
      }
      intents.push(intent)
    })

    let stopped = false
    for (const first of intents) {
      let intent = this._intents.get(first.id) ?? first
      if (stopped || this._stopped) {
        this._move(intent, 'cancelled', STOP_NOTE)
        continue
      }
      const glide = holdMs(intent.step, this._cursor, intent.target?.box, this._options.holdBaseMs ?? 250)
      const hold = this._options.autoGo || intent.risk === 'low' ? glide : intent.risk === 'review' ? Math.max(glide, this._options.reviewMs ?? REVIEW_MS) : undefined
      const readyAt = Date.now()
      intent = this._move(intent, 'ready', undefined, hold)
      const decision = await this._ready(intent, hold)
      // Time held: a Go is the person's time, a glide or review hold the agent's.
      if (hold !== 0) this._emit({ type: 'timing', phase: hold === undefined ? 'person' : 'hold', ms: Date.now() - readyAt })
      intent = this._intents.get(intent.id) ?? intent
      if (decision.decision === 'cancel') {
        this._move(intent, 'cancelled', decision.note)
        stopped = true
        continue
      }
      if (this.lease.owner === 'human') {
        const paused = Date.now()
        this._setStatus('paused', 'you have the mouse')
        await this.lease.whenFree()
        this._setStatus('acting')
        this._emit({ type: 'timing', phase: 'person', ms: Date.now() - paused })
      }
      const ref = 'ref' in intent.step ? intent.step.ref : undefined
      // Before this batch has done anything, a still screen is the tree the model saw: no second read.
      const checking = Date.now()
      const still = intent.id === intents[0]?.id ? this._eye.stillTree() : undefined
      const now = ref ? targetNow(still ?? await this._options.driver.tree(), ref) : 'unchecked'
      if (ref && !still) this._emit({ type: 'timing', phase: 'check', ms: Date.now() - checking })
      const check = validateCommit(intent, this.clock, now)
      if (!check.ok) {
        this._move(intent, 'stale', check.reason)
        stopped = true
        continue
      }
      if (!this.lease.tryAgent()) {
        this._move(intent, 'stale', 'you took the mouse')
        stopped = true
        continue
      }
      intent = this._move(intent, 'running')
      let note: string | undefined
      const ran = Date.now()
      try {
        note = await this._run(intent.step)
        this._emit({ type: 'timing', phase: intent.step.do === 'run' ? 'command' : 'act', ms: Date.now() - ran })
      } catch (error) {
        this.lease.releaseAgent()
        this.clock.bump('agent', { note: `failed ${intent.id}` })
        // A command's output says why it failed; other errors keep their first line.
        const message = error instanceof Error ? error.message : String(error)
        this._move(intent, 'failed', intent.step.do === 'run' ? message : message.split('\n')[0] ?? 'failed')
        stopped = true
        continue
      }
      this.lease.releaseAgent()
      this.clock.bump('agent', { note: intent.id })
      const box = intent.target?.box
      if (box) this._cursor = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      // The last step of a batch stops nothing, so it gets one look instead of a wait.
      const last = intent === intents.at(-1) || first.id === intents.at(-1)?.id
      const expecting = Date.now()
      const met = intent.expect ? await this._expect(intent.expect, last ? 0 : undefined) : true
      if (intent.expect) this._emit({ type: 'timing', phase: 'expect', ms: Date.now() - expecting })
      if (!met) {
        this._move(intent, 'failed', `ran, but "${intent.expect}" is not on the screen`)
        stopped = true
        continue
      }
      this._move(intent, 'done', note)
    }
    for (const intent of this._intents.values()) {
      if (intent.chunk !== chunk) continue
      lines.push(`${describe(intent)} — ${resultWords(intent)}`)
    }
    return lines.join('\n')
  }

  private async _run(step: IntentStep): Promise<string | undefined> {
    if (step.do === 'wait') {
      // The app makes us wait anyway: a good moment to fold older moments.
      if (this._policy && step.ms >= 2_000 && this._tokens() >= this._policy.waitRatio * this._policy.budget) this._startCompaction()
      const latest = this._options.watcher.latest()
      if (!latest) {
        await new Promise(resolve => setTimeout(resolve, step.ms))
        return 'waited'
      }
      const change = await this._options.watcher.waitForChange(latest, { timeoutMs: step.ms })
      return change ? `the screen changed after ${((change.frame.t - latest.t) / 1000).toFixed(1)} s` : 'no change'
    }
    if (step.do === 'run') return this._command(step.command)
    if (step.do === 'look') {
      this._look = step.region ? { region: step.region } : {}
      return 'the next moment carries a picture'
    }
    const result = await this._options.driver.act(step)
    return result.note
  }

  private async _command(command: string): Promise<string> {
    const runner = this._options.commands
    if (!runner) throw new Error('commands are not available here')
    const result = await runner.run(command, { timeoutMs: this._options.commandTimeoutMs ?? 30_000 })
    const output = result.output.trim()
    const cut = output.length > COMMAND_OUTPUT ? `${output.slice(0, COMMAND_OUTPUT / 2)}\n…\n${output.slice(-COMMAND_OUTPUT / 2)}` : output
    const code = result.code === null ? 'stopped (took too long)' : `exit ${result.code}`
    if (result.code !== 0) throw new Error(`${code}${cut ? `\n${cut}` : ''}`)
    return `${code}${cut ? `\n${cut}` : ', no output'}`
  }

  private async _expect(expect: string, timeoutMs = this._options.expectTimeoutMs ?? 1_500): Promise<boolean> {
    const end = Date.now() + timeoutMs
    for (;;) {
      await this._options.watcher.settle({ capMs: 800 })
      const tree = await this._options.driver.tree()
      if (expectMet(tree, expect)) return true
      if (Date.now() >= end || this._inbox.length) return false
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }

  private _ready(intent: Intent, hold: number | undefined): Promise<{ decision: Decision; note: string }> {
    if (hold === 0) return Promise.resolve({ decision: 'go', note: '' })
    if (hold === undefined) this._setStatus('waiting-go', describe(intent))
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (decision: Decision, note: string): void => {
        if (timer) clearTimeout(timer)
        this._waiting.delete(intent.id)
        if (hold === undefined && this._status === 'waiting-go') this._setStatus('acting')
        resolve({ decision, note })
      }
      this._waiting.set(intent.id, { intent, resolve: finish })
      if (hold !== undefined) timer = setTimeout(() => finish('go', ''), hold)
    })
  }

  private _move(intent: Intent, to: IntentState, note?: string, hold?: number): Intent {
    const next = advance(intent, to, this.clock.elapsed(), note)
    this._update(next, hold)
    return next
  }

  private _update(intent: Intent, hold?: number): void {
    this._intents.set(intent.id, intent)
    // Keep the map from growing without end: drop settled intents of old batches.
    if (this._intents.size > 200) {
      for (const [id, old] of this._intents) {
        if (old.chunk < this._chunk - 20 && isSettled(old.state)) this._intents.delete(id)
      }
    }
    this._emit({ type: 'intent', intent, ...(hold !== undefined ? { holdMs: hold } : {}), ...(this._cursor ? { cursor: this._cursor } : {}) })
  }

  private _setStatus(status: LoopStatus, note?: string): void {
    if (this._status === status && note === undefined) return
    this._status = status
    this._emit({ type: 'status', status, ...(note ? { note } : {}) })
  }

  private _emit(event: LoopEvent): void {
    this._write(event.type, event)
    for (const listener of this._listeners) listener(event)
  }

  private _write(type: string, data: unknown): void {
    const payload = type === 'intent' && data && typeof data === 'object' ? Reflect.get(data, 'intent') : data
    this.log.write(type, payload, { t: this.clock.elapsed(), v: this.clock.current })
  }
}

function resultWords(intent: Intent): string {
  switch (intent.state) {
    case 'done': return intent.note ? `done (${intent.note})` : 'done'
    case 'cancelled': return intent.note === STOP_NOTE ? STOP_NOTE : `cancelled: ${intent.note ?? 'by the person'} (not run)`
    case 'stale': return `stale: ${intent.note ?? 'the screen changed'} (not run)`
    case 'failed': return `failed: ${intent.note ?? 'unknown error'}`
    default: return intent.state
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return record(JSON.parse(value))
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function safeOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(/^[a-z]+:/iu.test(url) ? url : `https://${url}`)
    return parsed.origin === 'null' ? undefined : parsed.origin
  } catch {
    return undefined
  }
}
