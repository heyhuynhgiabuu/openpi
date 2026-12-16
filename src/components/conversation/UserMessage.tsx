import { ChevronRight } from '@/lib/icons'
import type { Component } from 'solid-js'
import { createMemo, For, Show } from 'solid-js'
import type { SessionHistoryMessage } from '../../lib/ipc'
import { capitalizeSubagentName } from '../../lib/subagentDisplay'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'

interface UserMessageProps {
  message: SessionHistoryMessage
  onFork?: (id: string) => void
}

const BG_SUBAGENT_REPORT_RE =
  /^\[Background subagent "([^"]+)" (completed|ended without an answer[^\]]*)\](?:\r?\n\r?\n([\s\S]*))?$/

function parseBackgroundSubagentReport(
  text: string | undefined
): { name: string; summary: string; body: string } | null {
  if (!text) return null
  const match = BG_SUBAGENT_REPORT_RE.exec(text.trim())
  if (!match) return null
  const name = capitalizeSubagentName(match[1])
  const outcome = match[2]
  const body = match[3]?.trim() ?? ''
  return {
    name,
    summary: outcome === 'completed' ? `Message from ${name}` : `Message from ${name} (${outcome})`,
    body: body || outcome,
  }
}

export const UserMessage: Component<UserMessageProps> = (props) => {
  const subagentReport = createMemo(() =>
    !props.message.images?.length ? parseBackgroundSubagentReport(props.message.text) : null
  )

  return (
    <Show
      when={subagentReport()}
      fallback={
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
      }
    >
      {(report) => (
        <div class="message-row assistant-message-row subagent-report-row">
          <details class="subagent-reply-disclosure">
            <summary class="subagent-reply-summary">
              <span>{report().summary}</span>
              <ChevronRight size={13} class="subagent-reply-chevron" aria-hidden="true" />
            </summary>
            <div class="subagent-reply-body">
              <MarkdownContent text={report().body} />
            </div>
          </details>
        </div>
      )}
    </Show>
  )
}
