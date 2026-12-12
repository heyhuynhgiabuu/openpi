/**
 * InboxBadgeButton — TopBar entry to the Agent inbox. Shows the count of
 * notable entries (needs_input / error / unreviewed) as a badge; the badge
 * hides at 0. Click opens the Homescreen where the inbox rows live.
 */
import { Show } from 'solid-js'
import { Inbox } from '../lib/icons'

interface Props {
  count: number
  onClick: () => void
}

export function InboxBadgeButton(props: Props) {
  return (
    <button
      type="button"
      class="topbar-icon-btn no-drag inbox-badge-btn"
      title="Agent inbox"
      aria-label="Agent inbox"
      onClick={props.onClick}
    >
      <Inbox size={16} />
      <Show when={props.count > 0}>
        <span class="inbox-badge-count">{props.count > 99 ? '99+' : props.count}</span>
      </Show>
    </button>
  )
}
