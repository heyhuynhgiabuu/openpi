import { describe, expect, it, vi } from 'vitest'
import { createRoot, createSignal, flush } from 'solid-js'
import { createTopBarDerived } from '../src/app/topBarDerived'

describe('createTopBarDerived — openAndRename', () => {
  it('waits for the session to become active before starting the rename', async () => {
    const [activePath, setActivePath] = createSignal<string | null>('/s/old.jsonl')
    const triggerRename = vi.fn()
    let resolveOpen: (() => void) | undefined
    const openExistingSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOpen = resolve
        })
    )

    const deps = {
      session: {
        models: [],
        gitStats: {},
        openExistingSession,
        createNewSession: vi.fn(),
      },
      memos: {
        activeSessionPath: activePath,
        cwd: () => '/ws/a',
      },
      archive: { pinnedSessions: () => new Set<string>() },
      fileManager: { hiddenModels: () => new Set<string>() },
      gitSyncLabel: () => '',
      triggerRename: () => triggerRename,
    }
    // SAFETY: the fake supplies only the members openAndRename reads; the
    // real types are not constructible in a unit test, hence the double hop.
    const topBar = createRoot(() =>
      createTopBarDerived(deps as unknown as Parameters<typeof createTopBarDerived>[0])
    )

    topBar.openAndRename('/s/new.jsonl')
    expect(openExistingSession).toHaveBeenCalledWith({ path: '/s/new.jsonl' })

    // Open resolves but the session is not active yet — rename must not fire.
    resolveOpen?.()
    await Promise.resolve()
    expect(triggerRename).not.toHaveBeenCalled()

    // Activation lands (async, like a real session-ready round-trip).
    setActivePath('/s/new.jsonl')
    flush()
    await vi.waitFor(() => expect(triggerRename).toHaveBeenCalledTimes(1))
  })

  it('abandons the pending rename when another session takes focus', async () => {
    const [activePath, setActivePath] = createSignal<string | null>('/s/old.jsonl')
    const triggerRename = vi.fn()
    const openExistingSession = vi.fn(async () => undefined)
    const deps = {
      session: {
        models: [],
        gitStats: {},
        openExistingSession,
        createNewSession: vi.fn(),
      },
      memos: {
        activeSessionPath: activePath,
        cwd: () => '/ws/a',
      },
      archive: { pinnedSessions: () => new Set<string>() },
      fileManager: { hiddenModels: () => new Set<string>() },
      gitSyncLabel: () => '',
      triggerRename: () => triggerRename,
    }
    // SAFETY: see the first test — the fake is a partial structural stand-in.
    const topBar = createRoot(() =>
      createTopBarDerived(deps as unknown as Parameters<typeof createTopBarDerived>[0])
    )

    // Open A; it never activates.
    topBar.openAndRename('/s/a.jsonl')
    await vi.waitFor(() => expect(openExistingSession).toHaveBeenCalledTimes(1))

    // The user navigates to B — the pending wait must cancel.
    setActivePath('/s/b.jsonl')
    flush()

    // A activates late: the stale rename must NOT fire.
    setActivePath('/s/a.jsonl')
    flush()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(triggerRename).not.toHaveBeenCalled()
  })

  it('a newer openAndRename cancels the previous wait', async () => {
    const [activePath, setActivePath] = createSignal<string | null>(null)
    const triggerRename = vi.fn()
    const openExistingSession = vi.fn(async () => undefined)
    const deps = {
      session: {
        models: [],
        gitStats: {},
        openExistingSession,
        createNewSession: vi.fn(),
      },
      memos: {
        activeSessionPath: activePath,
        cwd: () => '/ws/a',
      },
      archive: { pinnedSessions: () => new Set<string>() },
      fileManager: { hiddenModels: () => new Set<string>() },
      gitSyncLabel: () => '',
      triggerRename: () => triggerRename,
    }
    // SAFETY: see the first test — the fake is a partial structural stand-in.
    const topBar = createRoot(() =>
      createTopBarDerived(deps as unknown as Parameters<typeof createTopBarDerived>[0])
    )

    topBar.openAndRename('/s/a.jsonl')
    await vi.waitFor(() => expect(openExistingSession).toHaveBeenCalledTimes(1))
    topBar.openAndRename('/s/b.jsonl')
    await vi.waitFor(() => expect(openExistingSession).toHaveBeenCalledTimes(2))

    // B activates — only B's rename fires; A's superseded wait stays dead.
    setActivePath('/s/b.jsonl')
    flush()
    await vi.waitFor(() => expect(triggerRename).toHaveBeenCalledTimes(1))

    // Navigating back to A afterwards must not fire a second rename.
    setActivePath('/s/a.jsonl')
    flush()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(triggerRename).toHaveBeenCalledTimes(1)
  })
})
