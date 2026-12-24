// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCocaArtifactExtension } from '../server/pi/durable/artifacts'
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
    await waitFor(() => expect(getCalls).toBe(2))
    fireEvent.load(frame)
    expect(posted.at(-1)?.state).toEqual({ saved: 'draft' })

    failSave = false
    fireEvent.click(getByLabelText('Reload artifact'))
    await waitFor(() => expect(saveCalls).toBe(2))
    await waitFor(() => expect(getCalls).toBe(3))
    fireEvent.load(frame)
    expect(posted.at(-1)?.state).toEqual({ saved: 'old' })
    expect(queryByText('429 rate limited')).toBeNull()
  })
})
