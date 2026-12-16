// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { formatQueuedTexts, stripInjectedContextPrefix } from '../electron/pi/durable/queueText'
import { QueueList } from '../src/components/composer/QueueList'
import { createQueueActions } from '../src/hooks/session/queueActions'
import type { QueueMode } from '../src/hooks/session/sessionEventPipe'
import { formatBrowserSelectionsPrompt, formatConsoleErrorsPrompt } from '../src/lib/browserContext'
import { formatBrowserElementsPrompt } from '../src/lib/browserElements'
import type { AbortSubmissionResult, OpenPiQueuedItem } from '../src/lib/ipc'

const dirs: string[] = []
afterEach(() => {
  cleanup()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Editable / withdrawable queued messages (Phase 10 P2)', () => {
  it('strips auto-injected context prefixes from queued draft text and handles context/image-only inputs', () => {
    const wrapped = [
      '<workbench_context>active file: src/a.ts</workbench_context>',
      '<file path="src/a.ts">const x = 1</file>',
      'Use these file-specific line comments as context for the next response:\n<file_comment path="src/a.ts" lines="1">fix</file_comment>',
      'Elements picked in the in-app browser:\n<browser_element tag="button">Save</browser_element>',
      'Actual user request',
    ].join('\n\n')
    expect(stripInjectedContextPrefix(wrapped)).toBe('Actual user request')

    expect(formatQueuedTexts('<workbench_context>ctx</workbench_context>', 0)).toEqual({
      displayText: '(attached context)',
      draftText: '',
    })
    expect(formatQueuedTexts('', 2)).toEqual({
      displayText: '[2 images]',
      draftText: '',
    })
    // Literal user text containing XML-like tags is preserved verbatim.
    expect(formatQueuedTexts('<file>example</file>\n\nExplain this', 0)).toEqual({
      displayText: '<file>example</file>\n\nExplain this',
      draftText: '<file>example</file>\n\nExplain this',
    })
    const browserCtx = [
      formatBrowserElementsPrompt([
        {
          url: 'http://localhost',
          title: 'App',
          selector: '#save',
          tag: 'button',
          html: '<button>Save</button>',
        },
      ]),
      formatBrowserSelectionsPrompt([
        { id: 's1', url: 'http://localhost', title: 'App', text: 'selected text' },
      ]),
      formatConsoleErrorsPrompt([{ level: 'error', text: 'boom', location: 'app.ts:1' }]),
    ].join('\n\n')
    expect(formatQueuedTexts(browserCtx, 0)).toEqual({
      displayText: '(attached context)',
      draftText: '',
    })
  })

  it('aborts a queued submission mid-run on real pi-durable without aborting the active turn', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-queue-abort-'))
    dirs.push(ws)

    let releaseFirstTurn: (() => void) | undefined
    const firstTurnStarted = new Promise<void>((res) => void (releaseFirstTurn = res))
    let allowFirstTurnFinish: (() => void) | undefined
    const firstTurnGate = new Promise<void>((res) => void (allowFirstTurnFinish = res))

    const faux = fauxProvider()
    faux.setResponses([
      async () => {
        releaseFirstTurn?.()
        await firstTurnGate
        return fauxAssistantMessage(fauxText('first-answer'))
      },
      fauxAssistantMessage(fauxText('follow-up-answer')),
    ])

    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    expect(model).toBeDefined()
    if (!model) return

    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      tools: false,
      codemode: false,
      subagents: false,
      useLocalDaemon: false,
    })

    try {
      const created = await harness.createConversation({
        cwd: ws,
        model: { provider: model.provider, modelId: model.id },
      })
      const convId = created.conversationId
      const meta = {
        sessionId: `durable://${convId}`,
        sessionName: null,
        cwd: ws,
        model: { provider: model.provider, modelId: model.id },
        thinkingLevel: 'off',
      }

      const settledEvents: Array<{ aborted?: boolean }> = []
      const stopEvents = await harness.subscribeEvents(convId, (ev) => {
        if (ev.type === 'agent_settled') {
          settledEvents.push({ aborted: Boolean(ev.aborted) })
        }
      })

      const firstPrompt = harness.prompt(convId, 'Start long run')
      await firstTurnStarted

      const queuedSteer = await harness.queue(
        convId,
        '<workbench_context>ctx</workbench_context>\n\nWithdraw me',
        'steer',
        formatQueuedTexts('Withdraw me', 0)
      )
      const queuedFollowUp = await harness.queue(
        convId,
        'Keep me queued',
        'followUp',
        formatQueuedTexts('Keep me queued', 0)
      )

      const snapBefore = await harness.getConversationSnapshot(convId, meta)
      expect(snapBefore.queue.items).toHaveLength(2)
      const steerItem = snapBefore.queue.items?.find((i) => i.mode === 'steer')
      const followUpItem = snapBefore.queue.items?.find((i) => i.mode === 'followUp')
      expect(steerItem?.draftText).toBe('Withdraw me')
      expect(followUpItem?.draftText).toBe('Keep me queued')
      if (!steerItem || !followUpItem) return

      // Wrong conversation id is rejected with not_found.
      expect(await harness.abortSubmission(convId + 999, steerItem.id)).toEqual({
        status: 'not_found',
      })

      // Withdraw steer item mid-run: settles unanswered/aborted and leaves follow-up intact.
      expect(await harness.abortSubmission(convId, steerItem.id)).toEqual({ status: 'aborted' })
      expect((await queuedSteer.settled).status).toBe('unanswered')

      const snapAfterWithdraw = await harness.getConversationSnapshot(convId, meta)
      expect(snapAfterWithdraw.queue.items?.map((i) => i.id)).toEqual([followUpItem.id])

      // Let the active turn + kept follow-up finish normally (aborted must be false).
      allowFirstTurnFinish?.()
      expect((await firstPrompt).status).toBe('done')
      expect((await queuedFollowUp.settled).status).toBe('done')

      // Aborting an already settled submission reports settled.
      expect(await harness.abortSubmission(convId, followUpItem.id)).toEqual({ status: 'settled' })

      await vi.waitFor(() => {
        expect(settledEvents.length).toBeGreaterThanOrEqual(1)
      })
      expect(settledEvents.every((e) => e.aborted === false)).toBe(true)
      await stopEvents()
    } finally {
      await harness.close()
    }
  })

  it('QueueList + createQueueActions withdraws on aborted, preserves draft, guards already_placed, and hides Edit when draftText is empty', async () => {
    const abortSubmission = vi.fn(
      async ({
        submissionId,
      }: {
        conversationId: number
        submissionId: number
      }): Promise<AbortSubmissionResult> =>
        submissionId === 101 ? { status: 'aborted' } : { status: 'already_placed' }
    )
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: { abortSubmission },
    })

    const [input, setInput] = createSignal('existing draft')
    const [queueMode, setQueueMode] = createSignal<QueueMode>('prompt')
    const [isStreaming, setIsStreaming] = createSignal(true)
    const setError = vi.fn()
    const items: OpenPiQueuedItem[] = [
      { id: 101, mode: 'steer', text: 'Fix lint first', draftText: 'Fix lint first' },
      { id: 102, mode: 'followUp', text: 'Already running', draftText: 'Already running' },
      { id: 103, mode: 'followUp', text: '[1 image]', hasImages: true },
    ]
    let withdrawFn: ((item: OpenPiQueuedItem) => Promise<AbortSubmissionResult>) | undefined
    render(() => {
      const actions = createQueueActions({
        durableConversationId: () => 42,
        isStreaming,
        input,
        setInput,
        setQueueMode,
        getTextareaEl: () => undefined,
        setError,
      })
      withdrawFn = actions.withdrawQueuedMessage
      return (
        <QueueList
          steeringQueue={['Fix lint first']}
          followUpQueue={['Already running', '[1 image]']}
          queuedItems={items}
          onWithdrawQueued={actions.withdrawQueuedMessage}
          onDeleteQueued={actions.deleteQueuedMessage}
        />
      )
    })
    const editButtons = screen.getAllByRole('button', { name: 'Edit queued message' })
    const removeButtons = screen.getAllByRole('button', { name: 'Remove queued message' })
    expect(editButtons).toHaveLength(2)
    expect(removeButtons).toHaveLength(3)
    fireEvent.click(editButtons[0])
    await vi.waitFor(() => expect(input()).toBe('Fix lint first\n\nexisting draft'))
    expect(queueMode()).toBe('steer')
    fireEvent.click(editButtons[1])
    await vi.waitFor(() =>
      expect(abortSubmission).toHaveBeenCalledWith({ conversationId: 42, submissionId: 102 })
    )
    expect(input()).toBe('Fix lint first\n\nexisting draft')
    setIsStreaming(false)
    setInput('')
    await withdrawFn?.(items[0])
    expect(input()).toBe('Fix lint first')
    expect(queueMode()).toBe('prompt')
    fireEvent.click(removeButtons[2])
    await vi.waitFor(() =>
      expect(abortSubmission).toHaveBeenCalledWith({ conversationId: 42, submissionId: 103 })
    )
    expect(input()).toBe('Fix lint first')
    expect(setError).not.toHaveBeenCalled()
  })

  it('stashes withdrawn draft if user switches conversation mid-abort and restores on return', async () => {
    let resolveAbort: ((res: AbortSubmissionResult) => void) | undefined
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        abortSubmission: vi.fn(
          () => new Promise<AbortSubmissionResult>((res) => void (resolveAbort = res))
        ),
      },
    })
    const { dispose, actions, input, setConvId } = createRoot((dispose) => {
      const [convId, setConvId] = createSignal<number | null>(10)
      const [input, setInput] = createSignal('')
      const [, setQueueMode] = createSignal<QueueMode>('prompt')
      const actions = createQueueActions({
        durableConversationId: convId,
        isStreaming: () => true,
        input,
        setInput,
        setQueueMode,
        getTextareaEl: () => undefined,
        setError: vi.fn(),
      })
      return { dispose, actions, input, setConvId }
    })
    const pending = actions.withdrawQueuedMessage({
      id: 201,
      mode: 'steer',
      text: 'Saved across switch',
      draftText: 'Saved across switch',
    })
    setConvId(20)
    flush()
    resolveAbort?.({ status: 'aborted' })
    await pending
    expect(input()).toBe('')
    setConvId(10)
    flush()
    expect(input()).toBe('Saved across switch')
    dispose()
  })
})
