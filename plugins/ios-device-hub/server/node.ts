import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { redactSecrets, scrubChildEnv } from './redact.ts'
import { classifySimctlError, type CommandResult, type SimctlDeps } from './simctl.ts'

export const DEFAULT_SIMCTL_TIMEOUT_MS = 30_000
export const DEFAULT_OPEN_TIMEOUT_MS = 15_000
export const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024

interface RunBinaryOptions {
  timeoutMs: number
  maxBufferBytes?: number
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  onStdoutLine?: (line: string) => void
}

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function combineSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (a && b) return AbortSignal.any([a, b])
  return a ?? b
}

function runWithSpawnStream(
  command: string,
  args: readonly string[],
  options: RunBinaryOptions,
): Promise<CommandResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({
      exitCode: 1,
      stdout: '',
      stderr: `${command} aborted`,
    })
  }
  const maxBuffer = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: scrubChildEnv(options.env),
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    const stdoutDecoder = new StringDecoder('utf8')
    let stdoutBytes = 0
    let stderrBytes = 0
    let lineBuffer = ''
    let timedOut = false
    let overflowed = false
    let aborted = false
    let terminating = false
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const onAbort = () => {
      aborted = true
      terminateChild()
    }

    const finish = (result: CommandResult) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort)
      }
      resolve(result)
    }

    const terminateChild = () => {
      if (terminating || settled) return
      terminating = true
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore if already exited
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Ignore if already exited
        }
      }, 400)
      killTimer.unref()
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      terminateChild()
    }, options.timeoutMs)
    timeoutTimer.unref()

    const emitLine = (line: string) => {
      if (!options.onStdoutLine) return
      try {
        options.onStdoutLine(line)
      } catch {
        // Never allow progress callback errors to crash process execution
      }
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (overflowed || settled) return
      if (stdoutBytes + chunk.length > maxBuffer) {
        overflowed = true
        terminateChild()
        return
      }
      stdoutBytes += chunk.length
      stdoutChunks.push(chunk)

      lineBuffer += stdoutDecoder.write(chunk)
      const lines = lineBuffer.split(/\r?\n/)
      lineBuffer = lines.pop() ?? ''
      for (const line of lines) {
        emitLine(line)
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (overflowed || settled) return
      if (stderrBytes + chunk.length > maxBuffer) {
        overflowed = true
        terminateChild()
        return
      }
      stderrBytes += chunk.length
      stderrChunks.push(chunk)
    })

    child.on('error', (err) => {
      const errObj = err as Error & { code?: unknown }
      const isEnoent = errObj.code === 'ENOENT'
      const rawErr = Buffer.concat(stderrChunks).toString('utf8')
      const combinedErr = rawErr.trim() ? rawErr : err.message
      finish({
        exitCode: isEnoent ? 127 : 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: redactSecrets(combinedErr),
        ...(isEnoent ? { spawnErrorCode: 'ENOENT' } : {}),
      })
    })

    child.on('close', (code) => {
      if (!overflowed && !settled) {
        const trailing = stdoutDecoder.end()
        if (trailing.length > 0) {
          lineBuffer += trailing
        }
        if (lineBuffer.length > 0) {
          emitLine(lineBuffer)
          lineBuffer = ''
        }
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const rawErr = Buffer.concat(stderrChunks).toString('utf8')
      let stderr = rawErr
      if (timedOut && !stderr.trim()) {
        stderr = `${command} timed out after ${options.timeoutMs}ms`
      } else if (overflowed && !stderr.trim()) {
        stderr = `${command} output exceeded maxBuffer (${maxBuffer} bytes)`
      } else if (aborted && !stderr.trim()) {
        stderr = `${command} aborted`
      }
      const exitCode = timedOut ? 124 : overflowed || aborted ? 1 : (code ?? 1)
      finish({
        exitCode,
        stdout,
        stderr: redactSecrets(stderr),
        ...(timedOut ? { timedOut: true } : {}),
      })
    })
  })
}

async function runBinary(command: string, args: readonly string[], options: RunBinaryOptions): Promise<CommandResult> {
  return runWithSpawnStream(command, args, options)
}

export function createTempScreenshotPath(prefix = 'ios-device-hub-shot'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'ios-device-hub-shot'
  return join(tmpdir(), `${safePrefix}-${process.pid}-${Date.now()}-${randomUUID()}.png`)
}

export async function readTempPngAndRemove(filePath: string): Promise<string> {
  try {
    const buffer = await readFile(filePath)
    if (buffer.length < PNG_MAGIC_BYTES.length || !buffer.subarray(0, PNG_MAGIC_BYTES.length).equals(PNG_MAGIC_BYTES)) {
      throw new Error('Captured screenshot is empty or not a valid PNG.')
    }
    return buffer.toString('base64')
  } finally {
    await unlink(filePath).catch(() => undefined)
  }
}

export function createNodeSimctlDeps(options?: {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  signal?: AbortSignal
}): SimctlDeps {
  const platform = options?.platform ?? process.platform

  return {
    platform,
    async execSimctl(args, execOptions) {
      if (platform !== 'darwin') {
        return {
          exitCode: 127,
          stdout: '',
          stderr: 'iOS Simulator requires macOS (darwin) with Xcode and xcrun simctl.',
        }
      }
      return runBinary('xcrun', ['simctl', ...args], {
        timeoutMs: execOptions?.timeoutMs ?? DEFAULT_SIMCTL_TIMEOUT_MS,
        onStdoutLine: execOptions?.onStdoutLine,
        env: options?.env,
        signal: combineSignals(options?.signal, execOptions?.signal),
      })
    },
    async openSimulatorApp(udid, openOptions) {
      if (platform !== 'darwin') {
        return {
          exitCode: 127,
          stdout: '',
          stderr: 'Simulator.app is only available on macOS (darwin).',
        }
      }
      const cleanUdid = udid?.trim()
      const args = cleanUdid
        ? ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', cleanUdid]
        : ['-a', 'Simulator']
      return runBinary('open', args, {
        timeoutMs: DEFAULT_OPEN_TIMEOUT_MS,
        env: options?.env,
        signal: combineSignals(options?.signal, openOptions?.signal),
      })
    },
    readTempPngAndRemove,
    createTempPngPath: () => createTempScreenshotPath(),
  }
}

export async function checkHostSupport(
  deps?: Pick<SimctlDeps, 'platform' | 'execSimctl'>,
): Promise<{ supported: boolean; reason?: string }> {
  const platform = deps?.platform ?? process.platform
  if (platform !== 'darwin') {
    return {
      supported: false,
      reason: 'iOS Simulator requires macOS (darwin).',
    }
  }

  const res = deps
    ? await deps.execSimctl(['help'], { timeoutMs: 5_000 })
    : await runBinary('xcrun', ['--find', 'simctl'], { timeoutMs: 5_000 })
  if (res.exitCode === 0) return { supported: true }

  const classified = classifySimctlError(res)
  if (classified.code === 'UNSUPPORTED_PLATFORM') {
    return {
      supported: false,
      reason: classified.message || 'Xcode / xcrun simctl is not available.',
    }
  }

  const err = new Error(classified.message || 'Xcode / xcrun simctl check failed.') as Error & { code?: string }
  err.code = classified.code
  throw err
}
