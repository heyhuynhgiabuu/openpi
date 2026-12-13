/**
 * Homescreen — the Usage / Projects page. Session navigation, search and
 * session actions live in the persistent sidebar, not in this overlay.
 */
import { FolderOpen, Globe } from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import type { SessionListItem, WorkspaceInfo } from '../lib/ipc'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'
import { UsageCard } from './usage/UsageCard'

interface Props {
  /** Index rows are used only as the usage dashboard's refresh revision. */
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  selectedWorkspacePath: string | null
  onOpenWorkspace: () => void
  onOpenSshWorkspace?: () => void
  onSelectWorkspace: (path: string) => void
}

export function Homescreen(props: Props) {
  const usageWorkspaceLabel = createMemo(() => {
    const path = props.selectedWorkspacePath
    if (!path) return 'All projects'
    const name = props.workspaces.find((w) => w.path === path)?.displayName?.trim()
    if (name) return name
    const parts = path.replace(/\/$/, '').split('/')
    return parts[parts.length - 1] || path
  })

  const usageRevision = createMemo(() =>
    props.sessions
      .map(
        (session) =>
          `${session.path}:${session.updatedAt}:${session.inputTokens}:${session.outputTokens}:${session.cacheReadTokens}:${session.cacheWriteTokens}:${session.cost}`
      )
      .join('|')
  )

  return (
    <div class="homescreen">
      <div class="homescreen-shell">
        <div class="homescreen-main">
          <div class="homescreen-left">
            <div class="homescreen-left-header">
              <span class="homescreen-left-heading">Projects</span>
              <div class="flex items-center gap-1">
                <Show when={props.onOpenSshWorkspace}>
                  <button
                    type="button"
                    class="homescreen-left-add"
                    title="Connect SSH workspace"
                    onClick={props.onOpenSshWorkspace}
                  >
                    <Globe size={13} />
                  </button>
                </Show>
                <button
                  type="button"
                  class="homescreen-left-add"
                  title="Open workspace"
                  onClick={props.onOpenWorkspace}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>

            <div class="homescreen-projects">
              <For
                each={props.workspaces}
                fallback={<div class="homescreen-empty-text">No projects</div>}
              >
                {(workspace) => {
                  const isSelected = workspace.path === props.selectedWorkspacePath
                  const isRemote = isRemoteWorkspaceKey(workspace.path)
                  return (
                    <button
                      type="button"
                      class={`homescreen-project${isSelected ? ' is-selected' : ''}`}
                      onClick={() => props.onSelectWorkspace(workspace.path)}
                      title={workspace.path}
                    >
                      <span class="homescreen-project-name">{workspace.displayName}</span>
                      <Show when={isRemote}>
                        <span class="ml-1.5 rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px] opacity-75">
                          SSH
                        </span>
                      </Show>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>

          <div class="homescreen-usage">
            <UsageCard
              workspacePath={props.selectedWorkspacePath}
              workspaceLabel={usageWorkspaceLabel()}
              refreshRevision={usageRevision()}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
