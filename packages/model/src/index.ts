import type { LLMAdapter } from '@tnega/agent'
import { createLlmAdapter } from '@tnega/llm'

/** The one model Updraft talks to: DeepSeek Flash at low effort, pictures allowed. */
export const DEFAULT_MODEL = 'deepseek-v4-flash'

export interface DeepSeekOptions {
  model?: string
  /** Read from DEEPSEEK_API_KEY by default. */
  apiKey?: string
  baseUrl?: string
}

export function deepseek(options: DeepSeekOptions | string = {}): LLMAdapter {
  const { model = DEFAULT_MODEL, apiKey, baseUrl } = typeof options === 'string' ? { model: options } : options
  return createLlmAdapter({
    model,
    // tnega's default base URL is another gateway, so DeepSeek's is always set here.
    baseUrl: baseUrl ?? process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: apiKey ?? process.env.DEEPSEEK_API_KEY ?? 'set-by-proxy',
    protocol: 'openai',
    filesApi: 'off',
    vision: true,
    maxImages: 8,
    maxTokens: 2_000,
    timeoutMs: 60_000,
  })
}
