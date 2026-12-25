// @vitest-environment jsdom
import { cleanup, render, screen } from '@solidjs/testing-library'
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionUiOverlay } from '../src/components/ExtensionUiOverlay'
import { MobileInbox } from '../src/components/mobile/MobileInbox'
import { groupMobileInbox } from '../src/components/mobile/mobileInboxGrouping'
import { ConfirmGateDock } from '../src/components/workbench/ConfirmGateDock'
import { useCoreSlashCommands } from '../src/components/workbench/useCoreSlashCommands'
import type { useOpenPiSession } from '../src/hooks/useOpenPiSession'
import {
  type MobileSurface,
  resetExtensionUiStore,
  resolveExtensionOverlayPartition,
} from '../src/lib/extensionUiStore'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { SessionListItem } from '../src/lib/ipc'

const originalOpenPi = Object.getOwnPropertyDescriptor(window, 'openpi')

afterEach(() => {
  cleanup()
  resetExtensionUiStore()
  if (originalOpenPi) Object.defineProperty(window, 'openpi', originalOpenPi)
  else Reflect.deleteProperty(window, 'openpi')
  vi.restoreAllMocks()
})

function makeSession(path: string, title: string): SessionListItem {
  return {
    path,
    id: path,
    cwd: '/repo',
    workspacePath: '/repo',
    workspaceName: 'repo',
    title,
    firstMessage: title,
    parentSessionPath: null,
    lastModel: '',
    active: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    messageCount: 1,
    cost: 0,
    entryCount: 1,
    branchCount: 0,
  }
}

function installGateBridge() {
  let onReq: ((raw: unknown) => void) | undefined
  const resolveExtensionUi = vi.fn(async () => undefined)
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      onExtensionUiRequest: (cb: (raw: unknown) => void) => {
        onReq = cb
        return () => {
          onReq = undefined
        }
      },
      onSessionEvent: () => () => {},
      resolveExtensionUi,
    },
  })
  return {
    push: (req: ExtensionUiRequest) => {
      onReq?.(req)
      flush()
    },
    resolveExtensionUi,
  }
}

describe('MobileShell gate routing partition & Inbox inline approvals', () => {
  it('renders active, subagent, and unloaded confirm gates exactly once across all mobile surfaces', () => {
    const bridge = installGateBridge()
    const [surface, setSurface] = createSignal<MobileSurface>('inbox')
    const sessions = [makeSession('durable://10', 'Main task')]
    const notifications = {
      items: () => [],
      unreadCount: () => 0,
      markRead: async () => {},
      markAllRead: async () => {},
      refresh: async () => {},
    }

    const partition = () =>
      resolveExtensionOverlayPartition({
        isMobile: true,
        mobileSurface: surface(),
        activeRootConversationId: 10,
        sidePanelOpen: true,
        sidePanelExpanded: true, // desktop expanded panel must NOT leak into mobile
      })

    const { container } = render(() => (
      <>
        {surface() === 'inbox' ? (
          <MobileInbox
            appName="Coca"
            sessions={sessions}
            activity={[]}
            notifications={notifications}
            pinnedSessions={new Set()}
            activeSessionPath="durable://10"
            activeStreaming={false}
            activeReviewChangeCount={0}
            onRefresh={async () => {}}
            onOpenSession={() => {}}
            onNewSession={() => {}}
            onTogglePin={() => {}}
            onArchiveSession={() => {}}
            onDeleteSession={() => {}}
            onOpenSettings={() => {}}
          />
        ) : surface() === 'run' ? (
          <ConfirmGateDock activeConversationId={partition().dockedConfirmConversationId} />
        ) : null}
        <ExtensionUiOverlay
          activeRootConversationId={partition().activeRootConversationId}
          dockedConfirmConversationId={partition().dockedConfirmConversationId}
          suppressAllConfirmGates={partition().suppressAllConfirmGates}
        />
      </>
    ))

    const activeGate: ExtensionUiRequest = {
      id: 'gate:1',
      method: 'confirm',
      title: 'Run npm publish',
      message: 'npm publish --dry-run',
      rememberOptions: [{ scope: 'conversation', label: 'Allow for session' }],
      context: { conversationId: 10, rootConversationId: 10, workspaceName: 'repo' },
    }
    const subagentGate: ExtensionUiRequest = {
      id: 'gate:2',
      method: 'confirm',
      title: 'Subagent curl',
      message: 'curl https://example.com',
      context: {
        conversationId: 11,
        rootConversationId: 10,
        subagentName: 'researcher',
        workspaceName: 'repo',
      },
    }
    const unloadedGate: ExtensionUiRequest = {
      id: 'gate:3',
      method: 'confirm',
      title: 'Other workspace git push',
      message: 'git push origin main',
      context: { conversationId: 99, rootConversationId: 99, workspaceName: 'other' },
    }

    bridge.push(activeGate)
    bridge.push(subagentGate)
    bridge.push(unloadedGate)

    // Inbox renders ALL 3 confirm gates inline with full message + scoped actions, and 0 in global modal.
    expect(container.querySelectorAll('[data-mobile-inline-gate]')).toHaveLength(3)
    expect(container.querySelector('.extension-ui-overlay')).toBeNull()
    expect(screen.getByText('npm publish --dry-run')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Allow for session' })).toBeTruthy()
    expect(screen.getByText('git push origin main')).toBeTruthy()

    // On 'run', desktop sidePanelExpanded=true does NOT leak: active gate docks in ConfirmGateDock.
    setSurface('run')
    flush()
    expect(partition().dockedConfirmConversationId).toBe(10)
    expect(container.querySelectorAll('.confirm-dock-card')).toHaveLength(1)
    expect(screen.getByText('npm publish --dry-run')).toBeTruthy()

    // On 'diff' / 'preview', global ExtensionUiOverlay owns confirm gates so none are orphaned.
    setSurface('diff')
    flush()
    expect(partition()).toEqual({
      activeRootConversationId: null,
      dockedConfirmConversationId: null,
      suppressAllConfirmGates: false,
    })
    expect(container.querySelector('.extension-ui-overlay')).not.toBeNull()
  })

  it('groups ask_question prompts and prioritizes Running / Ready to Review / Recent with pinned first', () => {
    const s1 = makeSession('durable://1', 'Running job')
    const s2 = makeSession('durable://2', 'Pinned idle')
    const s3 = makeSession('durable://3', 'Unpinned idle')
    const ask: ExtensionUiRequest = {
      id: 'ask:1',
      method: 'ask_question',
      title: 'Pick target',
      questions: [{ question: 'Which env?', options: ['prod', 'dev'] }],
      context: { conversationId: 1, rootConversationId: 1 },
    }
    const grouped = groupMobileInbox({
      sessions: [s1, s3, s2],
      activity: [
        {
          sessionPath: 'durable://1',
          conversationId: 1,
          title: 'Running job',
          status: 'running',
          since: 1000,
        },
      ],
      notifications: [],
      uiQueue: [ask],
      pinnedSessions: new Set(['durable://2']),
      activeSessionPath: 'durable://1',
      activeStreaming: false,
      activeReviewChangeCount: 0,
    })
    expect(grouped.needsYouQuestions).toHaveLength(1)
    expect(grouped.needsYouQuestions[0]?.targetPath).toBe('durable://1')
    expect(grouped.running.map((i) => i.session.path)).toEqual(['durable://1'])
    expect(grouped.recent.map((i) => i.session.path)).toEqual(['durable://2', 'durable://3'])

    // Unloaded session ask_question still resolves durable://<id> targetPath instead of being orphaned.
    const unloadedAsk: ExtensionUiRequest = {
      id: 'ask:99',
      method: 'ask_question',
      title: 'Desktop question',
      questions: [{ question: 'Proceed?', options: ['Yes'] }],
      context: { conversationId: 99, rootConversationId: 99 },
    }
    const unloaded = groupMobileInbox({
      sessions: [s1],
      activity: [],
      notifications: [],
      uiQueue: [unloadedAsk],
      pinnedSessions: new Set(),
      activeSessionPath: 'durable://1',
      activeStreaming: false,
      activeReviewChangeCount: 0,
    })
    expect(unloaded.needsYouQuestions[0]?.session).toBeNull()
    expect(unloaded.needsYouQuestions[0]?.targetPath).toBe('durable://99')
  })

  it('omits desktop-only /map and /btw commands on mobile and routes /settings and /resume', () => {
    const onOpenSettings = vi.fn()
    const onOpenResumeDialog = vi.fn()
    const fakeSession = { ready: {}, models: [], thinkingLevel: 'off' } as unknown as ReturnType<
      typeof useOpenPiSession
    >
    createRoot((dispose) => {
      const cmds = useCoreSlashCommands(fakeSession, {
        onConnectProvider: () => {},
        onOpenSettings,
        onOpenResumeDialog,
      })()
      const slashes = cmds.map((c) => c.slash)
      expect(slashes).not.toContain('map')
      expect(slashes).not.toContain('btw')
      cmds.find((c) => c.slash === 'settings')?.onSelect('')
      cmds.find((c) => c.slash === 'resume')?.onSelect('')
      dispose()
    })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(onOpenResumeDialog).toHaveBeenCalledTimes(1)
  })
})
