import { ArrowUp, Minimize2, Square } from '@/lib/icons'
import { Show } from 'solid-js'

export interface FloatingChatInputProps {
  value: string
  isStreaming: boolean
  onInput: (value: string) => void
  onSend: () => void
  onAbort: () => void
  onRestoreSplit: () => void
}

export function FloatingChatInput(props: FloatingChatInputProps) {
  const canSend = () => props.value.trim().length > 0 && !props.isStreaming

  const handleSubmit = () => {
    if (canSend()) props.onSend()
  }

  return (
    <section class="floating-chat-wrap" aria-label="Floating chat input">
      <div class="floating-chat-bar">
        <textarea
          class="floating-chat-input"
          rows={1}
          value={props.value}
          placeholder="Ask anything…"
          aria-label="Message agent"
          onInput={(e) => props.onInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault()
              handleSubmit()
            }
          }}
        />
        <div class="floating-chat-actions">
          <button
            type="button"
            class="floating-chat-btn floating-chat-btn--ghost"
            title="Restore split view"
            aria-label="Restore split view"
            onClick={() => props.onRestoreSplit()}
          >
            <Minimize2 size={13} />
          </button>
          <Show
            when={props.isStreaming}
            fallback={
              <button
                type="button"
                class="floating-chat-btn floating-chat-btn--send"
                disabled={!canSend()}
                title="Send message"
                aria-label="Send message"
                onClick={handleSubmit}
              >
                <ArrowUp size={14} />
              </button>
            }
          >
            <button
              type="button"
              class="floating-chat-btn floating-chat-btn--stop"
              title="Stop generation"
              aria-label="Stop generation"
              onClick={() => props.onAbort()}
            >
              <Square size={11} />
            </button>
          </Show>
        </div>
      </div>
    </section>
  )
}
