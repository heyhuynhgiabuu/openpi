import { render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearToken, storeToken, storedToken } from '../pwa/api'
import { LiveView } from '../pwa/LiveView'

afterEach(() => {
  clearToken()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('LiveView unauthorized handling', () => {
  it('invokes onUnauthenticated and clears the stored token on 401 from its SSE stream', async () => {
    storeToken('revoked-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ status: 401, ok: false, body: null }))
    )
    const onUnauthenticated = vi.fn()
    const { unmount } = render(() => (
      <LiveView
        controlEnabled={false}
        hasActiveSession={true}
        onUnauthenticated={onUnauthenticated}
      />
    ))
    try {
      flush()
      await vi.waitFor(() => {
        expect(onUnauthenticated).toHaveBeenCalledTimes(1)
      })
      expect(storedToken()).toBeNull()
    } finally {
      unmount()
    }
  })
})
