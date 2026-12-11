import { vi } from 'vitest'
import type {
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  OpenPiConversationEntry,
  OpenPiConversationView,
} from '../../src/lib/ipc'

export function makeEntry(id: number, text: string): OpenPiConversationEntry {
  return { id, kind: 'user', role: 'user', timestamp: 1000 + id, content: [{ type: 'text', text }] }
}

export function makeView(
  id: number,
  entries: OpenPiConversationEntry[] = [],
  extra: Partial<OpenPiConversationView> = {}
): OpenPiConversationView {
  return {
    conversationId: id,
    sessionId: `durable-${id}`,
    sessionName: `Session ${id}`,
    cwd: '/tmp/workspace',
    status: 'idle',
    model: null,
    thinkingLevel: 'medium',
    entries,
    hasMoreBefore: false,
    beforeEntryId: null,
    live: { tools: [], nestedTools: [], compactions: [] },
    queue: { steering: [], followUp: [] },
    subagents: [],
    ...extra,
  }
}

/** Installs a fake `window.openpi` conversation-view bridge for `useConversationView` tests. */
export function installConversationViewBridge() {
  const patchListeners = new Set<(patch: ConversationViewPatch) => void>()
  const subscribeSpy = vi.fn(async () => ({ conversationId: 1, subscribed: true }))
  const unsubscribeSpy = vi.fn(async () => undefined)
  const loadOlderSpy = vi.fn(async (): Promise<ConversationViewLoadOlderResult> => ({
    entries: [],
    hasMoreBefore: false,
    beforeEntryId: null,
  }))
  const globals = globalThis as Record<string, unknown>
  const savedWindow = globals.window
  globals.window = {
    openpi: {
      onConversationViewPatch: (cb: (patch: ConversationViewPatch) => void) => {
        patchListeners.add(cb)
        return () => patchListeners.delete(cb)
      },
      subscribeConversationView: subscribeSpy,
      unsubscribeConversationView: unsubscribeSpy,
      loadOlderConversationEntries: loadOlderSpy,
    },
  }
  return {
    subscribeSpy,
    unsubscribeSpy,
    loadOlderSpy,
    emitPatch: (patch: ConversationViewPatch) => {
      for (const cb of [...patchListeners]) cb(patch)
    },
    restore: () => {
      globals.window = savedWindow
    },
  }
}
