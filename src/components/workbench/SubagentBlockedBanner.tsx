import { ChevronRight, ShieldAlert } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import {
  type ConfirmExtensionUiRequest,
  isInlineSubagentGate,
  useExtensionUiStore,
} from '../../lib/extensionUiStore'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { subagentDisplayName } from '../../lib/subagentDisplay'

export interface SubagentBlockedBannerProps {
  activeRootConversationId: number | null
  subagents: readonly OpenPiSubagentNode[]
  excludeChildConversationId?: number | null
  compact?: boolean
  onOpenSubagent: (childConversationId: number) => void
}

function resolveBlockedLabel(
  gate: ConfirmExtensionUiRequest,
  subagents: readonly OpenPiSubagentNode[]
): string {
  const childId = gate.context?.conversationId
  if (childId !== undefined) {
    const node = subagents.find((entry) => entry.childConversationIds.includes(childId))
    if (node) return subagentDisplayName(node)
  }
  return gate.context?.subagentName ?? (childId !== undefined ? `Subagent #${childId}` : 'Subagent')
}

/**
 * Compact clickable banner in the main conversation whenever one or more subagents
 * of the active root conversation are blocked awaiting confirmation.
 */
export function SubagentBlockedBanner(props: SubagentBlockedBannerProps) {
  const uiStore = useExtensionUiStore()

  const blockedChildren = createMemo(() => {
    const seen = new Set<number>()
    const entries: Array<{ childId: number; gate: ConfirmExtensionUiRequest }> = []
    for (const req of uiStore.queue()) {
      if (!isInlineSubagentGate(req, props.activeRootConversationId)) continue
      const childId = req.context?.conversationId
      if (
        childId === undefined ||
        childId === props.excludeChildConversationId ||
        seen.has(childId)
      )
        continue
      seen.add(childId)
      entries.push({ childId, gate: req })
    }
    return entries
  })

  return (
    <Show when={blockedChildren().length > 0}>
      {(() => {
        const list = () => blockedChildren()
        const first = () => list()[0]
        const count = () => list().length
        const label = () => {
          const item = first()
          return item ? resolveBlockedLabel(item.gate, props.subagents) : ''
        }
        return (
          <div class={`subagent-blocked-banner-wrap${props.compact ? ' is-compact' : ''}`}>
            <button
              type="button"
              class="subagent-blocked-banner"
              onClick={() => {
                const item = first()
                if (item) props.onOpenSubagent(item.childId)
              }}
            >
              <ShieldAlert size={13} class="subagent-blocked-banner-icon" aria-hidden="true" />
              <span class="subagent-blocked-banner-count">
                {count() === 1 ? '1 subagent blocked' : `${count()} subagents blocked`}
              </span>
              <Show when={label()}>
                {(name) => <span class="subagent-blocked-banner-name">{name()}</span>}
              </Show>
              <span class="subagent-blocked-banner-cta">
                Review
                <ChevronRight size={13} aria-hidden="true" />
              </span>
            </button>
          </div>
        )
      })()}
    </Show>
  )
}
