import { ChevronRight } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { CustomizationItem, McpBuiltinStatus } from '../../lib/ipc'
import { Badge } from '../common/Badge'
import { ExtensionCard } from './ExtensionCard'
import { McpStatusSection } from './McpStatusSection'
import { WebToolsSection } from './WebToolsSection'

interface ExtensionsPaneProps {
  items: CustomizationItem[]
  mcpStatus?: McpBuiltinStatus
  loading: boolean
  workspaceTrusted?: boolean
  highlightedSectionId?: string | null
  onTrustWorkspace?: () => void
  onError?: (message: string) => void
  onReload?: () => void
}

export function ExtensionsPane(props: ExtensionsPaneProps) {
  return (
    <div class="extension-pane">
      <section class="extension-hero" aria-labelledby="tools-mcp-hero-title">
        <div class="extension-hero-main">
          <p class="extension-kicker">Tools &amp; MCP</p>
          <h2 id="tools-mcp-hero-title">Built-in tools and MCP servers</h2>
          <p>
            Manage global MCP servers in <code>~/.pi/agent/mcp.json</code> alongside built-in
            Codemode and Tool Search. Project-local <code>.pi/mcp.json</code> servers are read-only
            here and require explicit workspace trust before connecting.
          </p>
        </div>
      </section>

      <Show
        when={!props.loading || props.mcpStatus}
        fallback={<div class="extension-empty">Loading Tools &amp; MCP status…</div>}
      >
        <WebToolsSection
          highlighted={props.highlightedSectionId === 'web-tools'}
          onError={props.onError}
        />
        <McpStatusSection
          status={props.mcpStatus}
          onTrustWorkspace={props.onTrustWorkspace}
          onChanged={props.onReload}
          onError={props.onError}
        />
      </Show>

      <Show when={props.items.length > 0}>
        <details class="legacy-extensions-details">
          <summary class="legacy-extensions-summary">
            <span class="legacy-extensions-summary-main">
              <ChevronRight size={13} class="legacy-extensions-chevron" />
              <span>Legacy CLI extensions (not loaded in Durable-native OpenPi)</span>
            </span>
            <Badge>{props.items.length}</Badge>
          </summary>
          <p class="legacy-extensions-note">
            TypeScript CLI extensions in <code>~/.pi/agent/extensions</code> or{' '}
            <code>.pi/extensions</code> are not executed by OpenPi&apos;s durable runtime.
          </p>
          <div class="extension-group-list">
            <For each={props.items}>{(item) => <ExtensionCard item={item} />}</For>
          </div>
        </details>
      </Show>
    </div>
  )
}
