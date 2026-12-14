import { CheckCircle2, CircleDashed, CircleDot, Loader2 } from '@/lib/icons'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import type { TodoListFile } from '../../lib/ipc'

export interface OverviewTodosProps {
  todoFiles?: TodoListFile[]
  /** Only a running agent is actively working through the current item. */
  isStreaming?: boolean
  onOpenFile?: (relPath: string) => void
}

type TodoState = 'done' | 'doing' | 'todo'

const TODO_PAGE_SIZE = 4

const STATE_LABEL: Record<TodoState, string> = {
  done: 'Completed',
  doing: 'In progress',
  todo: 'Pending',
}

function stateAt(items: TodoListFile['items'], index: number): TodoState {
  if (items[index]?.checked) return 'done'
  return index === items.findIndex((item) => !item.checked) ? 'doing' : 'todo'
}

interface TodoEntry {
  item: TodoListFile['items'][number]
  index: number
}

function visibleTodoItems(items: TodoListFile['items'], expanded: boolean): TodoEntry[] {
  if (expanded || items.length <= TODO_PAGE_SIZE) {
    return items.map((item, index) => ({ item, index }))
  }

  const firstOpenIndex = items.findIndex((item) => !item.checked)
  let start = Math.max(0, firstOpenIndex)
  const end = Math.min(items.length, start + TODO_PAGE_SIZE)
  start = Math.max(0, end - TODO_PAGE_SIZE)
  return items.slice(start, end).map((item, offset) => ({ item, index: start + offset }))
}

export function OverviewTodos(props: OverviewTodosProps) {
  const [expandedFiles, setExpandedFiles] = createSignal<Record<string, boolean>>({})
  const activeFiles = createMemo(() =>
    (props.todoFiles ?? []).filter((file) => file.items.some((item) => !item.checked))
  )
  const totals = createMemo(() => {
    let done = 0
    let total = 0
    for (const file of activeFiles()) {
      total += file.items.length
      done += file.items.filter((item) => item.checked).length
    }
    return { done, total }
  })

  return (
    <Show when={activeFiles().length > 0}>
      <section class="rp-overview-section rp-overview-todos" aria-label="TODOs">
        <div class="rp-overview-section-header">
          <span>TODOs</span>
          <span class="rp-overview-count">
            {totals().done}/{totals().total} done
          </span>
        </div>

        <For each={activeFiles()}>
          {(file) => {
            const expanded = () => Boolean(expandedFiles()[file.source])
            const visibleEntries = () => visibleTodoItems(file.items, expanded())
            const hiddenCount = () => file.items.length - visibleEntries().length
            const toggleExpanded = () =>
              setExpandedFiles((prev) => ({ ...prev, [file.source]: !expanded() }))

            return (
              <div class="rp-overview-todo-group">
                <Show when={activeFiles().length > 1}>
                  <div class="rp-overview-subheading rp-overview-todo-source" title={file.source}>
                    {file.source}
                  </div>
                </Show>
                <ul class="rp-overview-todo-list">
                  <For each={visibleEntries()}>
                    {(entry) => {
                      const state = () => stateAt(file.items, entry.index)
                      return (
                        <li>
                          <button
                            type="button"
                            class={`rp-overview-todo rp-overview-todo--${state()}`}
                            title={`Open ${file.source}`}
                            onClick={() => props.onOpenFile?.(`.pi/artifacts/${file.source}`)}
                          >
                            <Switch>
                              <Match when={state() === 'done'}>
                                <CheckCircle2 size={14} class="rp-overview-todo-icon" />
                              </Match>
                              <Match when={state() === 'doing' && props.isStreaming}>
                                <Loader2
                                  size={14}
                                  class="rp-overview-todo-icon rp-overview-todo-icon--spin"
                                />
                              </Match>
                              <Match when={state() === 'doing'}>
                                <CircleDot size={14} class="rp-overview-todo-icon" />
                              </Match>
                              <Match when={state() === 'todo'}>
                                <CircleDashed size={14} class="rp-overview-todo-icon" />
                              </Match>
                            </Switch>
                            <span class="rp-overview-todo-state">{STATE_LABEL[state()]}</span>
                            <span class="rp-overview-todo-text">{entry.item.text}</span>
                          </button>
                        </li>
                      )
                    }}
                  </For>
                </ul>
                <Show when={hiddenCount() > 0 || expanded()}>
                  <button
                    type="button"
                    class="rp-overview-show-more"
                    aria-expanded={expanded() ? 'true' : 'false'}
                    onClick={toggleExpanded}
                  >
                    {expanded() ? 'See less' : 'See all'}
                  </button>
                </Show>
              </div>
            )
          }}
        </For>
      </section>
    </Show>
  )
}
