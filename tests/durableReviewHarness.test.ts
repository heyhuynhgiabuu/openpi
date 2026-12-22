import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TranscriptContext } from '@earendil-works/pi-ai'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingUiGateSummary } from '../electron/pi/durable/uiGate'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

/**
 * Verifies the durableGate pre-apply review path end-to-end on MultiDurableHarness:
 * aborting a parked review/confirm settles promptly and leaves files untouched; denying tells the
 * model why; partial approval applies only approved hunks.
 */

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'openpi-durable-review-e2e-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function fauxSetup() {
  const faux = fauxProvider()
  const contexts: TranscriptContext[] = []
  return {
    faux,
    contexts,
    registerProviders: (models: { setProvider: (provider: typeof faux.provider) => void }) => {
      models.setProvider(faux.provider)
    },
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
  }
}

async function abortWithin(abort: () => Promise<void>, timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await expect(
      Promise.race([
        abort(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('abort hung')), timeoutMs)
        }),
      ])
    ).resolves.toBeUndefined()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

describe('durable pre-apply review, through MultiDurableHarness durableGate', () => {
  it('lets an abort end a parked write review instead of freezing the run', async () => {
    const setup = fauxSetup()
    const opened: PendingUiGateSummary[] = []
    const target = join(workspace, 'pending.txt')
    setup.faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write', { path: target, content: 'x' }, { id: 'c1' })], {
        stopReason: 'toolUse' as const,
      }),
      fauxAssistantMessage([fauxText('never')], { stopReason: 'stop' as const }),
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspace,
      registerProviders: setup.registerProviders,
      policy: false,
      codemode: false,
      review: { enabled: true },
      onUiGateOpened: (gate) => opened.push(gate),
    })
    try {
      const prompted = harness.prompt(conversationId, 'write it')
      await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 })
      expect(opened[0]?.request.method).toBe('preapply_review')
      await abortWithin(() => harness.abort(conversationId))
      await prompted.catch(() => undefined)
      expect(existsSync(target)).toBe(false)
    } finally {
      await harness.close()
    }
  }, 20_000)

  it('lets an abort end a parked confirm too, on a file it cannot show as a diff', async () => {
    const setup = fauxSetup()
    const opened: PendingUiGateSummary[] = []
    const target = join(workspace, 'big.txt')
    await writeFile(target, 'a\n'.repeat(400_000), 'utf8')
    setup.faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: target, content: 'CLOBBER' }, { id: 'c1' })],
        { stopReason: 'toolUse' as const }
      ),
      fauxAssistantMessage([fauxText('never')], { stopReason: 'stop' as const }),
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspace,
      registerProviders: setup.registerProviders,
      policy: false,
      codemode: false,
      review: { enabled: true },
      onUiGateOpened: (gate) => opened.push(gate),
    })
    try {
      const prompted = harness.prompt(conversationId, 'overwrite it')
      await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 })
      expect(opened[0]?.request.method).toBe('confirm')
      await abortWithin(() => harness.abort(conversationId))
      await prompted.catch(() => undefined)
      expect(await readFile(target, 'utf8')).toBe('a\n'.repeat(400_000))
    } finally {
      await harness.close()
    }
  }, 20_000)

  it('lets an abort end a parked edit review, not just a write', async () => {
    const setup = fauxSetup()
    const opened: PendingUiGateSummary[] = []
    const target = join(workspace, 'existing.txt')
    await writeFile(target, 'one\ntwo\n', 'utf8')
    setup.faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            'edit',
            { path: target, edits: [{ oldText: 'two', newText: 'TWO' }] },
            { id: 'c1' }
          ),
        ],
        { stopReason: 'toolUse' as const }
      ),
      fauxAssistantMessage([fauxText('never')], { stopReason: 'stop' as const }),
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspace,
      registerProviders: setup.registerProviders,
      policy: false,
      codemode: false,
      review: { enabled: true },
      onUiGateOpened: (gate) => opened.push(gate),
    })
    try {
      const prompted = harness.prompt(conversationId, 'edit it')
      await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 })
      expect(opened[0]?.request.method).toBe('preapply_review')
      await abortWithin(() => harness.abort(conversationId))
      await prompted.catch(() => undefined)
      expect(await readFile(target, 'utf8')).toBe('one\ntwo\n')
    } finally {
      await harness.close()
    }
  }, 20_000)

  it('does not write the file when the review is denied, and tells the model why', async () => {
    const setup = fauxSetup()
    const target = join(workspace, 'denied.txt')
    setup.faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write', { path: target, content: 'x' }, { id: 'c1' })], {
        stopReason: 'toolUse' as const,
      }),
      (context) => {
        setup.contexts.push(context)
        return fauxAssistantMessage([fauxText('understood')], { stopReason: 'stop' as const })
      },
    ])

    let harnessRef: Awaited<ReturnType<typeof openTestMultiHarness>>['harness'] | undefined
    let pendingResolve: Promise<boolean> | undefined
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspace,
      registerProviders: setup.registerProviders,
      policy: false,
      codemode: false,
      review: { enabled: true },
      onUiGateOpened: (gate) => {
        pendingResolve = harnessRef?.resolveUiGate(
          gate.request.method === 'preapply_review'
            ? { id: gate.request.id, approved: [] }
            : { id: gate.request.id, confirmed: false }
        )
      },
    })
    harnessRef = harness
    try {
      await harness.prompt(conversationId, 'write the file')
      await expect(pendingResolve).resolves.toBe(true)
      expect(existsSync(target)).toBe(false)
      expect(JSON.stringify(setup.contexts.at(-1) ?? {})).toContain('pre-apply review')
    } finally {
      await harness.close()
    }
  })

  it('applies only approved hunks when the user partially approves an edit', async () => {
    const setup = fauxSetup()
    const target = join(workspace, 'partial.txt')
    await writeFile(target, 'one\ntwo\nthree\n', 'utf8')
    setup.faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            'edit',
            {
              path: target,
              edits: [
                { oldText: 'one', newText: 'ONE' },
                { oldText: 'three', newText: 'THREE' },
              ],
            },
            { id: 'c1' }
          ),
        ],
        { stopReason: 'toolUse' as const }
      ),
      fauxAssistantMessage([fauxText('applied')], { stopReason: 'stop' as const }),
    ])

    let harnessRef: Awaited<ReturnType<typeof openTestMultiHarness>>['harness'] | undefined
    let pendingResolve: Promise<boolean> | undefined
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspace,
      registerProviders: setup.registerProviders,
      policy: false,
      codemode: false,
      review: { enabled: true },
      onUiGateOpened: (gate) => {
        pendingResolve = harnessRef?.resolveUiGate({ id: gate.request.id, approved: [0] })
      },
    })
    harnessRef = harness
    try {
      const result = await harness.prompt(conversationId, 'apply two edits')
      await expect(pendingResolve).resolves.toBe(true)
      expect(result.status).toBe('done')
      expect(await readFile(target, 'utf8')).toBe('ONE\ntwo\nthree\n')
    } finally {
      await harness.close()
    }
  })
})
