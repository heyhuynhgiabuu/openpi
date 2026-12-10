import { ChevronDown, ChevronUp, Clock, Zap } from '@/lib/icons'
import { type Component, createMemo, createSignal, For, Show } from 'solid-js'
import { truncate } from './helpers'

interface QueueListProps {
  steeringQueue: string[]
  followUpQueue: string[]
}

export const QueueList: Component<QueueListProps> = (props) => {
  const [expanded, setExpanded] = createSignal(true)
  const totalCount = createMemo(() => props.steeringQueue.length + props.followUpQueue.length)
  const hasQueue = createMemo(() => totalCount() > 0)
  const subtitle = createMemo(() =>
    props.steeringQueue.length > 0
      ? 'Interrupts after current tool calls'
      : 'Sends after agent finishes working'
  )

  return (
    <Show when={hasQueue()}>
      <div class="pending-queue">
        <button
          type="button"
          class="pending-queue-header"
          aria-expanded={expanded() ? 'true' : 'false'}
          onClick={() => setExpanded((v) => !v)}
        >
          <span class="pending-queue-title-group">
            <span class="pending-queue-title">Queued Messages</span>
            <span class="pending-queue-badge">{totalCount()}</span>
            <span class="pending-queue-subtitle">{subtitle()}</span>
          </span>
          <span class="pending-queue-chevron" aria-hidden="true">
            {expanded() ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </span>
        </button>

        <Show when={expanded()}>
          <div class="pending-queue-body">
            <For each={props.steeringQueue}>
              {(item) => (
                <div class="pq-row">
                  <span
                    class="pq-badge pq-badge--steer"
                    title="Interrupt — injected after current tool calls"
                  >
                    <Zap size={10} />
                  </span>
                  <span class="pq-text" title={item}>
                    {truncate(item, 84)}
                  </span>
                </div>
              )}
            </For>
            <For each={props.followUpQueue}>
              {(item) => (
                <div class="pq-row">
                  <span
                    class="pq-badge pq-badge--followup"
                    title="Queue — delivered when agent fully stops"
                  >
                    <Clock size={10} />
                  </span>
                  <span class="pq-text" title={item}>
                    {truncate(item, 84)}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}
