import type { LLMAdapter } from '@tnega/agent'
import type { ModelMessage } from '@tnega/session'
import type { ToolDefinition } from '@tnega/tools'
import { LOOP_TOOLS } from './prompt.js'

/**
 * Compaction for a screen agent. Context costs time on every step (prefill),
 * so Updraft keeps a working budget far below the model's window and folds
 * older moments into a short task log at quiet moments:
 * - in the background from `earlyRatio` of the budget, applied between steps;
 * - in sync while the app makes it wait anyway, when the person gives a new
 *   task (the finished one folds to a few lines), and at `hardRatio`.
 * The intent queue, versions and stream live outside the context, so nothing
 * that is Ready is lost.
 */

export interface CompactionPolicy {
  /** Working budget in tokens; default 64k. */
  budget: number
  /** Start a background summary at this share of the budget. */
  earlyRatio: number
  /** Stop and compact in sync at this share. */
  hardRatio: number
  /** Start one during a long app wait from this share (the time is free). */
  waitRatio: number
  /** Fold a finished task when a new one comes, above this many tokens. */
  foldMinTokens: number
  /** Exchanges (model call + result) kept verbatim after the summary. */
  keepRecent: number
}

export const DEFAULT_COMPACTION: CompactionPolicy = {
  budget: 64_000,
  earlyRatio: 0.55,
  hardRatio: 0.8,
  waitRatio: 0.35,
  foldMinTokens: 6_000,
  keepRecent: 2,
}

export const SUMMARY_MARK = '[Task log: earlier moments, folded]'

export const COMPACT_INSTRUCTION = `Stop acting. Do not call any tool. Write the task log that replaces the conversation above (everything before the last ${'{keep}'} steps), for yourself to continue from. Plain text, under 250 words, these headings:
Task: what the person wants, in one or two lines.
Their words: every correction or preference the person gave, quoted exactly.
Done: steps that worked, one short line each.
Found: values, names, codes, numbers or URLs found so far, exactly.
Where we are: the page and its state now.
Open: what is left, and anything that failed or was cancelled and why.`

/** A rough token count: 4 characters a token, and a small image ~300 tokens. */
export function estimateTokens(messages: readonly ModelMessage[]): number {
  let chars = 0
  let images = 0
  for (const message of messages) {
    chars += message.content.length + (message.reasoning?.length ?? 0)
    for (const call of message.tool_calls ?? []) chars += JSON.stringify(call.arguments).length + call.name.length
    images += message.attachments?.length ?? 0
  }
  return Math.round(chars / 4) + images * 300
}

/**
 * Where the kept tail starts: at an assistant message that follows a tool or
 * user message, leaving `keepRecent` model calls after it. Never splits an
 * assistant's tool calls from their results. Returns 1 (keep everything) when
 * there is nothing to fold.
 */
export function cutPoint(messages: readonly ModelMessage[], keepRecent: number): number {
  let kept = 0
  for (let index = messages.length - 1; index > 1; index -= 1) {
    if (messages[index]?.role !== 'assistant') continue
    kept += 1
    if (kept === keepRecent) return index
  }
  return keepRecent <= 0 ? messages.length : 1
}

/** Ask the same model, on the same cached prefix and tools, for the task log. */
export async function summarize(llm: LLMAdapter, messages: readonly ModelMessage[], keepRecent: number, options: { model?: string; signal?: AbortSignal; tools?: ToolDefinition[] } = {}): Promise<string> {
  const instruction: ModelMessage = { role: 'system', content: COMPACT_INSTRUCTION.replace('{keep}', String(keepRecent)) }
  const completion = await llm.complete([...messages, instruction], options.tools ?? LOOP_TOOLS, {
    reasoningEffort: 'low',
    maxTokens: 1_500,
    ...(options.model ? { model: options.model } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  const text = (completion.content ?? '').trim()
  if (text) return text
  // A model that answers with a tool call anyway: try once more without tools.
  const retry = await llm.complete([...messages, instruction], [], { reasoningEffort: 'low', maxTokens: 1_500, ...(options.model ? { model: options.model } : {}) })
  return (retry.content ?? '').trim() || 'Task log unavailable; continue from the latest moment.'
}

/** The messages after folding: system, the log as a user message, then the kept tail. */
export function fold(messages: readonly ModelMessage[], cut: number, log: string): ModelMessage[] {
  const system = messages[0]
  const summary: ModelMessage = { role: 'user', content: `${SUMMARY_MARK}\n${log}` }
  return [...(system ? [system] : []), summary, ...messages.slice(cut)]
}
