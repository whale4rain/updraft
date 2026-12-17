import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['tnega/**', '**/dist/**', '**/out/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['evals/**/*.mjs', 'apps/desktop/scripts/**/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', fetch: 'readonly', process: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', URL: 'readonly', URLSearchParams: 'readonly' },
    },
  },
  {
    files: ['apps/desktop/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        AbortController: 'readonly', AbortSignal: 'readonly', HTMLDialogElement: 'readonly', HTMLElement: 'readonly',
        console: 'readonly', document: 'readonly', fetch: 'readonly', localStorage: 'readonly', location: 'readonly',
        matchMedia: 'readonly', EventSource: 'readonly', MessageEvent: 'readonly', KeyboardEvent: 'readonly', ResizeObserver: 'readonly', requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', HTMLDivElement: 'readonly', HTMLOListElement: 'readonly', navigator: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', window: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
      },
    },
  },
)
