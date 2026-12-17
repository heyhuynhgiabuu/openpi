import { createSignal, For, Show } from 'solid-js'
import type {
  BuiltinToolStatus,
  McpBuiltinStatus,
  McpExposure,
  McpServerStatus,
} from '../../lib/ipc'
import { McpOAuthControls } from './McpOAuthControls'
import { McpServerForm } from './McpServerForm'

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

  const handleUpdate = async (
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
    }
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
        <section class="osp-section" aria-label="Built-in tools and MCP servers">
          <div class="osp-section-head mcp-section-head">
            <span>Built-in tools &amp; MCP</span>
            <div class="mcp-section-actions">
              <button
                type="button"
                class="osp-btn"
                onClick={() => void handleReload()}
                disabled={reloading()}
              >
                {reloading() ? 'Reloading…' : 'Reload'}
              </button>
              <button
                type="button"
                class="osp-btn osp-btn-primary"
                onClick={() => setAdding((open) => !open)}
              >
                {adding() ? 'Close' : '+ Add server'}
              </button>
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

          <For each={status().builtins}>
            {(item) => (
              <div class="osp-row">
                <div class="osp-row-left">
                  <div class="osp-row-name">{BUILTIN_LABELS[item.id]}</div>
                  <div class="osp-row-desc">{item.note}</div>
                </div>
                <div class="osp-row-right">
                  <span class="extension-filter-count">{builtinStateLabel(item)}</span>
                </div>
              </div>
            )}
          </For>

          <Show
            when={status().servers.length > 0}
            fallback={
              <div class="osp-row">
                <div class="osp-row-left">
                  <div class="osp-row-name">Configured MCP servers</div>
                  <div class="osp-row-desc">
                    None configured. Click <strong>+ Add server</strong> to add a global server in{' '}
                    <code>~/.pi/agent/mcp.json</code>, or configure <code>.pi/mcp.json</code> in a
                    trusted workspace.
                  </div>
                </div>
              </div>
            }
          >
            <For each={status().servers}>
              {(server) => {
                const isBusy = () => busyName() === server.name
                const isConfirming = () => confirmRemove() === server.name
                return (
                  <div class="osp-row">
                    <div class="osp-row-left">
                      <div class="osp-row-name">
                        {server.name}
                        <Show when={server.command}>
                          <span class="osp-row-desc"> · {server.command}</span>
                        </Show>
                        <Show when={server.origin}>
                          <span class="osp-row-desc"> · {server.origin}</span>
                        </Show>
                      </div>
                      <div class="osp-row-desc">
                        {server.scope} · {server.transport} · exposure: {server.exposure}
                        <Show when={!server.enabled}> · disabled</Show>
                        <Show when={server.blockedByTrust}>
                          {' '}
                          · blocked until workspace is trusted
                        </Show>
                      </div>
                    </div>
                    <div class="osp-row-right mcp-server-controls">
                      <McpOAuthControls
                        server={server}
                        disabled={isBusy()}
                        onChanged={props.onChanged}
                        onError={props.onError}
                      />
                      <Show
                        when={server.scope === 'global'}
                        fallback={
                          <>
                            <span class="extension-filter-count">
                              {server.blockedByTrust
                                ? 'Untrusted'
                                : !server.enabled
                                  ? 'Disabled'
                                  : 'Project'}
                            </span>
                            <Show when={server.blockedByTrust && props.onTrustWorkspace}>
                              <button
                                type="button"
                                class="osp-btn"
                                onClick={() => props.onTrustWorkspace?.()}
                              >
                                Trust workspace
                              </button>
                            </Show>
                          </>
                        }
                      >
                        <select
                          class="mcp-exposure-select"
                          aria-label={`Exposure for ${server.name}`}
                          value={server.exposure}
                          disabled={isBusy()}
                          onChange={(e) =>
                            void handleUpdate(server, {
                              exposure: e.currentTarget.value as McpExposure,
                            })
                          }
                        >
                          <option value="codemode">codemode</option>
                          <option value="deferred">deferred</option>
                          <option value="direct">direct</option>
                          <option value="hidden">hidden</option>
                        </select>
                        <button
                          type="button"
                          class="osp-btn"
                          disabled={isBusy()}
                          onClick={() => void handleUpdate(server, { enabled: !server.enabled })}
                        >
                          {server.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <Show
                          when={isConfirming()}
                          fallback={
                            <button
                              type="button"
                              class="osp-btn"
                              disabled={isBusy()}
                              onClick={() => setConfirmRemove(server.name)}
                            >
                              Remove
                            </button>
                          }
                        >
                          <button
                            type="button"
                            class="osp-btn osp-btn-danger"
                            disabled={isBusy()}
                            onClick={() => void handleRemove(server.name)}
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            class="osp-btn"
                            disabled={isBusy()}
                            onClick={() => setConfirmRemove(null)}
                          >
                            Cancel
                          </button>
                        </Show>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </Show>

          <Show when={status().errors.length > 0}>
            <For each={status().errors}>
              {(message) => (
                <div class="osp-row">
                  <div class="osp-row-left">
                    <div class="osp-row-desc">{message}</div>
                  </div>
                </div>
              )}
            </For>
          </Show>
        </section>
      )}
    </Show>
  )
}
