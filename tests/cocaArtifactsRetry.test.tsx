// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCocaArtifactExtension } from '../server/pi/durable/artifacts'
import { evaluateOrchestratorPlanHardPolicy } from '../server/pi/durable/orchestratorPolicy'
import { filterDeferredCandidates } from '../server/pi/durable/toolSearch'
import type { ArtifactStore } from '../server/services/artifactStore'
import { ArtifactPreview } from '../src/components/ArtifactPreview'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('coca.artifact replay & reload-retry hardening', () => {
  it('marks artifact_publish replay unsafe while keeping read tools safe', () => {
    // SAFETY: extension factory only captures store reference without invoking methods.
    const ext = createCocaArtifactExtension({} as ArtifactStore)
    const byName = new Map((ext.tools ?? []).map((t) => [t.name, t.replay]))
    expect(byName.get('artifact_publish')).toBe('unsafe')
    expect(byName.get('artifact_list')).toBe('safe')
    expect(byName.get('artifact_get')).toBe('safe')
  })

  it('hard-blocks and hides artifact_publish in split-Orchestrator plan mode while keeping read tools', () => {
    const call = (name: string) => ({ type: 'toolCall' as const, id: name, name, arguments: {} })
    expect(
      evaluateOrchestratorPlanHardPolicy(call('artifact_publish'), true, undefined)?.block
    ).toMatch(/plan mode/i)
    expect(
      evaluateOrchestratorPlanHardPolicy(call('artifact_list'), true, undefined)
    ).toBeUndefined()
    expect(
      evaluateOrchestratorPlanHardPolicy(call('artifact_get'), true, undefined)
    ).toBeUndefined()
    const splitPlan = {
      enabled: true,
      phase: 'plan' as const,
      planner: { provider: 'p', modelId: 'a', thinkingLevel: 'medium' as const },
      executor: { provider: 'p', modelId: 'b', thinkingLevel: 'medium' as const },
    }
    expect(
      filterDeferredCandidates(
        [{ name: 'artifact_publish' }, { name: 'artifact_list' }, { name: 'artifact_get' }],
        undefined,
        splitPlan
      ).map((t) => t.name)
    ).toEqual(['artifact_list', 'artifact_get'])
  })

  it('preserves unsaved edits, shows Fetch blocked label, and retries failed save on reload', async () => {
    let failSave = true
    let saveCalls = 0
    let getCalls = 0
    vi.stubGlobal('openpi', {
      getSandboxedArtifact: vi.fn(async (id: string) => {
        getCalls += 1
        return {
          id,
          conversationId: 1,
          title: 'DraftPad',
          version: getCalls,
          url: `/api/files/artifact/${id}`,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state: { saved: 'old' },
        }
      }),
      setSandboxedArtifactState: vi.fn(async (_id: string, state: unknown) => {
        saveCalls += 1
        if (failSave) throw new Error('429 rate limited')
        return {
          id: 'art99999999',
          conversationId: 1,
          title: 'DraftPad',
          version: 2,
          url: '/api/files/artifact/art99999999',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state,
        }
      }),
    })
    const { findByTitle, findByText, getByLabelText, queryByText } = render(() => (
      <ArtifactPreview artifactId="art99999999" />
    ))
    const frame = (await findByTitle('Artifact: DraftPad')) as HTMLIFrameElement
    await findByText('DraftPad (v1) · Sandboxed · Fetch blocked')
    expect(queryByText(/Network blocked/)).toBeNull()

    const posted: Array<{ type: string; nonce: string; state: unknown }> = []
    const fakeWin = {
      postMessage: (msg: { type: string; nonce: string; state: unknown }) => posted.push(msg),
    } as unknown as Window
    Object.defineProperty(frame, 'contentWindow', { value: fakeWin, configurable: true })
    fireEvent.load(frame)
    window.dispatchEvent(
      new MessageEvent('message', {
        source: fakeWin,
        origin: 'null',
        data: { type: 'coca:artifact:setState', nonce: posted[0].nonce, state: { saved: 'draft' } },
      })
    )
    fireEvent.click(getByLabelText('Reload artifact'))
    await findByText('429 rate limited')
    await findByText('DraftPad (v2) · Sandboxed · Fetch blocked')
    expect(getCalls).toBe(2)
    fireEvent.load(frame)
    expect(posted.at(-1)?.state).toEqual({ saved: 'draft' })

    failSave = false
    fireEvent.click(getByLabelText('Reload artifact'))
    await waitFor(() => expect(saveCalls).toBe(2))
    await findByText('DraftPad (v3) · Sandboxed · Fetch blocked')
    expect(getCalls).toBe(3)
    fireEvent.load(frame)
    expect(posted.at(-1)?.state).toEqual({ saved: 'old' })
    expect(queryByText('429 rate limited')).toBeNull()
  })

  it('retries artifact A failed draft when switching A->B->A while B has an in-flight save', async () => {
    let releaseB: (() => void) | undefined
    const savedOrder: Array<{ id: string; state: unknown }> = []
    let failA = true
    vi.stubGlobal('openpi', {
      getSandboxedArtifact: vi.fn(async (id: string) => ({
        id,
        conversationId: 1,
        title: `Art-${id}`,
        version: 1,
        url: `/api/files/artifact/${id}`,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        state: { base: id },
      })),
      setSandboxedArtifactState: vi.fn(async (id: string, state: unknown) => {
        savedOrder.push({ id, state })
        if (id === 'A' && failA) {
          failA = false
          throw new Error('A failed')
        }
        if (id === 'B') {
          await new Promise<void>((resolve) => {
            releaseB = resolve
          })
        }
        return {
          id,
          conversationId: 1,
          title: `Art-${id}`,
          version: 1,
          url: `/api/files/artifact/${id}`,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state,
        }
      }),
    })
    const { createSignal } = await import('solid-js')
    const [activeId, setActiveId] = createSignal('A')
    const { findByTitle, findByText, getByLabelText } = render(() => (
      <ArtifactPreview artifactId={activeId()} />
    ))
    const frameA = (await findByTitle('Artifact: Art-A')) as HTMLIFrameElement
    const postedA: Array<{ nonce: string }> = []
    const winA = { postMessage: (msg: { nonce: string }) => postedA.push(msg) } as unknown as Window
    Object.defineProperty(frameA, 'contentWindow', { value: winA, configurable: true })
    fireEvent.load(frameA)
    window.dispatchEvent(
      new MessageEvent('message', {
        source: winA,
        origin: 'null',
        data: { type: 'coca:artifact:setState', nonce: postedA[0].nonce, state: { draft: 'A1' } },
      })
    )
    fireEvent.click(getByLabelText('Reload artifact'))
    await findByText('A failed')

    setActiveId('B')
    const frameB = (await findByTitle('Artifact: Art-B')) as HTMLIFrameElement
    const postedB: Array<{ nonce: string }> = []
    const winB = { postMessage: (msg: { nonce: string }) => postedB.push(msg) } as unknown as Window
    Object.defineProperty(frameB, 'contentWindow', { value: winB, configurable: true })
    fireEvent.load(frameB)
    window.dispatchEvent(
      new MessageEvent('message', {
        source: winB,
        origin: 'null',
        data: { type: 'coca:artifact:setState', nonce: postedB[0].nonce, state: { draft: 'B1' } },
      })
    )
    // Switch B -> A while B's save is pending/in-flight; A must still retry behind B.
    setActiveId('A')
    await waitFor(() => expect(savedOrder.map((s) => s.id)).toEqual(['A', 'B']))
    releaseB?.()
    await waitFor(() => expect(savedOrder.map((s) => s.id)).toEqual(['A', 'B', 'A']))
    expect(savedOrder[2]?.state).toEqual({ draft: 'A1' })
  })
})
