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
