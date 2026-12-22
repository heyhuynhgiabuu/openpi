import { Plus, RotateCcw, X } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type {
  BuiltinToolStatus,
  McpBuiltinStatus,
  McpExposure,
  McpServerStatus,
} from '../../lib/ipc'
import { Button } from '../ui/button'
import { McpServerForm } from './McpServerForm'
import { McpServerRow } from './McpServerRow'
import { McpStdioConfirmDialog, type McpStdioConfirmTarget } from './McpStdioConfirmDialog'

interface McpStatusSectionProps {
  status?: McpBuiltinStatus
  onTrustWorkspace?: () => void
  onChanged?: () => void
  onError?: (message: string) => void
}

const BUILTIN_LABELS: Record<BuiltinToolStatus['id'], string> = {
  mcp: 'MCP',
  codemode: 'Codemode',
  'tool-search': 'Tool Search',
}

function builtinStateLabel(item: BuiltinToolStatus): string {
  if (!item.enabled) return 'Disabled'
  return item.activeByDefault ? 'Active' : 'Standby'
}

export function McpStatusSection(props: McpStatusSectionProps) {
  const [adding, setAdding] = createSignal(false)
  const [busyName, setBusyName] = createSignal<string | null>(null)
  const [confirmRemove, setConfirmRemove] = createSignal<string | null>(null)
  const [reloading, setReloading] = createSignal(false)
  const [pendingUpdate, setPendingUpdate] = createSignal<{
    server: McpServerStatus
    patch: { enabled?: boolean; exposure?: McpExposure }
    target: McpStdioConfirmTarget
  } | null>(null)
  const addButtonVariant = createMemo(() => (adding() ? 'secondary' : 'default'))

  const handleReload = async () => {
    setReloading(true)
    try {
      const result = await window.openpi.reloadMcp()
      if (!result.ok && result.error) props.onError?.(result.error)
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'Failed to reload MCP servers.')
    } finally {
      setReloading(false)
    }
  }

  const commitUpdate = async (
    server: McpServerStatus,
    patch: { enabled?: boolean; exposure?: McpExposure }
  ) => {
    setBusyName(server.name)
    try {
      const result = await window.openpi.updateMcpServer({ name: server.name, ...patch })
      if (!result.ok) {
        if (result.error) props.onError?.(result.error)
        return
      }
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'Failed to update MCP server.')
    } finally {
      setBusyName(null)
      setPendingUpdate(null)
    }
  }

  const handleUpdate = async (
    server: McpServerStatus,
    patch: { enabled?: boolean; exposure?: McpExposure }
  ) => {
    const activatesStdio =
      runtimeCapabilities().isWebMode &&
      server.transport === 'stdio' &&
      ((!server.enabled &&
        patch.enabled === true &&
        (patch.exposure ?? server.exposure) !== 'hidden') ||
        (server.enabled &&
          server.exposure === 'hidden' &&
          patch.exposure !== undefined &&
          patch.exposure !== 'hidden'))
    if (activatesStdio) {
      setBusyName(server.name)
      try {
        const info = await window.openpi.getMcpStdioConfirmInfo?.({ name: server.name })
        if (!info) {
          props.onError?.('Unable to verify local MCP server command before enabling.')
          return
        }
        setPendingUpdate({
          server,
          patch,
          target: {
            title: 'Enable local MCP server',
            name: info.name,
            command: info.command,
            cwd: info.cwd,
            actionNote:
              'This will start the local process configured in ~/.pi/agent/mcp.json on the daemon host across restarts.',
          },
        })
      } catch (err) {
        props.onError?.(
          err instanceof Error
            ? err.message
            : 'Unable to verify local MCP server command before enabling.'
        )
      } finally {
        setBusyName(null)
      }
      return
    }
    await commitUpdate(server, patch)
  }

  const handleRemove = async (name: string) => {
    setBusyName(name)
    try {
      const result = await window.openpi.removeMcpServer({ name })
      if (!result.ok) {
        if (result.error) props.onError?.(result.error)
        return
      }
      setConfirmRemove(null)
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'Failed to remove MCP server.')
    } finally {
      setBusyName(null)
    }
  }

  return (
    <Show when={props.status}>
      {(status) => (
        <div class="mcp-sections-stack">
          <div class="mcp-builtins-grid" aria-label="Built-in runtime capabilities">
            <For each={status().builtins}>
              {(item) => (
                <div class="mcp-builtin-card">
                  <div class="mcp-builtin-head">
                    <span class="mcp-builtin-title">
                      <span
                        class={`mcp-status-dot ${item.enabled ? 'is-active' : 'is-disabled'}`}
                        aria-hidden="true"
                      />
                      {BUILTIN_LABELS[item.id]}
                    </span>
                    <span class={`mcp-pill ${item.enabled ? 'mcp-pill-success' : ''}`}>
                      {builtinStateLabel(item)}
                    </span>
                  </div>
                  <p class="mcp-builtin-note">{item.note}</p>
                </div>
              )}
            </For>
          </div>

          <section class="osp-section" aria-label="MCP servers">
            <div class="osp-section-head mcp-section-head">
              <div class="mcp-section-title">
                <span>MCP Servers</span>
                <span class="mcp-count-pill">{status().servers.length}</span>
              </div>
              <div class="mcp-section-actions">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleReload()}
                  disabled={reloading()}
                >
                  <RotateCcw size={12} />
                  <span>{reloading() ? 'Reloading…' : 'Reload'}</span>
                </Button>
                <Button
                  type="button"
                  variant={addButtonVariant()}
                  size="sm"
                  onClick={() => setAdding((open) => !open)}
                >
                  <Show when={adding()} fallback={<Plus size={13} />}>
                    <X size={13} />
                  </Show>
                  <span>{adding() ? 'Close' : 'Add server'}</span>
                </Button>
              </div>
            </div>

            <Show when={adding()}>
              <McpServerForm
                onSaved={() => {
                  setAdding(false)
                  props.onChanged?.()
                }}
                onCancel={() => setAdding(false)}
              />
            </Show>

            <Show
              when={status().servers.length > 0}
              fallback={
                <div class="osp-row">
                  <div class="osp-row-left">
                    <div class="osp-row-name">No MCP servers configured</div>
                    <div class="osp-row-desc">
                      Click <strong>Add server</strong> to save a global server in{' '}
                      <code>~/.pi/agent/mcp.json</code>, or configure <code>.pi/mcp.json</code> in a
                      trusted workspace.
                    </div>
                  </div>
                </div>
              }
            >
              <For each={status().servers}>
                {(server) => (
                  <McpServerRow
                    server={server}
                    busy={busyName() === server.name}
                    confirmingRemove={confirmRemove() === server.name}
                    onUpdate={(patch) => void handleUpdate(server, patch)}
                    onRequestRemove={() => setConfirmRemove(server.name)}
                    onConfirmRemove={() => void handleRemove(server.name)}
                    onCancelRemove={() => setConfirmRemove(null)}
                    onTrustWorkspace={props.onTrustWorkspace}
                    onChanged={props.onChanged}
                    onError={props.onError}
                  />
                )}
              </For>
            </Show>

            <Show when={status().errors.length > 0}>
              <div class="mcp-errors-list" role="alert">
                <For each={status().errors}>
                  {(message) => <div class="mcp-error-item">{message}</div>}
                </For>
              </div>
            </Show>
          </section>
          <McpStdioConfirmDialog
            target={pendingUpdate()?.target ?? null}
            busy={busyName() !== null}
            onCancel={() => setPendingUpdate(null)}
            onConfirm={() => {
              const pending = pendingUpdate()
              if (pending) void commitUpdate(pending.server, pending.patch)
            }}
          />
        </div>
      )}
    </Show>
  )
}
