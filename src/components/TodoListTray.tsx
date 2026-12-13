import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  Loader2,
} from '@/lib/icons'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import type { TodoListFile } from '../lib/ipc'

export interface TodoListTrayProps {
  todoFiles: TodoListFile[]
  /** Only a running agent is "doing" anything — idle sessions show a static marker. */
  isStreaming?: boolean
}

type TodoState = 'done' | 'doing' | 'todo'

const STATE_LABEL: Record<TodoState, string> = {
  done: 'Completed',
  doing: 'In progress',
  todo: 'Pending',
}

/**
 * Devin-style checklist card. The first unchecked item of the file is treated
 * as the current task: TODO.md has no in-progress marker, and agents work
 * lists top-down, so "first open" is the only signal available.
 */
export function TodoListTray(props: TodoListTrayProps) {
  // Collapsed by default: the header already shows progress + the current
  // task, which is what a glance needs; the full list is one click away.
  const [expanded, setExpanded] = createSignal(false)
  const activeFile = createMemo(() =>
    props.todoFiles.find((file) => file.items.some((item) => !item.checked))
  )
  const items = createMemo(() => activeFile()?.items ?? [])
  const currentIndex = createMemo(() => items().findIndex((item) => !item.checked))
  const doneCount = createMemo(() => items().filter((item) => item.checked).length)
  const stateAt = (index: number): TodoState => {
    if (items()[index]?.checked) return 'done'
    return index === currentIndex() ? 'doing' : 'todo'
  }

  return (
    <Show when={activeFile()}>
      {(file) => (
        <section class="todo-list-tray" aria-label="Active TODOs">
          <button
            type="button"
            class="todo-list-tray__header"
            aria-expanded={expanded() ? 'true' : 'false'}
            title={`${file().source} — ${expanded() ? 'collapse' : 'expand'}`}
            onClick={() => setExpanded((value) => !value)}
          >
            <span class="todo-list-tray__progress">
              {doneCount()}/{items().length}
            </span>
            <span class="todo-list-tray__current">{items()[currentIndex()]?.text ?? ''}</span>
            <Show when={expanded()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </button>
          <Show when={expanded()}>
            <ul class="todo-list-tray__items">
              <For each={items()}>
                {(item, index) => (
                  <li
                    class={`todo-list-tray__item todo-list-tray__item--${stateAt(index())}`}
                    aria-label={`${STATE_LABEL[stateAt(index())]}: ${item.text}`}
                  >
                    <Switch>
                      <Match when={stateAt(index()) === 'done'}>
                        <CheckCircle2 size={15} class="todo-list-tray__icon" />
                      </Match>
                      <Match when={stateAt(index()) === 'doing' && props.isStreaming}>
                        <Loader2
                          size={15}
                          class="todo-list-tray__icon todo-list-tray__icon--spin"
                        />
                      </Match>
                      <Match when={stateAt(index()) === 'doing'}>
                        <CircleDot size={15} class="todo-list-tray__icon" />
                      </Match>
                      <Match when={stateAt(index()) === 'todo'}>
                        <CircleDashed size={15} class="todo-list-tray__icon" />
                      </Match>
                    </Switch>
                    <span>{item.text}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      )}
    </Show>
  )
}
