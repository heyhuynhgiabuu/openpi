import {
  Archive,
  Copy,
  FolderOpen,
  GitFork,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Shield,
} from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, Show } from 'solid-js'
import { runtimeCapabilities } from '../lib/daemon/runtimeCapabilities'
import { OPEN_DIALOG_SELECTOR } from '../lib/overlayState'
import { revealInFileManagerLabel } from '../lib/shortcutFormat'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'

export interface TopBarMoreMenuProps {
  sessionName: string
  sessionPath: string | null
  workspacePath: string
  isPinned: boolean
  onRename: () => void
  onTogglePin?: () => void
  onArchive?: () => void
  onForkSession?: () => void
  canFork?: boolean
  onNewSession: () => void
  onNewWorktreeSession?: () => void
}

function deriveSessionId(sessionPath: string | null): string | null {
  if (!sessionPath) return null
  const base = sessionPath.split('/').pop() ?? sessionPath
  return base.endsWith('.jsonl') ? base.slice(0, -6) : base
}

export function TopBarMoreMenu(props: TopBarMoreMenuProps) {
  const [open, setOpen] = createSignal(false)
  let wrapRef: HTMLDivElement | undefined

  const sessionId = createMemo(() => deriveSessionId(props.sessionPath))

  createTrackedEffect(() => {
    if (!open()) return
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef && !wrapRef.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) return
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  const runAndClose = (fn: () => void) => {
    setOpen(false)
    fn()
  }

  const copyText = (text: string) => {
    setOpen(false)
    void navigator.clipboard?.writeText(text).catch(() => undefined)
  }

  return (
    <div class="topbar-more-wrap no-drag" ref={wrapRef}>
      <button
        type="button"
        class={`topbar-icon-btn no-drag${open() ? ' is-active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="More session actions"
        aria-label="More session actions"
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
      >
        <MoreVertical size={15} aria-hidden="true" />
      </button>

      <Show when={open()}>
        <div class="topbar-more-menu" role="menu" aria-label="Session actions">
          <button
            type="button"
            role="menuitem"
            class="topbar-more-item"
            onClick={() => runAndClose(props.onRename)}
          >
            <Pencil size={13} aria-hidden="true" />
            <span>Rename</span>
          </button>

          <Show when={props.sessionPath && props.onTogglePin}>
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              onClick={() => runAndClose(() => props.onTogglePin?.())}
            >
              <Show when={props.isPinned} fallback={<Pin size={13} aria-hidden="true" />}>
                <PinOff size={13} aria-hidden="true" />
              </Show>
              <span>{props.isPinned ? 'Unpin' : 'Pin'}</span>
            </button>
          </Show>

          <Show when={props.sessionPath && props.onArchive}>
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              onClick={() => runAndClose(() => props.onArchive?.())}
            >
              <Archive size={13} aria-hidden="true" />
              <span>Archive</span>
            </button>
          </Show>

          <Show when={props.onForkSession}>
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              disabled={!props.sessionPath || !props.canFork}
              title={
                !props.sessionPath || !props.canFork
                  ? 'Fork is available once the session has messages and is idle'
                  : 'Fork current session'
              }
              onClick={() => runAndClose(() => props.onForkSession?.())}
            >
              <GitFork size={13} aria-hidden="true" />
              <span>Fork Session</span>
            </button>
          </Show>

          <div class="topbar-more-sep" role="separator" />
          <div class="topbar-more-label">Copy</div>

          <button
            type="button"
            role="menuitem"
            class="topbar-more-item"
            onClick={() => copyText(props.sessionName)}
          >
            <Copy size={13} aria-hidden="true" />
            <span>Copy Session Name</span>
          </button>

          <Show when={sessionId()}>
            {(id) => (
              <button
                type="button"
                role="menuitem"
                class="topbar-more-item"
                onClick={() => copyText(id())}
              >
                <Copy size={13} aria-hidden="true" />
                <span>Copy Session ID</span>
              </button>
            )}
          </Show>

          <Show when={props.workspacePath}>
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              onClick={() => copyText(props.workspacePath)}
            >
              <Copy size={13} aria-hidden="true" />
              <span>Copy Workspace Path</span>
            </button>
          </Show>

          <Show
            when={
              runtimeCapabilities().canRevealFile &&
              props.workspacePath &&
              !isRemoteWorkspaceKey(props.workspacePath)
            }
          >
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              onClick={() =>
                runAndClose(
                  () =>
                    void window.openpi.revealFile('.', props.workspacePath).catch(() => undefined)
                )
              }
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>{revealInFileManagerLabel()}</span>
            </button>
          </Show>

          <div class="topbar-more-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            class="topbar-more-item"
            onClick={() => runAndClose(props.onNewSession)}
          >
            <Plus size={13} aria-hidden="true" />
            <span>New Session</span>
          </button>

          <Show when={props.onNewWorktreeSession}>
            {(onWorktree) => (
              <button
                type="button"
                role="menuitem"
                class="topbar-more-item"
                onClick={() => runAndClose(onWorktree())}
              >
                <GitFork size={13} aria-hidden="true" />
                <span>New in Git Worktree</span>
              </button>
            )}
          </Show>

          <Show
            when={
              Boolean(window.openpi?.gondolin) &&
              props.workspacePath &&
              !isRemoteWorkspaceKey(props.workspacePath)
            }
          >
            <button
              type="button"
              role="menuitem"
              class="topbar-more-item"
              onClick={() =>
                runAndClose(
                  () =>
                    void window.openpi
                      .newSession(
                        props.workspacePath,
                        props.onNewWorktreeSession ? 'worktree' : 'local',
                        undefined,
                        'gondolin'
                      )
                      .catch(() => undefined)
                )
              }
            >
              <Shield size={13} aria-hidden="true" />
              <span>
                {props.onNewWorktreeSession ? 'New in Micro-VM (Worktree)' : 'New in Micro-VM'}
              </span>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}
