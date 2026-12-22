import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'

const mocks = vi.hoisted(() => ({
  events: [] as string[],
  mcpStarts: 0,
  mcpCloses: 0,
  mcpCloseError: null as Error | null,
  codemodeCloses: 0,
  codemodeCloseError: null as Error | null,
}))

vi.mock('../electron/pi/durable/mcp', () => ({
  startMcpServers: () => {
    mocks.mcpStarts += 1
    mocks.events.push('mcp:start')
    return {
      ready: Promise.resolve(),
      extensionNames: [],
      errors: [],
      close: async () => {
        mocks.mcpCloses += 1
        mocks.events.push('mcp:close')
        if (mocks.mcpCloseError) throw mocks.mcpCloseError
      },
    }
  },
}))

vi.mock('../electron/pi/durable/codemodeWiring', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/pi/durable/codemodeWiring')>()
  return {
    ...actual,
    installDurableCodemode: (...args: Parameters<typeof actual.installDurableCodemode>) => {
      const handle = actual.installDurableCodemode(...args)
      return {
        ...handle,
        close: async () => {
          mocks.codemodeCloses += 1
          mocks.events.push('codemode:close')
          await handle.close()
          if (mocks.codemodeCloseError) throw mocks.codemodeCloseError
        },
      }
    },
  }
})

const realHarnessOpen = Harness.open.bind(Harness)

let agentDir = ''

beforeEach(async () => {
  mocks.events = []
  mocks.mcpStarts = 0
  mocks.mcpCloses = 0
  mocks.mcpCloseError = null
  mocks.codemodeCloses = 0
  mocks.codemodeCloseError = null
  agentDir = await mkdtemp(join(tmpdir(), 'openpi-multi-open-fail-'))
  await writeFile(
    join(agentDir, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        fixture: { type: 'stdio', command: process.execPath, args: ['-e', ''] },
      },
    }),
    'utf-8'
  )
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(agentDir, { recursive: true, force: true })
})

function baseOptions(storage: MemoryStorage) {
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  return {
    storage,
    models,
    userAgentDir: agentDir,
    useLocalDaemon: false,
    sandbox: 'off' as const,
    codemode: true,
    policy: false,
  }
}

function spyHarnessClose(rejectWith?: Error) {
  const harnessClose = vi.fn(async () => {
    await Promise.resolve()
    if (rejectWith) throw rejectWith
  })
  vi.spyOn(Harness, 'open').mockImplementationOnce(async (...args) => {
    const opened = await realHarnessOpen(...args)
    const realClose = opened.close.bind(opened)
    vi.spyOn(opened, 'close').mockImplementation(async (...closeArgs) => {
      mocks.events.push('harness:close:start')
      try {
        await harnessClose()
      } finally {
        await realClose(...closeArgs)
        mocks.events.push('harness:close:end')
      }
    })
    return opened
  })
  return harnessClose
}

describe('openMultiDurableHarness startup failure cleanup', () => {
  it('closes global MCP and codemode when installMcp throws mid-sync', async () => {
    const storage = new MemoryStorage()
    const storageClose = vi.spyOn(storage, 'close')
    await expect(
      openMultiDurableHarness({
        ...baseOptions(storage),
        initialWorkspacePath: '/work',
        isWorkspaceTrusted: () => {
          throw new Error('trust lookup boom')
        },
      })
    ).rejects.toThrow('trust lookup boom')

    expect(mocks.mcpStarts).toBe(1)
    expect(mocks.mcpCloses).toBe(1)
    expect(mocks.codemodeCloses).toBe(1)
    expect(storageClose).not.toHaveBeenCalled()
  })

  it('closes MCP and codemode without closing caller storage when installDesktopTools throws', async () => {
    const storage = new MemoryStorage()
    const storageClose = vi.spyOn(storage, 'close')
    await expect(
      openMultiDurableHarness({
        ...baseOptions(storage),
        webTools: {
          isSearchConfigured: () => {
            throw new Error('web tools boom')
          },
          fetchUrl: async () => '',
        },
      })
    ).rejects.toThrow('web tools boom')

    expect(mocks.mcpStarts).toBe(1)
    expect(mocks.mcpCloses).toBe(1)
    expect(mocks.codemodeCloses).toBe(1)
    expect(storageClose).not.toHaveBeenCalled()
  })

  it('closes MCP and codemode without closing caller storage when Harness.open throws', async () => {
    const storage = new MemoryStorage()
    const storageClose = vi.spyOn(storage, 'close')
    vi.spyOn(Harness, 'open').mockRejectedValueOnce(new Error('harness open boom'))

    await expect(openMultiDurableHarness(baseOptions(storage))).rejects.toThrow('harness open boom')

    expect(mocks.mcpStarts).toBe(1)
    expect(mocks.mcpCloses).toBe(1)
    expect(mocks.codemodeCloses).toBe(1)
    expect(storageClose).not.toHaveBeenCalled()
  })

  it('closes harness before transports when initLifecycleAbort throws', async () => {
    const storage = new MemoryStorage()
    const harnessClose = spyHarnessClose()

    await expect(
      openMultiDurableHarness({
        ...baseOptions(storage),
        listInactiveConversationIds: () => {
          throw new Error('inactive boom')
        },
      })
    ).rejects.toThrow('inactive boom')

    expect(harnessClose).toHaveBeenCalledTimes(1)
    expect(mocks.mcpCloses).toBe(1)
    expect(mocks.codemodeCloses).toBe(1)
    expect(mocks.events.indexOf('harness:close:end')).toBeGreaterThan(-1)
    expect(mocks.events.indexOf('harness:close:end')).toBeLessThan(
      mocks.events.indexOf('mcp:close')
    )
    expect(mocks.events.indexOf('harness:close:end')).toBeLessThan(
      mocks.events.indexOf('codemode:close')
    )
  })

  it('rethrows the original startup error even when harness and transport closers reject', async () => {
    const storage = new MemoryStorage()
    mocks.mcpCloseError = new Error('mcp close failed')
    mocks.codemodeCloseError = new Error('codemode close failed')
    const harnessClose = spyHarnessClose(new Error('harness close failed'))

    await expect(
      openMultiDurableHarness({
        ...baseOptions(storage),
        listInactiveConversationIds: () => {
          throw new Error('inactive boom')
        },
      })
    ).rejects.toThrow('inactive boom')

    expect(harnessClose).toHaveBeenCalledTimes(1)
    expect(mocks.mcpCloses).toBe(1)
    expect(mocks.codemodeCloses).toBe(1)
  })
})
