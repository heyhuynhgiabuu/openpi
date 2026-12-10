import { ArrowUp, MessageCircle, Paperclip, Square, Trash2, X } from '@/lib/icons'
import { createEffect, createSignal, createTrackedEffect, For, onCleanup, Show } from 'solid-js'
import type { SideQuestionTurn } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { MarkdownContent } from '../conversation/MarkdownContent'

export interface SideQuestionTabProps {
  cwd: string
  sessionKey?: string | null
  pendingQuestion: string | null
  onConsumePendingQuestion: () => void
  onOpenFile: (relPath: string) => void
}

const MAX_ATTACHED_FILES = 12

interface SideMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
  error?: string
  attachedFiles?: string[]
}

export function SideQuestionTab(props: SideQuestionTabProps) {
  const [messages, setMessages] = createSignal<SideMessage[]>([])
  const [input, setInput] = createSignal('')
  const [attachedFiles, setAttachedFiles] = createSignal<string[]>([])
  const [fileQuery, setFileQuery] = createSignal('')
  const [pickerOpen, setPickerOpen] = createSignal(false)
  const [pickerResults, setPickerResults] = createSignal<string[]>([])
  const [activeRequestId, setActiveRequestId] = createSignal<string | null>(null)
  let seq = 0
  const canAttachFiles = () => Boolean(props.cwd) && !isRemoteWorkspaceKey(props.cwd)

  const mapAssistant = (requestId: string, fn: (m: SideMessage) => SideMessage) =>
    setMessages((prev) => prev.map((m) => (m.id === `${requestId}:a` ? fn(m) : m)))

  const unsubscribe = window.openpi.sideQuestion?.onEvent((event) => {
    if (event.requestId !== activeRequestId()) return
    if (event.type === 'delta') {
      mapAssistant(event.requestId, (m) => ({ ...m, text: m.text + event.delta }))
    } else if (event.type === 'done') {
      mapAssistant(event.requestId, (m) => ({ ...m, text: event.text || m.text, streaming: false }))
      setActiveRequestId(null)
    } else if (event.type === 'error') {
      mapAssistant(event.requestId, (m) => ({ ...m, streaming: false, error: event.error }))
      setActiveRequestId(null)
    }
  })

  onCleanup(() => {
    unsubscribe?.()
    const current = activeRequestId()
    if (current) void window.openpi.sideQuestion?.abort(current)
  })

  const sendQuestion = (rawQuestion: string) => {
    const question = rawQuestion.trim()
    if (!question || activeRequestId()) return
    const files = attachedFiles()
    const history: SideQuestionTurn[] = messages()
      .filter((m) => !m.streaming && !m.error && m.text.trim().length > 0)
      .slice(-16)
      .map((m) => ({ role: m.role, text: m.text }))

    const requestId = `btw-${Date.now()}-${++seq}`
    setActiveRequestId(requestId)
    setInput('')
    setAttachedFiles([])
    setPickerOpen(false)
    setMessages((prev) => [
      ...prev,
      { id: `${requestId}:u`, role: 'user', text: question, attachedFiles: files },
      { id: `${requestId}:a`, role: 'assistant', text: '', streaming: true },
    ])

    void window.openpi.sideQuestion
      ?.ask({ requestId, question, attachedFiles: files, history })
      .catch((err) => {
        mapAssistant(requestId, (m) => ({
          ...m,
          streaming: false,
          error: err instanceof Error ? err.message : String(err),
        }))
        setActiveRequestId(null)
      })
  }

  createEffect(
    () => props.sessionKey ?? props.cwd,
    (_next, prev) => {
      if (prev === undefined) return
      if (props.pendingQuestion) props.onConsumePendingQuestion()
      handleClear()
      setInput('')
      setPickerOpen(false)
    }
  )

  createEffect(
    () => ({ pending: props.pendingQuestion, busy: activeRequestId() !== null }),
    ({ pending, busy }) => {
      if (!pending || busy) return
      props.onConsumePendingQuestion()
      if (pending.trim()) sendQuestion(pending)
    }
  )

  createTrackedEffect(() => {
    if (!pickerOpen() || !canAttachFiles()) return
    const q = fileQuery()
    let cancelled = false
    void window.openpi.fff
      ?.fileSearch(q, 10, props.cwd)
      .then((items) => !cancelled && setPickerResults(items.map((item) => item.relativePath)))
      .catch(() => !cancelled && setPickerResults([]))
    return () => {
      cancelled = true
    }
  })

  const addFile = (relPath: string) => {
    setAttachedFiles((prev) =>
      prev.includes(relPath) || prev.length >= MAX_ATTACHED_FILES ? prev : [...prev, relPath]
    )
    setPickerOpen(false)
    setFileQuery('')
  }

  const handleStop = () => {
    const current = activeRequestId()
    if (current) void window.openpi.sideQuestion?.abort(current)
  }

  const handleClear = () => {
    handleStop()
    setActiveRequestId(null)
    setMessages([])
    setAttachedFiles([])
  }

  return (
    <div class="side-question">
      <header class="side-question-header">
        <div class="side-question-title-group">
          <MessageCircle size={14} />
          <span class="side-question-title">Side Question</span>
          <span class="side-question-badge">Context Q&amp;A · No tools</span>
        </div>
        <Show when={messages().length > 0}>
          <button type="button" class="side-question-clear" onClick={handleClear} title="Clear">
            <Trash2 size={12} />
            <span>Clear</span>
          </button>
        </Show>
      </header>

      <div class="side-question-messages">
        <Show
          when={messages().length > 0}
          fallback={
            <div class="side-question-empty">
              Ask a quick question using the active conversation context without interrupting the
              agent or mutating session history. Attach workspace files with <code>@file</code>.
            </div>
          }
        >
          <For each={messages()}>
            {(msg) => (
              <div class={`side-question-msg side-question-msg--${msg.role}`}>
                <Show when={msg.attachedFiles && msg.attachedFiles.length > 0}>
                  <div class="side-question-chips">
                    <For each={msg.attachedFiles}>
                      {(file) => (
                        <button
                          type="button"
                          class="side-question-chip"
                          onClick={() => props.onOpenFile(file)}
                        >
                          {file}
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <Show
                  when={msg.role === 'assistant'}
                  fallback={<div class="side-question-user-text">{msg.text}</div>}
                >
                  <Show when={msg.error}>
                    {(err) => <div class="side-question-error">{err()}</div>}
                  </Show>
                  <Show when={msg.text || msg.streaming}>
                    <MarkdownContent
                      text={msg.text}
                      streaming={msg.streaming}
                      onFileClick={props.onOpenFile}
                    />
                  </Show>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="side-question-composer">
        <Show when={pickerOpen() && canAttachFiles()}>
          <div class="side-question-picker">
            <input
              type="text"
              class="side-question-picker-input"
              placeholder="Filter workspace files to attach…"
              aria-label="Filter files to attach"
              value={fileQuery()}
              onInput={(e) => setFileQuery(e.currentTarget.value)}
            />
            <div class="side-question-picker-list">
              <For each={pickerResults()}>
                {(relPath) => (
                  <button
                    type="button"
                    class="side-question-picker-item"
                    onClick={() => addFile(relPath)}
                  >
                    {relPath}
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={attachedFiles().length > 0}>
          <div class="side-question-chips">
            <For each={attachedFiles()}>
              {(file) => (
                <span class="side-question-chip">
                  <span>{file}</span>
                  <button
                    type="button"
                    class="side-question-chip-remove"
                    aria-label={`Remove ${file}`}
                    onClick={() => setAttachedFiles((prev) => prev.filter((p) => p !== file))}
                  >
                    <X size={10} />
                  </button>
                </span>
              )}
            </For>
          </div>
        </Show>

        <div class="side-question-input-row">
          <Show when={canAttachFiles()}>
            <button
              type="button"
              class={`side-question-attach-btn${pickerOpen() ? ' is-active' : ''}`}
              disabled={attachedFiles().length >= MAX_ATTACHED_FILES}
              title={
                attachedFiles().length >= MAX_ATTACHED_FILES
                  ? `Maximum ${MAX_ATTACHED_FILES} files attached`
                  : 'Attach workspace file (@file)'
              }
              aria-label="Attach workspace file"
              onClick={() => setPickerOpen((prev) => !prev)}
            >
              <Paperclip size={13} />
            </button>
          </Show>
          <textarea
            class="side-question-input"
            rows={2}
            placeholder="Ask a side question… (Enter to send)"
            aria-label="Side question input"
            value={input()}
            onInput={(e) => setInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendQuestion(input())
              }
            }}
          />
          <button
            type="button"
            class={`side-question-send-btn${activeRequestId() ? ' is-stop' : ''}`}
            disabled={!activeRequestId() && !input().trim()}
            aria-label={activeRequestId() ? 'Stop side question' : 'Send side question'}
            onClick={() => (activeRequestId() ? handleStop() : sendQuestion(input()))}
          >
            {activeRequestId() ? <Square size={12} /> : <ArrowUp size={14} />}
          </button>
        </div>
      </div>
    </div>
  )
}
