import { CheckCircle2, ChevronDown, ChevronRight, Circle } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { TodoListFile } from '../lib/ipc'

export interface TodoListTrayProps {
  todoFiles: TodoListFile[]
}

export function TodoListTray(props: TodoListTrayProps) {
  const [collapsed, setCollapsed] = createSignal(false)
  const activeFile = createMemo(() =>
    props.todoFiles.find((file) => file.items.some((item) => !item.checked))
  )
  const doneCount = createMemo(() => activeFile()?.items.filter((item) => item.checked).length ?? 0)
  const totalCount = createMemo(() => activeFile()?.items.length ?? 0)

  return (
    <Show when={activeFile()}>
      {(file) => (
        <section class="todo-list-tray" aria-label="Active TODOs">
          <button
            type="button"
            class="todo-list-tray__header"
            aria-expanded={collapsed() ? 'false' : 'true'}
            onClick={() => setCollapsed((value) => !value)}
          >
            <Show when={collapsed()} fallback={<ChevronDown size={13} />}>
              <ChevronRight size={13} />
            </Show>
            <span class="todo-list-tray__title">Active TODOs</span>
            <span class="todo-list-tray__source">{file().source}</span>
            <span class="todo-list-tray__progress">
              {doneCount()}/{totalCount()}
            </span>
          </button>
          <Show when={!collapsed()}>
            <ul class="todo-list-tray__items">
              <For each={file().items}>
                {(item) => (
                  <li
                    class={{
                      'todo-list-tray__item': true,
                      'todo-list-tray__item--done': item.checked,
                    }}
                    aria-label={`${item.checked ? 'Completed' : 'Open'}: ${item.text}`}
                  >
                    <Show
                      when={item.checked}
                      fallback={<Circle size={14} class="todo-list-tray__icon" />}
                    >
                      <CheckCircle2 size={14} class="todo-list-tray__icon" />
                    </Show>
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
