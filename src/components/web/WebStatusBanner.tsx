import { Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { SseStatus } from '../../lib/daemon/sseStream'

export interface WebStatusBannerProps {
  readonly cfAccessExpired: boolean
  readonly viewerNotice: string | null
  readonly sseStatus: SseStatus
  readonly onReload: () => void
  readonly onDismissNotice: () => void
  readonly onLeaveView: () => void
}

export function WebStatusBanner(props: WebStatusBannerProps) {
  const isViewer = () => runtimeCapabilities().deviceRole === 'viewer'
  const visible = () =>
    props.cfAccessExpired ||
    Boolean(props.viewerNotice) ||
    isViewer() ||
    !runtimeCapabilities().controlEnabled ||
    props.sseStatus === 'reconnecting'

  return (
    <Show when={visible()}>
      <div
        class={`web-status-banner${props.cfAccessExpired || isViewer() || props.viewerNotice ? ' web-status-banner--interactive' : ''}`}
        role={props.cfAccessExpired ? 'alert' : 'status'}
      >
        <Show
          when={props.cfAccessExpired}
          fallback={
            <Show
              when={props.viewerNotice}
              fallback={
                <Show
                  when={isViewer()}
                  fallback={
                    <>
                      <Show when={props.sseStatus === 'reconnecting'}>
                        <span>Reconnecting to daemon…</span>
                      </Show>
                      <Show
                        when={
                          props.sseStatus !== 'reconnecting' &&
                          !runtimeCapabilities().controlEnabled
                        }
                      >
                        <span>
                          Read-only mode — start daemon with --control-enabled to send commands.
                        </span>
                      </Show>
                    </>
                  }
                >
                  <span>
                    Read-only viewer session
                    {runtimeCapabilities().deviceExpiresAt
                      ? ` · expires ${new Date(runtimeCapabilities().deviceExpiresAt ?? '').toLocaleString()}`
                      : ''}
                  </span>
                  <button type="button" class="web-status-banner-btn" onClick={props.onLeaveView}>
                    Leave view
                  </button>
                </Show>
              }
            >
              {(msg) => (
                <>
                  <span>{msg()}</span>
                  <button
                    type="button"
                    class="web-status-banner-btn"
                    onClick={props.onDismissNotice}
                  >
                    Dismiss
                  </button>
                </>
              )}
            </Show>
          }
        >
          <span>Cloudflare Access session expired</span>
          <button type="button" class="web-status-banner-btn" onClick={props.onReload}>
            Reload to sign in
          </button>
        </Show>
      </div>
    </Show>
  )
}
