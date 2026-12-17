import type { LLMAdapter } from '@tnega/agent'
import { createLlmAdapter } from '@tnega/llm'

/**
 * The one model Updraft talks to: DeepSeek Flash, pictures allowed, thinking
 * off. Off makes each call about 12% faster and passed the speed gate as
 * often as low effort (docs/eval/2026-12-17-thinking); the loop keeps each
 * decision small instead (1 to 4 steps, an expect, a fresh moment after).
 */
export const DEFAULT_MODEL = 'deepseek-v4-flash'

export interface DeepSeekOptions {
  model?: string
  /** Read from DEEPSEEK_API_KEY by default. */
  apiKey?: string
  baseUrl?: string
  /** `off` (default) skips hidden reasoning; `low` thinks a little. */
  thinking?: 'off' | 'low'
}

export function deepseek(options: DeepSeekOptions | string = {}): LLMAdapter {
  const { model = DEFAULT_MODEL, apiKey, baseUrl, thinking = 'off' } = typeof options === 'string' ? { model: options } : options
  return createLlmAdapter({
    model,
    // tnega's default base URL is another gateway, so DeepSeek's is always set here.
    baseUrl: baseUrl ?? process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: apiKey ?? process.env.DEEPSEEK_API_KEY ?? 'set-by-proxy',
    protocol: 'openai',
    filesApi: 'off',
    vision: true,
    ...(thinking === 'off' ? { reasoning: 'off' as const } : { reasoningEffort: 'low' as const }),
    maxImages: 8,
    maxTokens: 2_000,
    timeoutMs: 60_000,
  })
}
