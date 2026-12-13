import { createRoot, flush } from 'solid-js'
import { describe, expect, it } from 'vitest'
import { useHomescreenDelete } from '../src/app/useHomescreenDelete'
import type { useOpenPiSession } from '../src/hooks/useOpenPiSession'

describe('useHomescreenDelete', () => {
  it('uses the row title for a session absent from the workspace-scoped list', () => {
    // SAFETY: useHomescreenDelete reads only session.sessions before the IPC call.
    const session = { sessions: [] } as unknown as ReturnType<typeof useOpenPiSession>
    const created = createRoot((dispose) => ({ hook: useHomescreenDelete(session), dispose }))

    created.hook.requestDeleteSession({ path: 'durable://9', title: 'foreign thread' })
    flush()

    expect(created.hook.pendingDelete()).toEqual({ path: 'durable://9', title: 'foreign thread' })
    created.dispose()
  })
})
