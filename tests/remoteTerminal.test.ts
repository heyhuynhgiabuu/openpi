import { describe, expect, it, vi } from 'vitest'
import { registerPtyIpc } from '../electron/ipc/pty'
import {
  createMultiExecutionEnvManager,
  openStreamingRemoteTerminal,
  type OpenRemoteTerminalOptions,
  type RemoteTerminalSession,
} from '../electron/pi/durable/remoteEnvManager'
import { PtyHost } from '../electron/services/ptyHost'
import { IPC } from '../src/lib/ipc'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Phase 9.2 SSH remote terminal', () => {
  it('delegates openRemoteTerminal through MultiExecutionEnvManager DI seam', async () => {
    const received: string[] = []
    const write = vi.fn()
    const resize = vi.fn()
    const close = vi.fn()
    const manager = createMultiExecutionEnvManager({
      defaultCwd: process.cwd(),
      useLocalDaemon: false,
      openRemoteTerminal: async (targetId, options: OpenRemoteTerminalOptions) => {
        expect(targetId).toBe('prod-box')
        expect(options.cwd).toBe('/srv/app')
        options.onData('hello remote\r\n')
        return {
          write,
          resize,
          close,
          exited: Promise.resolve(0),
        }
      },
    })

    const session = await manager.openRemoteTerminal('prod-box', {
      cwd: '/srv/app',
      cols: 100,
      rows: 30,
      onData: (text) => received.push(text),
    })
    session.write('ls\n')
    session.resize(120, 40)
    expect(received).toEqual(['hello remote\r\n'])
    expect(write).toHaveBeenCalledWith('ls\n')
    expect(resize).toHaveBeenCalledWith(120, 40)
    await expect(session.exited).resolves.toBe(0)
    await manager.close()
  })

  it('buffers early remote output, flushes after createRemote, and emits PTY_EXIT once', async () => {
    const sent: Array<{ channel: string; payload: unknown }> = []
    const host = new PtyHost()
    host.setSender({
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      },
    } as unknown as Parameters<PtyHost['setSender']>[0])

    const exitDeferred = createDeferred<number>()
    const write = vi.fn()
    const resize = vi.fn()
    const close = vi.fn()
    let emitData!: (text: string) => void

    const id = await host.createRemote('ssh://prod-box/srv/app', async (onData) => {
      emitData = onData
      onData('welcome banner\r\n')
      return {
        write,
        resize,
        close,
        exited: exitDeferred.promise,
      }
    })

    // Early banner is buffered until macrotask flush so TerminalPane registers onData first.
    expect(sent).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent).toEqual([{ channel: IPC.PTY_DATA, payload: { id, data: 'welcome banner\r\n' } }])

    emitData('prompt$ ')
    expect(sent[1]).toEqual({ channel: IPC.PTY_DATA, payload: { id, data: 'prompt$ ' } })

    host.write(id, 'pwd\n')
    host.resize(id, 90, 25)
    expect(write).toHaveBeenCalledWith('pwd\n')
    expect(resize).toHaveBeenCalledWith(90, 25)

    // Connection drop rejects `exited`; PtyHost catches it cleanly and emits PTY_EXIT(-1) once.
    exitDeferred.reject(new Error('connection lost'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent.filter((m) => m.channel === IPC.PTY_EXIT)).toEqual([
      { channel: IPC.PTY_EXIT, payload: { id, code: -1 } },
    ])

    // Explicit close after exit is a safe no-op.
    host.close(id)
    expect(close).not.toHaveBeenCalled()
  })

  it('does not emit PTY_EXIT when explicitly closed via close() or closeAll()', async () => {
    const sent: Array<{ channel: string; payload: unknown }> = []
    const host = new PtyHost()
    host.setSender({
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      },
    } as unknown as Parameters<PtyHost['setSender']>[0])

    const exitDeferred = createDeferred<number>()
    const close = vi.fn(() => {
      exitDeferred.reject(new Error('aborted'))
    })

    const id = await host.createRemote('ssh://prod-box/srv/app', async () => ({
      write: vi.fn(),
      resize: vi.fn(),
      close,
      exited: exitDeferred.promise,
    }))

    host.close(id)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(close).toHaveBeenCalledTimes(1)
    expect(sent.filter((m) => m.channel === IPC.PTY_EXIT)).toEqual([])
  })

  it('routes IPC.PTY_CREATE for ssh:// workspaces to durableHost.openRemoteTerminal', async () => {
    const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>()
    const openRemoteTerminal = vi.fn(
      async (
        _targetId: string,
        _opts: OpenRemoteTerminalOptions
      ): Promise<RemoteTerminalSession> => ({
        write: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
        exited: new Promise<number>(() => {}),
      })
    )
    const ptyHost = new PtyHost()

    registerPtyIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerPtyIpc>[0]['ipcMain'],
      getCwd: () => 'ssh://prod-box//srv/app',
      hasPtyHost: () => true,
      getPtyHost: async () => ptyHost,
      getDurableMainHost: () =>
        ({
          openRemoteTerminal,
        }) as unknown as ReturnType<
          NonNullable<Parameters<typeof registerPtyIpc>[0]['getDurableMainHost']>
        >,
    })

    const createHandler = handlers.get(IPC.PTY_CREATE)
    expect(createHandler).toBeDefined()
    const id = await createHandler?.({}, { cwd: 'ssh://prod-box//srv/app', cols: 80, rows: 24 })
    expect(typeof id).toBe('string')
    expect(openRemoteTerminal).toHaveBeenCalledWith(
      'prod-box',
      expect.objectContaining({ cwd: '/srv/app', cols: 80, rows: 24 })
    )
    ptyHost.closeAll()
  })

  it('rejects IPC.PTY_CREATE for ssh:// when durable host is unavailable', async () => {
    const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>()
    registerPtyIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerPtyIpc>[0]['ipcMain'],
      getCwd: () => 'ssh://prod-box/srv/app',
      hasPtyHost: () => false,
      getPtyHost: async () => new PtyHost(),
      getDurableMainHost: () => null,
    })

    const createHandler = handlers.get(IPC.PTY_CREATE)
    await expect(
      createHandler?.({}, { cwd: 'ssh://prod-box/srv/app', cols: 80, rows: 24 })
    ).rejects.toThrow('Durable runtime is not ready for remote SSH terminal.')
  })

  it('orders buffered PTY_DATA ahead of PTY_EXIT when a remote shell exits immediately', async () => {
    const sent: Array<{ channel: string; payload: unknown }> = []
    const host = new PtyHost()
    host.setSender({
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      },
    } as unknown as Parameters<PtyHost['setSender']>[0])

    const id = await host.createRemote('ssh://prod-box//srv/bad', async (onData) => {
      onData('chdir failed\r\n')
      return {
        write: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
        exited: Promise.resolve(1),
      }
    })

    // Neither PTY_DATA nor PTY_EXIT fires before createRemote returns to TerminalPane.
    expect(sent).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent).toEqual([
      { channel: IPC.PTY_DATA, payload: { id, data: 'chdir failed\r\n' } },
      { channel: IPC.PTY_EXIT, payload: { id, code: 1 } },
    ])
  })

  it('closes an in-flight createRemote session if closeAll() runs while opening', async () => {
    const host = new PtyHost()
    const openDeferred = createDeferred<RemoteTerminalSession>()
    const close = vi.fn()

    const createPromise = host.createRemote('ssh://prod-box//srv/app', () => openDeferred.promise)
    host.closeAll()
    openDeferred.resolve({
      write: vi.fn(),
      resize: vi.fn(),
      close,
      exited: Promise.reject(new Error('aborted')),
    })

    await createPromise
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('decodes split multi-byte UTF-8 chunks cleanly via openStreamingRemoteTerminal', async () => {
    const chunks: string[] = []
    const bytes = new TextEncoder().encode('Chào 🚀')
    const exitDeferred = createDeferred<number>()
    let emitBytes!: (b: Uint8Array) => void

    const session = await openStreamingRemoteTerminal(
      async (onBytes) => {
        emitBytes = onBytes
        return {
          write: vi.fn(),
          resize: vi.fn(),
          close: vi.fn(),
          exited: exitDeferred.promise,
        }
      },
      (text) => chunks.push(text)
    )

    // Split inside multi-byte UTF-8 sequences (à is 2 bytes, 🚀 is 4 bytes).
    emitBytes(bytes.subarray(0, 3))
    emitBytes(bytes.subarray(3, 8))
    emitBytes(bytes.subarray(8))
    exitDeferred.resolve(0)
    await expect(session.exited).resolves.toBe(0)
    expect(chunks.join('')).toBe('Chào 🚀')
  })
})
