/**
 * InboxSection — Agent inbox at the top of the sessions list. Shows the
 * conversations that need attention (needs_input / error / unreviewed),
 * sorted by status priority then recency; clicking a row opens that session.
 */
import { createMemo, For, Show } from 'solid-js'
import type { ActivityEntry } from '../../lib/ipc'
import { ACTIVITY_STATUS_RANK, NOTABLE_ACTIVITY_STATUSES } from '../../lib/ipc'
import { formatRelativeTime } from '../../lib/sessionView'

interface Props {
  entries: ActivityEntry[]
  onOpen: (sessionPath: string) => void
}

export function InboxSection(props: Props) {
  const visible = createMemo(() =>
    props.entries
      .filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status))
      .sort(
        (a, b) =>
          ACTIVITY_STATUS_RANK[a.status] - ACTIVITY_STATUS_RANK[b.status] || b.since - a.since
      )
  )
  return (
    <Show when={visible().length > 0}>
      <section class="inbox-section" aria-label="Agent inbox">
        <div class="inbox-heading">Inbox</div>
        <For each={visible()}>
          {(entry) => (
            <button
              type="button"
              class="inbox-row"
              title={entry.reason ?? entry.title}
              onClick={() => props.onOpen(entry.sessionPath)}
            >
              <span class={`inbox-dot inbox-dot-${entry.status}`} aria-hidden="true" />
              <span class="inbox-title">{entry.title}</span>
              <span class="inbox-time">
                {formatRelativeTime(new Date(entry.since).toISOString())}
              </span>
            </button>
          )}
        </For>
      </section>
    </Show>
  )
}
