import { ChevronDown, ChevronUp, Clock, Pencil, X, Zap } from '@/lib/icons'
import { type Component, createMemo, createSignal, For, Show } from 'solid-js'
import type { OpenPiQueuedItem } from '../../lib/ipc'
import { truncate } from './helpers'

interface QueueListProps {
  steeringQueue: string[]
  followUpQueue: string[]
  queuedItems?: OpenPiQueuedItem[]
  onWithdrawQueued?: (item: OpenPiQueuedItem) => Promise<unknown>
  onDeleteQueued?: (item: OpenPiQueuedItem) => Promise<unknown>
}

interface QueueRow {
  key: string
  mode: 'steer' | 'followUp'
  text: string
  item?: OpenPiQueuedItem
}

export const QueueList: Component<QueueListProps> = (props) => {
  const [expanded, setExpanded] = createSignal(true)
  const [pendingIds, setPendingIds] = createSignal<Set<number>>(new Set())

  const rows = createMemo<QueueRow[]>(() => {
    const structured = props.queuedItems
    if (structured && structured.length > 0) {
      const steerRows = structured
        .filter((item) => item.mode === 'steer')
        .map((item) => ({ key: `id:${item.id}`, mode: item.mode, text: item.text, item }))
      const followUpRows = structured
        .filter((item) => item.mode === 'followUp')
        .map((item) => ({ key: `id:${item.id}`, mode: item.mode, text: item.text, item }))
      return [...steerRows, ...followUpRows]
    }
    return [
      ...props.steeringQueue.map((text, index) => ({
        key: `steer:${index}`,
        mode: 'steer' as const,
        text,
      })),
      ...props.followUpQueue.map((text, index) => ({
        key: `followUp:${index}`,
        mode: 'followUp' as const,
        text,
      })),
    ]
  })

  const totalCount = createMemo(() => rows().length)
  const hasQueue = createMemo(() => totalCount() > 0)
  const hasSteering = createMemo(() => rows().some((row) => row.mode === 'steer'))
  const subtitle = createMemo(() =>
    hasSteering() ? 'Interrupts after current tool calls' : 'Sends after agent finishes working'
  )

  const runAction = async (
    item: OpenPiQueuedItem,
    handler: ((target: OpenPiQueuedItem) => Promise<unknown>) | undefined
  ) => {
    if (!handler || pendingIds().has(item.id)) return
    setPendingIds((prev) => new Set([...prev, item.id]))
    try {
      await handler(item)
    } finally {
      setPendingIds((prev) => {
        if (!prev.has(item.id)) return prev
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }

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
            <For each={rows()} keyed={(row) => row.key}>
              {(row) => {
                const isSteer = () => row().mode === 'steer'
                const item = () => row().item
                const isPending = () => {
                  const current = item()
                  return current ? pendingIds().has(current.id) : false
                }
                const canWithdraw = () => Boolean(item()?.draftText && props.onWithdrawQueued)
                const canDelete = () => Boolean(item() && props.onDeleteQueued)
                const withdrawTitle = () =>
                  item()?.hasImages
                    ? 'Withdraw text to composer (attached image will not be restored)'
                    : 'Withdraw to composer to edit'
                return (
                  <div class="pq-row">
                    <span
                      class={`pq-badge ${isSteer() ? 'pq-badge--steer' : 'pq-badge--followup'}`}
                      title={
                        isSteer()
                          ? 'Interrupt — injected after current tool calls'
                          : 'Queue — delivered when agent fully stops'
                      }
                    >
                      {isSteer() ? <Zap size={10} /> : <Clock size={10} />}
                    </span>
                    <span class="pq-text" title={row().text}>
                      {truncate(row().text, 84)}
                    </span>
                    <Show when={canWithdraw() || canDelete()}>
                      <span class="pq-actions">
                        <Show when={canWithdraw()}>
                          <button
                            type="button"
                            class="pq-action"
                            aria-label="Edit queued message"
                            title={withdrawTitle()}
                            disabled={isPending()}
                            onClick={() => {
                              const current = item()
                              if (current) void runAction(current, props.onWithdrawQueued)
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                        </Show>
                        <Show when={canDelete()}>
                          <button
                            type="button"
                            class="pq-action pq-action--danger"
                            aria-label="Remove queued message"
                            title="Remove from queue"
                            disabled={isPending()}
                            onClick={() => {
                              const current = item()
                              if (current) void runAction(current, props.onDeleteQueued)
                            }}
                          >
                            <X size={12} />
                          </button>
                        </Show>
                      </span>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}
