import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDurableHarness } from '../electron/pi/durable/harness'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openpi-durable-sqlite-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const stop = { stopReason: 'stop' as const }

describe('durable sqlite storage backend', () => {
  it('creates durable.sqlite, persists entries, and reopens cleanly', async () => {
    const storeDir = join(dir, 'store-sqlite')
    const faux = fauxProvider()
    faux.setResponses([fauxAssistantMessage([fauxText('persisted reply')], stop)])

    const first = await openDurableHarness({
      backend: 'sqlite',
      directory: storeDir,
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      tools: false,
      policy: false,
    })
    const result = await first.prompt('hello sqlite')
    expect(result).toEqual({ status: 'done', answerText: 'persisted reply' })
    await first.close()

    expect(existsSync(join(storeDir, 'durable.sqlite'))).toBe(true)

    const reopened = await openDurableHarness({
      backend: 'sqlite',
      directory: storeDir,
      requireStore: true,
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      tools: false,
      policy: false,
    })
    const snapshot = await reopened.snapshot()
    await reopened.close()

    expect(snapshot.entries.some((e) => e.text === 'hello sqlite')).toBe(true)
    expect(snapshot.entries.some((e) => e.text === 'persisted reply')).toBe(true)
  })

  it('transparently falls back to legacy jsonl store when durable.sqlite is absent', async () => {
    const storeDir = join(dir, 'store-legacy-jsonl')
    const faux = fauxProvider()
    faux.setResponses([fauxAssistantMessage([fauxText('legacy answer')], stop)])

    const legacy = await openDurableHarness({
      backend: 'jsonl',
      directory: storeDir,
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      tools: false,
      policy: false,
    })
    await legacy.prompt('legacy question')
    await legacy.close()

    expect(existsSync(join(storeDir, 'durable.sqlite'))).toBe(false)

    const reopened = await openDurableHarness({
      backend: 'sqlite',
      directory: storeDir,
      requireStore: true,
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      tools: false,
      policy: false,
    })
    const snapshot = await reopened.snapshot()
    await reopened.close()

    expect(existsSync(join(storeDir, 'durable.sqlite'))).toBe(false)
    expect(snapshot.entries.some((e) => e.text === 'legacy question')).toBe(true)
    expect(snapshot.entries.some((e) => e.text === 'legacy answer')).toBe(true)
  })
})
