import { app, safeStorage } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * The DeepSeek key: from DEEPSEEK_API_KEY, else saved from the bar, encrypted
 * with the OS keychain (`safeStorage`). Without a keychain nothing is saved:
 * on Linux that includes Electron's fallback, a fixed built-in password.
 */

function keychain(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform !== 'linux') return true
  const backend = safeStorage.getSelectedStorageBackend()
  return backend !== 'basic_text' && backend !== 'unknown'
}

const file = (): string => join(app.getPath('userData'), 'settings.json')

export async function readKey(): Promise<string | undefined> {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim()
  if (fromEnv) return fromEnv
  try {
    const parsed: unknown = JSON.parse(await readFile(file(), 'utf8'))
    const sealed = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'deepseekKey') : undefined
    if (typeof sealed !== 'string' || !keychain()) return undefined
    return safeStorage.decryptString(Buffer.from(sealed, 'base64')) || undefined
  } catch {
    return undefined
  }
}

export async function saveKey(key: string): Promise<boolean> {
  const trimmed = key.trim()
  if (!trimmed || !keychain()) return false
  const path = file()
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify({ deepseekKey: safeStorage.encryptString(trimmed).toString('base64') }), { mode: 0o600 })
  return true
}

/** Global shortcuts: show or hide the bar, and start or stop talking. */
export interface Shortcuts {
  toggle: string
  talk: string
}

/**
 * Space-based on purpose: Cmd+T and Ctrl+Shift+T belong to every browser
 * (new tab, reopen tab), and a global shortcut would take them away there.
 */
export const DEFAULT_SHORTCUTS: Shortcuts = { toggle: 'CommandOrControl+Shift+Space', talk: 'Alt+Shift+Space' }

/** The shortcuts, changed in `shortcuts.json` next to the settings (e.g. `{ "toggle": "CommandOrControl+Shift+U" }`). */
export async function readShortcuts(): Promise<Shortcuts> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(app.getPath('userData'), 'shortcuts.json'), 'utf8'))
    const pick = (name: keyof Shortcuts): string => {
      const value = parsed && typeof parsed === 'object' ? Reflect.get(parsed, name) : undefined
      return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_SHORTCUTS[name]
    }
    return { toggle: pick('toggle'), talk: pick('talk') }
  } catch {
    return DEFAULT_SHORTCUTS
  }
}
