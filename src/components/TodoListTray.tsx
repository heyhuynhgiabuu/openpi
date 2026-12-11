import { Square } from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import type { TodoListFile } from '../lib/ipc'

export interface TodoListTrayProps {
  todoFiles: TodoListFile[]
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
