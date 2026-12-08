/**
 * Legacy file-backed task tray.
 * Current pi-task state comes from JSON history and sub-session JSONL.
 */

import { CheckCircle2, Circle, CircleAlert, Loader2, Square, X } from '@/lib/icons'
import type { JSX } from '@solidjs/web'
import { createTrackedEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { SubagentArtifact, TodoListFile } from '../lib/ipc'

interface SubagentFileWidgetProps {
  artifacts: SubagentArtifact[]
  onDismiss?: () => void
}

const STATUS_ICON: Record<SubagentArtifact['status'], () => JSX.Element> = {
  running: () => <Loader2 size={14} class="animate-spin" />,
  completed: () => <CheckCircle2 size={14} />,
  failed: () => <CircleAlert size={14} />,
}

const STATUS_COLOR: Record<SubagentArtifact['status'], string> = {
  running: 'var(--color-accent)',
  completed: 'var(--color-success)',
  failed: 'var(--color-danger)',
}

export function SubagentFileWidget(props: SubagentFileWidgetProps) {
  const [expandedIds, setExpandedIds] = createSignal<Set<string>>(new Set())
  const [dismissed, setDismissed] = createSignal(false)
  let lastRunningKey = ''

  createTrackedEffect(() => {
    const key = props.artifacts
      .filter((a) => a.status === 'running')
      .map((a) => a.id)
      .join('|')
    if (key && key !== lastRunningKey) {
      setDismissed(false)
    }
    lastRunningKey = key
  })

  const visible = createMemo(() => {
    if (dismissed()) return []
    return props.artifacts.filter((a) => a.status === 'running')
  })

  const toggle = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleDismiss = () => {
    setDismissed(true)
    // Do not clear tracker state — watcher will keep repopulating
  }

  return (
    <Show when={visible().length > 0}>
      <section class="subagent-file-widget" aria-label="Pi-task delegations">
        <header class="subagent-file-widget__header">
          <span class="subagent-file-widget__title">Tasks</span>
          <button
            type="button"
            class="subagent-file-widget__dismiss"
            aria-label="Dismiss task list"
            onClick={handleDismiss}
          >
            <X size={12} />
          </button>
        </header>
        <ul class="subagent-file-widget__list">
          <For each={visible()}>
            {(artifact) => (
              <li class="subagent-file-widget__item">
                <button
                  type="button"
                  class="subagent-file-widget__row"
                  onClick={() => toggle(artifact.id)}
                  aria-expanded={expandedIds().has(artifact.id) ? 'true' : 'false'}
                >
                  <span
                    class="subagent-file-widget__icon"
                    style={{ color: STATUS_COLOR[artifact.status] }}
                  >
                    {STATUS_ICON[artifact.status]()}
                  </span>
                  <span class="subagent-file-widget__agent">{artifact.agent}</span>
                  <span class="subagent-file-widget__prompt">{artifact.prompt}</span>
                </button>
                <Show when={expandedIds().has(artifact.id) && artifact.result}>
                  <pre class="subagent-file-widget__result">{artifact.result}</pre>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  )
}

/**
 * SubagentFileTray — bottom-tray variant that also surfaces completed
 * and failed tasks. Used in the conversation workspace alongside
 * <SubagentFileWidget> when the user wants to see finished work.
 */
interface SubagentFileTrayProps {
  artifacts: SubagentArtifact[]
}

interface TodoListTrayProps {
  todoFiles: TodoListFile[]
}

export function SubagentFileTray(props: SubagentFileTrayProps) {
  const items = createMemo(() => props.artifacts.slice(0, 5))
  return (
    <Show when={items().length > 0}>
      <div class="subagent-file-tray" role="status" aria-label="Recent sub-agent activity">
        <For each={items()}>
          {(a) => (
            <span
              class="subagent-file-tray__chip"
              style={{ color: STATUS_COLOR[a.status] }}
              title={`${a.agent}: ${a.prompt}`}
            >
              {STATUS_ICON[a.status]()}
              {a.agent}
            </span>
          )}
        </For>
      </div>
    </Show>
  )
}

export function TodoListTray(props: TodoListTrayProps) {
  const activeFile = createMemo(() =>
    props.todoFiles.find((file) => file.items.some((item) => !item.checked))
  )
  const openItems = createMemo(() => activeFile()?.items.filter((item) => !item.checked) ?? [])

  return (
    <Show when={activeFile()}>
      {(file) => (
        <section class="todo-list-tray" aria-label="Active TODOs">
          <div class="todo-list-tray__title">
            Active TODOs ({file().openCount} open, source: {file().source})
          </div>
          <div class="todo-list-tray__source">
            <ul class="todo-list-tray__items">
              <For each={openItems()}>
                {(item) => (
                  <li class="todo-list-tray__item">
                    <Square size={13} />
                    <span>{item.text}</span>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </section>
      )}
    </Show>
  )
}

// Re-export Circle for the empty state (used by the renderer when no
// artifacts are present and we want a neutral placeholder).
export { Circle }
