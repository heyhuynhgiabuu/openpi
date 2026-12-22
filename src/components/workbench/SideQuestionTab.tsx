import { ArrowUp, MessageCircle, Paperclip, Square, Trash2 } from '@/lib/icons'
import {
  createEffect,
  createMemo,
  createSignal,
  createTrackedEffect,
  For,
  onCleanup,
  Show,
} from 'solid-js'
import type { SideQuestionTurn } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { FileChip } from '../composer/Chips'
import { ContextPicker } from '../composer/ContextPicker'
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
  const [pickerOpen, setPickerOpen] = createSignal(false)
  const [activeRequestId, setActiveRequestId] = createSignal<string | null>(null)
  let seq = 0
  let pickerRef: HTMLDivElement | undefined
  const canAttachFiles = () => Boolean(props.cwd) && !isRemoteWorkspaceKey(props.cwd)
  const atAttachLimit = () => attachedFiles().length >= MAX_ATTACHED_FILES
  const attachedSet = createMemo(() => new Set(attachedFiles()))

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

  createTrackedEffect(() => {
    if (!pickerOpen()) return
    const handleOutsideClick = (e: MouseEvent) => {
      if (pickerRef && e.target instanceof Node && !pickerRef.contains(e.target)) {
        setPickerOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  })

  onCleanup(() => {
    unsubscribe?.()
    const current = activeRequestId()
    if (current) void window.openpi.sideQuestion?.abort(current).catch(() => undefined)
  })

  const sendQuestion = (rawQuestion: string) => {
    const question = rawQuestion.trim()
    if (!question || activeRequestId()) return
    const files = attachedFiles()
    const history: SideQuestionTurn[] = messages()
      .filter((m) => !m.streaming && !m.error && m.text.trim().length > 0)
      .slice(-16)
      .map((m) => ({ role: m.role, text: m.text }))

    const requestId = globalThis.crypto?.randomUUID
      ? `btw-${globalThis.crypto.randomUUID()}`
      : `btw-${Date.now()}-${++seq}`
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

  const addFile = (relPath: string) => {
    setAttachedFiles((prev) =>
      prev.includes(relPath) || prev.length >= MAX_ATTACHED_FILES ? prev : [...prev, relPath]
    )
    setPickerOpen(false)
  }

  const handleStop = () => {
    const current = activeRequestId()
    if (current) void window.openpi.sideQuestion?.abort(current).catch(() => undefined)
  }

  const handleClear = () => {
    handleStop()
    setActiveRequestId(null)
    setMessages([])
    setAttachedFiles([])
  }

  const handleInputKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return
    e.preventDefault()
    sendQuestion(input())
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
              agent or mutating session history. Attach workspace files with the paperclip button.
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
        <div class="composer-box side-question-box">
          <Show when={attachedFiles().length > 0}>
            <div class="ctx-chips-row">
              <For each={attachedFiles()}>
                {(file) => (
                  <FileChip
                    relPath={file}
                    onRemove={() => setAttachedFiles((prev) => prev.filter((p) => p !== file))}
                  />
                )}
              </For>
            </div>
          </Show>

          <textarea
            class="side-question-textarea"
            rows={2}
            placeholder="Ask a side question…"
            aria-label="Side question input"
            value={input()}
            onInput={(e) => setInput(e.currentTarget.value)}
            onKeyDown={handleInputKeyDown}
          />

          <div class="composer-toolbar">
            <div class="composer-toolbar-left">
              <Show when={canAttachFiles()}>
                <div ref={(el) => (pickerRef = el)} class="composer-picker">
                  <button
                    type="button"
                    class={`composer-tool-btn composer-add-ctx-btn${pickerOpen() ? ' is-open' : ''}`}
                    disabled={atAttachLimit()}
                    title={
                      atAttachLimit()
                        ? `Maximum ${MAX_ATTACHED_FILES} files attached`
                        : 'Attach workspace file'
                    }
                    aria-label="Attach workspace file"
                    onClick={() => setPickerOpen((prev) => !prev)}
                  >
                    <Paperclip size={13} strokeWidth={2} />
                  </button>
                  <Show when={pickerOpen()}>
                    <ContextPicker
                      cwd={props.cwd}
                      attachedPaths={attachedSet()}
                      inputAriaLabel="Filter files to attach"
                      onSelect={(file) => addFile(file.relativePath)}
                      onClose={() => setPickerOpen(false)}
                    />
                  </Show>
                </div>
              </Show>
            </div>
            <div class="composer-toolbar-right">
              <button
                type="button"
                class={activeRequestId() ? 'composer-stop-btn' : 'composer-send-btn'}
                disabled={!activeRequestId() && !input().trim()}
                aria-label={activeRequestId() ? 'Stop side question' : 'Send side question'}
                title={activeRequestId() ? 'Stop side question' : 'Send (Enter)'}
                onClick={() => (activeRequestId() ? handleStop() : sendQuestion(input()))}
              >
                <Show when={activeRequestId()} fallback={<ArrowUp size={14} strokeWidth={2.5} />}>
                  <Square size={13} strokeWidth={2} />
                </Show>
              </button>
            </div>
          </div>
        </div>
        <p class="composer-hint">enter to send · shift+enter new line</p>
      </div>
    </div>
  )
}
