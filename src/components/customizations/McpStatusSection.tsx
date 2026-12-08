import { For, Show } from 'solid-js'
import type { BuiltinToolStatus, McpBuiltinStatus } from '../../lib/ipc'

interface McpStatusSectionProps {
  status?: McpBuiltinStatus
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
  return (
    <Show when={props.status}>
      {(status) => (
        <section class="osp-section" aria-label="Built-in tools and MCP servers">
          <div class="osp-section-head">Built-in tools &amp; MCP</div>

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
                    None configured. Add servers in <code>~/.pi/agent/mcp.json</code> or{' '}
                    <code>.pi/mcp.json</code> (requires workspace trust).
                  </div>
                </div>
              </div>
            }
          >
            <For each={status().servers}>
              {(server) => (
                <div class="osp-row">
                  <div class="osp-row-left">
                    <div class="osp-row-name">
                      {server.name}
                      <Show when={server.command}>
                        <span class="osp-row-desc"> · {server.command}</span>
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
                  <div class="osp-row-right">
                    <span class="extension-filter-count">
                      {server.blockedByTrust
                        ? 'Untrusted'
                        : !server.enabled
                          ? 'Disabled'
                          : server.scope}
                    </span>
                  </div>
                </div>
              )}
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
