import { createSignal, onCleanup } from 'solid-js'
import type { TodoListFile } from '../lib/ipc'

export function useTodoFiles() {
  const [todoFiles, setTodoFiles] = createSignal<TodoListFile[]>([])

  const unsubscribe = window.openpi?.onArtifactUpdate?.((payload) => {
    setTodoFiles(payload.todoFiles ?? [])
  })

  onCleanup(() => {
    unsubscribe?.()
  })

  return {
    todoFiles,
    clear: () => {
      setTodoFiles([])
    },
  }
}
