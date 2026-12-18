import { createSignal, Show } from 'solid-js'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'

type OpenPiSession = ReturnType<typeof useOpenPiSession>

export function ConversationWorkspaceBanners(props: {
  session: OpenPiSession
  showRemoteSessionBar: boolean
}) {
  const [dismissedNoticeKey, setDismissedNoticeKey] = createSignal<string | null>(null)
  const noticeKey = () => {
    const notice = props.session.ready?.notice
    return notice ? `${props.session.ready?.sessionFile ?? ''}\0${notice}` : null
  }
  const activeNotice = () => {
    const key = noticeKey()
    if (!key || dismissedNoticeKey() === key) return null
    const initial = props.session.ready?.model ?? null
    const current = props.session.currentModel
    if (
      (current?.provider ?? null) !== (initial?.provider ?? null) ||
      (current?.id ?? null) !== (initial?.id ?? null)
    ) {
      return null
    }
    return props.session.ready?.notice ?? null
  }

  return (
    <>
      <Show when={props.showRemoteSessionBar}>
        <div class="remote-session-bar">
          <span class="remote-session-bar-dot" />
          {props.session.remoteSessionStatus?.status === 'running'
            ? 'Agent running in '
            : 'Mirroring session from '}
          <strong>
            {props.session.remoteSessionStatus?.app === 'pi-tui'
              ? 'Pi TUI'
              : (props.session.remoteSessionStatus?.app ?? 'another instance')}
          </strong>
          <Show when={props.session.remoteSessionStatus?.workspace}>
            {(workspace) => <span> — {workspace()}</span>}
          </Show>
        </div>
      </Show>

      <Show when={activeNotice()}>
        {(getNotice) => (
          <output class="session-notice-banner">
            <span>{getNotice()}</span>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={() => setDismissedNoticeKey(noticeKey())}
            >
              ×
            </button>
          </output>
        )}
      </Show>

      <Show when={props.session.error}>
        {(getErr) => (
          <div class="error-toast">
            <span>{getErr()}</span>
            <button type="button" onClick={() => props.session.setError(null)}>
              ×
            </button>
          </div>
        )}
      </Show>

      <Show when={props.session.taskNotification}>
        {(notif) => (
          <div
            class={{
              'subagent-notification': true,
              'subagent-notification--completed': notif().status === 'completed',
              'subagent-notification--failed': notif().status === 'failed',
            }}
          >
            <span>
              <span class="subagent-notification-icon">
                {notif().status === 'completed' ? '✓' : '✗'}
              </span>
              {notif().status === 'completed' ? 'Task complete' : 'Task failed'}:{' '}
              {notif().description}
            </span>
            <button
              type="button"
              class="subagent-notification-dismiss"
              onClick={() => props.session.dismissTaskNotification()}
            >
              ×
            </button>
          </div>
        )}
      </Show>
    </>
  )
}
