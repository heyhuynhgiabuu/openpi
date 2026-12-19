import type { QueueMode } from '../../hooks/useOpenPiSession'
import { type CoreSlashCommand, findCoreCommand } from '../../lib/coreCommands'
import type { FloatingChatInputProps } from './FloatingChatInput'

export interface FloatingChatSession {
  readonly input: string
  readonly isStreaming: boolean
  readonly queueMode?: QueueMode
  setInput: (value: string) => void
}

export interface FloatingChatFileManager {
  handleSend: () => Promise<void> | void
}

export function buildFloatingChatProps(
  session: FloatingChatSession,
  fm: FloatingChatFileManager,
  onRestoreSplit: () => void,
  coreCommands: () => CoreSlashCommand[]
): FloatingChatInputProps {
  const send = () => {
    const raw = session.input
    const trimmed = raw.trim()
    if (!trimmed) return
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed)
    if (match) {
      const invocation = match[1] ?? ''
      const arg = match[2] ?? ''
      const core = findCoreCommand(coreCommands(), invocation)
      if (core) {
        session.setInput('')
        const handled = core.onSelect(arg)
        if (handled !== false) return
        session.setInput(raw)
      }
    }
    void fm.handleSend()
  }

  return {
    value: session.input,
    isStreaming: session.isStreaming,
    queueMode: session.queueMode,
    onInput: session.setInput,
    onSend: send,
    onAbort: () => void window.openpi.abort(),
    onRestoreSplit,
  }
}
