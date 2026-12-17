import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import type { CommandRunner } from '@updraft/loop'

/**
 * The `run` step on the person's own computer: one shell command, its output
 * (stdout and stderr together) and exit code. Which commands may run without
 * the person's Go is the guard's call (`@updraft/intent`), not this one's.
 */

export interface LocalCommandsOptions {
  platform?: NodeJS.Platform
  /** Where commands start; the person's home folder by default. */
  cwd?: string
  /** Most output kept, in characters; the rest is dropped from the middle. */
  maxOutput?: number
}

interface Shell {
  file: string
  args: (command: string) => string[]
  name: string
}

export function shellFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): Shell {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: command => ['-NoProfile', '-NonInteractive', '-Command', command], name: 'PowerShell on Windows' }
  }
  const file = env.SHELL && /^\/[\w./-]+$/u.test(env.SHELL) ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
  const shell = file.split('/').pop() ?? 'sh'
  return { file, args: command => ['-c', command], name: `${shell} on ${platform === 'darwin' ? 'macOS' : 'Linux'}` }
}

export function localCommands(options: LocalCommandsOptions = {}): CommandRunner {
  const platform = options.platform ?? process.platform
  const shell = shellFor(platform)
  const maxOutput = options.maxOutput ?? 64_000
  return {
    shell: shell.name,
    run(command, { signal, timeoutMs }) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('cancelled'))
          return
        }
        const child = spawn(shell.file, shell.args(command), {
          cwd: options.cwd ?? homedir(),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        let output = ''
        let dropped = 0
        const take = (chunk: Buffer): void => {
          const text = chunk.toString('utf8')
          if (output.length + text.length <= maxOutput) output += text
          else dropped += text.length
        }
        child.stdout.on('data', take)
        child.stderr.on('data', take)
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          child.kill()
        }, timeoutMs)
        const abort = (): void => { child.kill() }
        signal?.addEventListener('abort', abort, { once: true })
        const finish = (): void => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
        }
        child.on('error', error => {
          finish()
          reject(error)
        })
        child.on('close', code => {
          finish()
          const tail = dropped ? `\n[${dropped} more characters not kept]` : ''
          resolve({ code: timedOut ? null : code ?? null, output: output + tail })
        })
      })
    },
  }
}
