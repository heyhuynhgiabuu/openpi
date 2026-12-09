import { createSignal, For, onCleanup, Show } from 'solid-js'
import type { TrackedTask } from '../lib/extensionTrackers'
import type { OpenPiSubagentNode } from '../lib/ipc'
import { formatTaskDurationMs } from '../lib/taskToolHelpers'

export interface SubagentWidgetProps {
  tasks: TrackedTask[]
  subagents?: OpenPiSubagentNode[]
  onOpenSubagent?: (childConversationId: number) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
}

/**
 * Live tasks / native durable subagents tray:
 * - Compact single line per active task or durable subagent
 * - Shows mode (`foreground`/`background`), name/preset, status, elapsed time, and Open/Stop actions
 */
export function SubagentWidget(props: SubagentWidgetProps) {
  const activeTasks = () =>
    props.tasks.filter((t) => t.status === 'running' || t.status === 'queued')
  const activeSubagents = () =>
    (props.subagents ?? []).filter(
      (node) => !node.abortRequested && node.childConversationIds.length > 0
    )
  const totalCount = () => activeTasks().length + activeSubagents().length

  const [now, setNow] = createSignal(Date.now())
  const [stoppingId, setStoppingId] = createSignal<number | null>(null)
  const [stopError, setStopError] = createSignal<string | null>(null)
  const tick = setInterval(() => setNow(Date.now()), 1_000)
  onCleanup(() => clearInterval(tick))

  const handleStop = async (node: OpenPiSubagentNode) => {
    const childId = node.childConversationIds[0]
    if (!props.onStopSubagent || (node.name === undefined && childId === undefined)) return
    const label = node.name ?? `#${childId ?? node.taskId}`
    if (!window.confirm(`Stop background subagent "${label}"?`)) return
    setStoppingId(node.taskId)
    setStopError(null)
    try {
      await props.onStopSubagent(
        childId !== undefined ? { childConversationId: childId } : { name: node.name }
      )
    } catch (err) {
      setStopError(err instanceof Error ? err.message : String(err))
    } finally {
      setStoppingId(null)
    }
  }

  return (
    <Show when={totalCount() > 0}>
      <div data-component="subagent-widget" data-pending>
        <div data-slot="subagent-header">
          <span data-slot="subagent-title">Subagents</span>
          <span data-slot="subagent-count">{totalCount()}</span>
        </div>

        <Show when={stopError()}>{(msg) => <div class="task-tool-notice">{msg()}</div>}</Show>

        <div data-slot="subagent-list">
          <For each={activeSubagents()}>
            {(node) => {
              const childId = () => node.childConversationIds[0]
              const displayStatus = () => node.childStatus ?? node.status
              const label = () =>
                node.name ?? node.preset ?? node.kind.replace('openpi.subagent.', '')
              return (
                <div
                  data-slot="subagent-item"
                  data-status={displayStatus()}
                  data-bg={node.background || undefined}
                >
                  <span data-slot="subagent-item-mode" data-bg={node.background || undefined}>
                    {node.background ? 'background' : 'foreground'}
                  </span>

                  <span data-slot="subagent-item-agent">{label()}</span>

                  <Show when={node.preset && node.name}>
                    <span data-slot="subagent-item-sep">·</span>
                    <span data-slot="subagent-item-desc">{node.preset}</span>
                  </Show>

                  <span data-slot="subagent-item-sep">·</span>
                  <span data-slot="subagent-item-id">{displayStatus()}</span>

                  <Show when={node.startedAt !== undefined}>
                    <span data-slot="subagent-item-elapsed">
                      {formatTaskDurationMs(Math.max(0, now() - (node.startedAt ?? now())))}
                    </span>
                  </Show>

                  <Show when={childId() !== undefined && props.onOpenSubagent}>
                    <button
                      type="button"
                      class="task-tool-open"
                      onClick={() => {
                        const id = childId()
                        if (id !== undefined) props.onOpenSubagent?.(id)
                      }}
                    >
                      Open ›
                    </button>
                  </Show>

                  <Show when={node.background && props.onStopSubagent}>
                    <button
                      type="button"
                      class="task-tool-cancel"
                      disabled={stoppingId() === node.taskId}
                      onClick={() => void handleStop(node)}
                    >
                      {stoppingId() === node.taskId ? 'Stopping…' : 'Stop'}
                    </button>
                  </Show>
                </div>
              )
            }}
          </For>

          <For each={activeTasks()}>
            {(task) => (
              <div
                data-slot="subagent-item"
                data-status={task.status}
                data-bg={task.background || undefined}
              >
                <Show
                  when={task.background}
                  fallback={<span data-slot="subagent-item-mode">foreground</span>}
                >
                  <span data-slot="subagent-item-mode" data-bg>
                    background
                  </span>
                </Show>

                <span data-slot="subagent-item-agent">{task.agentType}</span>

                <span data-slot="subagent-item-elapsed">
                  {formatTaskDurationMs(now() - task.startedAt)}
                </span>

                <Show when={task.description}>
                  <span data-slot="subagent-item-sep">·</span>
                  <span data-slot="subagent-item-desc" title={task.description}>
                    {task.description}
                  </span>
                </Show>

                <Show when={task.taskId}>
                  <span data-slot="subagent-item-id">{task.taskId}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}
