import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { FloatingChatInputProps } from './FloatingChatInput'

export function buildFloatingChatProps(
  session: ReturnType<typeof useOpenPiSession>,
  fm: ReturnType<typeof useAppFileManager>,
  onRestoreSplit: () => void
): FloatingChatInputProps {
  return {
    value: session.input,
    isStreaming: session.isStreaming,
    onInput: session.setInput,
    onSend: fm.handleSend,
    onAbort: () => void window.openpi.abort(),
    onRestoreSplit,
  }
}
