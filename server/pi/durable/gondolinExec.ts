import { StringDecoder } from 'node:string_decoder'
import type { Context } from '@earendil-works/chord/context'
import {
  err,
  ExecutionError,
  ok,
  type FileError,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from '@earendil-works/pi-durable/env'
import type { GondolinVmLike, JailedPathResult } from './gondolinEnv'

const SAFE_PER_CALL_ENV_KEYS: ReadonlySet<string> = new Set([
  'TERM',
  'COLORTERM',
  'LANG',
  'LC_ALL',
  'NO_COLOR',
  'CI',
])

function filterSafeCallEnv(
  rawEnv: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!rawEnv) return undefined
  const out: Record<string, string> = {}
  let hasAny = false
  for (const [key, value] of Object.entries(rawEnv)) {
    if (SAFE_PER_CALL_ENV_KEYS.has(key)) {
      out[key] = value
      hasAny = true
    }
  }
  return hasAny ? out : undefined
}

export async function execInGondolinVm(params: {
  command: string | readonly string[]
  execOptions: ShellExecOptions | undefined
  context: Context
  currentCwd: string
  jailRead: (p: string) => Result<JailedPathResult, FileError>
  getVm: () => Promise<GondolinVmLike>
}): Promise<Result<ShellExecResult, ExecutionError>> {
  const { command, execOptions, context, currentCwd, jailRead, getVm } = params
  const resolvedCwd = jailRead(execOptions?.cwd ?? currentCwd)
  if (!resolvedCwd.ok) {
    return err(new ExecutionError('spawn_error', resolvedCwd.error.message))
  }

  let vm: GondolinVmLike
  try {
    vm = await getVm()
  } catch (error) {
    return err(
      new ExecutionError(
        'spawn_error',
        `Gondolin micro-VM unavailable: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  }

  const ac = new AbortController()
  const extSignal = context.abortSignal
  if (extSignal?.aborted) {
    return err(new ExecutionError('aborted', 'Command aborted'))
  }
  const onAbort = () => ac.abort()
  extSignal?.addEventListener('abort', onAbort, { once: true })

  let timedOut = false
  const timeoutSec = execOptions?.timeout
  const timer =
    timeoutSec !== undefined && timeoutSec > 0
      ? setTimeout(() => {
          timedOut = true
          ac.abort()
        }, timeoutSec * 1000)
      : undefined

  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  const emit = (stream: 'stdout' | 'stderr', text: string) => {
    if (text.length > 0) execOptions?.onOutput?.(text, context, { stream })
  }

  try {
    const cmdArg: string | string[] =
      typeof command === 'string' ? ['/bin/sh', '-lc', command] : [...command]
    const proc = vm.exec(cmdArg, {
      cwd: resolvedCwd.value.guestPath,
      env: filterSafeCallEnv(execOptions?.env),
      signal: ac.signal,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    for await (const chunk of proc.output()) {
      const text =
        typeof chunk.data === 'string'
          ? chunk.data
          : decoders[chunk.stream].write(
              Buffer.isBuffer(chunk.data)
                ? chunk.data
                : Buffer.from(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength)
            )
      emit(chunk.stream, text)
    }
    emit('stdout', decoders.stdout.end())
    emit('stderr', decoders.stderr.end())
    const result = await proc
    return ok({ exitCode: result.exitCode })
  } catch (error) {
    emit('stdout', decoders.stdout.end())
    emit('stderr', decoders.stderr.end())
    if (timedOut) {
      return err(new ExecutionError('timeout', `Command timed out after ${timeoutSec} seconds`))
    }
    if (extSignal?.aborted || ac.signal.aborted) {
      return err(new ExecutionError('aborted', 'Command aborted'))
    }
    return err(
      new ExecutionError(
        'spawn_error',
        `Gondolin exec failed: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  } finally {
    if (timer) clearTimeout(timer)
    extSignal?.removeEventListener('abort', onAbort)
  }
}
