import { describe, expect, it } from 'vitest'
import { localCommands, shellFor } from '../src/index.js'

const posix = process.platform !== 'win32'

describe('local commands', () => {
  it('names the shell for the prompt', () => {
    expect(shellFor('darwin', {}).name).toBe('zsh on macOS')
    expect(shellFor('win32', {}).name).toBe('PowerShell on Windows')
    expect(shellFor('linux', { SHELL: '/usr/bin/fish' }).file).toBe('/usr/bin/fish')
    expect(shellFor('linux', { SHELL: 'fish; rm -rf /' }).file).toBe('/bin/bash')
  })

  it.runIf(posix)('returns output and the exit code', async () => {
    const runner = localCommands()
    expect(await runner.run('echo hi; echo oops >&2; exit 3', { timeoutMs: 5_000 })).toEqual({ code: 3, output: 'hi\noops\n' })
  })

  it.runIf(posix)('stops a command that runs too long', async () => {
    const result = await localCommands().run('sleep 5', { timeoutMs: 100 })
    expect(result.code).toBeNull()
  })

  it.runIf(posix)('keeps only so much output', async () => {
    const result = await localCommands({ maxOutput: 10 }).run('printf "%0100d" 0', { timeoutMs: 5_000 })
    expect(result.output).toMatch(/more characters not kept/)
  })
})
