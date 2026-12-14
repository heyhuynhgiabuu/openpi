import type { Component } from 'solid-js'
import { For, Show } from 'solid-js'
import type { SessionHistoryMessage } from '../../lib/ipc'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'

interface UserMessageProps {
  message: SessionHistoryMessage
  onFork?: (id: string) => void
}

export const UserMessage: Component<UserMessageProps> = (props) => {
  return (
    <div class="message-row user-message-row">
      <div class="user-msg-stack">
        <div class="user-bubble">
          <Show when={props.message.images?.length}>
            <div class="user-bubble-images">
              <For each={props.message.images}>
                {(img) => (
                  <img
                    class="user-bubble-image"
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt="Attachment"
                  />
                )}
              </For>
            </div>
          </Show>
          <Show when={props.message.text}>
            <MarkdownContent text={props.message.text} />
          </Show>
        </div>
        <MessageActions
          messageId={props.message.id}
          getText={() => props.message.text}
          streaming={props.message.streaming}
          onFork={props.onFork}
        />
      </div>
    </div>
  )
}
