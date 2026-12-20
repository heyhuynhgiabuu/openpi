import { createUniqueId, For, Show } from 'solid-js'
import type {
  ExtensionUiContext,
  ExtensionUiRequest,
  PermissionRememberScope,
} from '../lib/extensionUiTypes'
import { ConfirmGateActions } from './ConfirmGateActions'
import { PreapplyReview } from './PreapplyReview'

function formatAttribution(ctx: ExtensionUiContext | undefined): string | null {
  if (!ctx) return null
  const parts = [
    ctx.workspaceName,
    ctx.sessionTitle,
    ctx.subagentName ? `Subagent: ${ctx.subagentName}` : undefined,
  ].filter((v): v is string => Boolean(v))
  return parts.length > 0 ? parts.join(' · ') : null
}

type Props = {
  request: ExtensionUiRequest | null
  onConfirm: (confirmed: boolean, rememberScope?: PermissionRememberScope) => void
  onSelect: (value: string | undefined) => void
  onInput: (value: string | undefined) => void
  onApply: (approved: number[], remember: boolean) => void
  onCancel: () => void
}

export function ExtensionUiDialog(props: Props) {
  return (
    <Show when={props.request} keyed>
      {(r) => {
        const attribution = formatAttribution(r.context)
        const titleId = createUniqueId()
        if (r.method === 'confirm') {
          return (
            <div class="extension-ui-overlay" role="presentation">
              <div
                class="ask-modal"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={r.title ? titleId : undefined}
              >
                <div class="ask-modal-header">
                  <Show when={attribution}>
                    {(label) => <span class="ask-modal-context">{label()}</span>}
                  </Show>
                  <span id={titleId} class="ask-modal-title">
                    {r.title}
                  </span>
                </div>
                <Show when={r.message}>
                  {(msg) => (
                    <div class="ask-modal-body">
                      <pre class="ask-modal-code">{msg()}</pre>
                    </div>
                  )}
                </Show>
                <div class="ask-modal-footer">
                  <ConfirmGateActions
                    rememberOptions={r.rememberOptions}
                    onConfirm={props.onConfirm}
                    onCancel={props.onCancel}
                  />
                </div>
              </div>
            </div>
          )
        }

        if (r.method === 'select') {
          return (
            <div class="extension-ui-overlay" role="presentation">
              <div
                class="ask-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby={r.title ? titleId : undefined}
              >
                <div class="ask-modal-header">
                  <Show when={attribution}>
                    {(label) => <span class="ask-modal-context">{label()}</span>}
                  </Show>
                  <span id={titleId} class="ask-modal-title">
                    {r.title}
                  </span>
                </div>
                <div class="ask-options">
                  <For each={r.options}>
                    {(opt) => (
                      <button type="button" class="ask-option" onClick={() => props.onSelect(opt)}>
                        {opt}
                      </button>
                    )}
                  </For>
                </div>
                <div class="ask-modal-footer">
                  <button type="button" class="ask-btn ask-btn-ghost" onClick={props.onCancel}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )
        }

        if (r.method === 'input') {
          let fieldRef: HTMLInputElement | undefined
          return (
            <div class="extension-ui-overlay" role="presentation">
              <div
                class="ask-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby={r.title ? titleId : undefined}
              >
                <div class="ask-modal-header">
                  <Show when={attribution}>
                    {(label) => <span class="ask-modal-context">{label()}</span>}
                  </Show>
                  <span id={titleId} class="ask-modal-title">
                    {r.title}
                  </span>
                </div>
                <input
                  class="ask-input"
                  type="text"
                  placeholder={r.placeholder}
                  ref={(el) => {
                    fieldRef = el
                  }}
                />
                <div class="ask-modal-footer">
                  <button type="button" class="ask-btn ask-btn-ghost" onClick={props.onCancel}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="ask-btn ask-btn-primary"
                    onClick={() => {
                      const value = fieldRef?.value?.trim()
                      props.onInput(value || undefined)
                    }}
                  >
                    OK
                  </button>
                </div>
              </div>
            </div>
          )
        }

        if (r.method === 'preapply_review') {
          return (
            <PreapplyReview
              title={r.title}
              attribution={attribution}
              review={r.review}
              onApply={props.onApply}
            />
          )
        }

        if (r.method === 'editor') {
          let fieldRef: HTMLTextAreaElement | undefined
          return (
            <div class="extension-ui-overlay" role="presentation">
              <div
                class="ask-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby={r.title ? titleId : undefined}
              >
                <div class="ask-modal-header">
                  <Show when={attribution}>
                    {(label) => <span class="ask-modal-context">{label()}</span>}
                  </Show>
                  <span id={titleId} class="ask-modal-title">
                    {r.title}
                  </span>
                </div>
                <textarea
                  class="ask-input ask-textarea"
                  rows={6}
                  value={r.prefill ?? ''}
                  ref={(el) => {
                    fieldRef = el
                  }}
                />
                <div class="ask-modal-footer">
                  <button type="button" class="ask-btn ask-btn-ghost" onClick={props.onCancel}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="ask-btn ask-btn-primary"
                    onClick={() => {
                      const value = fieldRef?.value?.trim()
                      props.onInput(value || undefined)
                    }}
                  >
                    OK
                  </button>
                </div>
              </div>
            </div>
          )
        }

        return null
      }}
    </Show>
  )
}
