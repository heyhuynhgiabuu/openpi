import { ShieldAlert } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { PermissionRememberScope } from '../../lib/extensionUiTypes'
import { ConfirmGateActions } from '../ConfirmGateActions'
import { ConfirmGateMessage } from '../ConfirmGateMessage'
import type { MobileInboxConfirmItem, MobileInboxQuestionItem } from './mobileInboxGrouping'

export interface MobileInboxNeedsYouProps {
  confirmGates: readonly MobileInboxConfirmItem[]
  questions: readonly MobileInboxQuestionItem[]
  onRespondConfirm: (
    id: string,
    confirmed: boolean,
    rememberScope?: PermissionRememberScope
  ) => void
  onOpenSession: (path: string) => void
}

/** Renders all pending confirm gates (with full message + scoped actions) and ask_question cards. */
export function MobileInboxNeedsYou(props: MobileInboxNeedsYouProps) {
  return (
    <Show when={props.confirmGates.length > 0 || props.questions.length > 0}>
      <section class="mobile-inbox-section" aria-label="Needs You">
        <h2 class="mobile-section-heading">Needs You</h2>
        <For each={props.confirmGates}>
          {(gate) => (
            <article class="mobile-gate-card" data-mobile-inline-gate={gate.request.id}>
              <div class="mobile-gate-card-head">
                <ShieldAlert size={15} class="mobile-gate-icon" aria-hidden="true" />
                <div class="mobile-gate-titles">
                  <div class="mobile-gate-title">{gate.request.title || gate.title}</div>
                  <Show when={gate.subtitle}>
                    {(sub) => <div class="mobile-gate-subtitle">{sub()}</div>}
                  </Show>
                </div>
                <Show when={gate.session}>
                  {(matched) => (
                    <button
                      type="button"
                      class="mobile-link-btn"
                      onClick={() => props.onOpenSession(matched().path)}
                    >
                      Open
                    </button>
                  )}
                </Show>
              </div>
              <Show when={gate.request.message}>
                {(msg) => <ConfirmGateMessage message={msg()} containerClass="mobile-gate-body" />}
              </Show>
              <div class="mobile-gate-actions">
                <ConfirmGateActions
                  rememberOptions={gate.request.rememberOptions}
                  onConfirm={(confirmed, rememberScope) =>
                    props.onRespondConfirm(gate.request.id, confirmed, rememberScope)
                  }
                />
              </div>
            </article>
          )}
        </For>
        <For each={props.questions}>
          {(item) => (
            <div class="mobile-inbox-row is-attention">
              <button
                type="button"
                class="mobile-inbox-row-main"
                disabled={!item.session}
                onClick={() => {
                  if (item.session) props.onOpenSession(item.session.path)
                }}
              >
                <div class="mobile-inbox-row-top">
                  <span class="mobile-inbox-row-title">{item.title}</span>
                  <span class="mobile-pill is-warn">Question</span>
                </div>
                <div class="mobile-inbox-row-meta">
                  <span>
                    {item.session
                      ? (item.subtitle ?? 'Tap to answer in Live Run')
                      : 'Session unavailable in current workspace list'}
                  </span>
                </div>
              </button>
            </div>
          )}
        </For>
      </section>
    </Show>
  )
}
