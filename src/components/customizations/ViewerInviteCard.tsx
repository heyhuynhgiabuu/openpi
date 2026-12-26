import { createSignal, onCleanup, Show } from 'solid-js'
import type { ViewerInviteResult } from '../../lib/ipc'

export interface ViewerInviteCardProps {
  readonly busy: boolean
  readonly disabled: boolean
  readonly onCreate: (input: {
    name?: string
    deviceTtlMinutes: number
  }) => Promise<ViewerInviteResult>
  readonly onError: (message: string) => void
}

const TTL_OPTIONS = [
  { label: '1 hour', minutes: 60 },
  { label: '24 hours', minutes: 1440 },
  { label: '7 days', minutes: 10_080 },
] as const

function isLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
  } catch {
    return false
  }
}

export function ViewerInviteCard(props: ViewerInviteCardProps) {
  const [label, setLabel] = createSignal('Viewer Link')
  const [ttlMinutes, setTtlMinutes] = createSignal(1440)
  const [invite, setInvite] = createSignal<ViewerInviteResult | null>(null)
  const [copied, setCopied] = createSignal(false)
  let copyTimer: ReturnType<typeof setTimeout> | null = null
  onCleanup(() => {
    if (copyTimer) clearTimeout(copyTimer)
  })

  const origin = () => (typeof window !== 'undefined' ? window.location.origin : '')
  const inviteUrl = () => {
    const current = invite()
    return current ? `${origin()}/#viewer=${encodeURIComponent(current.inviteToken)}` : ''
  }

  const createLink = () => {
    setCopied(false)
    void props
      .onCreate({ name: label().trim() || 'Viewer Link', deviceTtlMinutes: ttlMinutes() })
      .then((res) => setInvite(res))
      .catch((err: unknown) =>
        props.onError(err instanceof Error ? err.message : 'Failed to create viewer link.')
      )
  }

  const copyLink = () => {
    const url = inviteUrl()
    if (!url) return
    if (typeof navigator.clipboard?.writeText !== 'function') {
      props.onError('Clipboard access is unavailable.')
      return
    }
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        if (copyTimer) clearTimeout(copyTimer)
        setCopied(true)
        copyTimer = setTimeout(() => {
          copyTimer = null
          setCopied(false)
        }, 1500)
      })
      .catch((err: unknown) =>
        props.onError(err instanceof Error ? err.message : 'Clipboard write failed.')
      )
  }

  return (
    <div class="osp-row osp-row--stacked">
      <div class="osp-row-left">
        <div class="osp-row-name">
          <span>Read-Only Viewer Link</span>
        </div>
        <div class="osp-row-desc">
          Single-use invite (15 min to redeem) granting temporary read-only access — zero prompts,
          terminal, gates, or push alerts. Behind Cloudflare Access, recipients still sign in via
          Access first.
        </div>
        <Show when={isLoopbackOrigin(origin())}>
          <div class="osp-row-desc">
            You are on a local loopback origin ({origin()}). Open Coca via your public tunnel URL to
            generate a shareable link.
          </div>
        </Show>
      </div>
      <div class="osp-row-right">
        <div class="osp-remote-pairing">
          <div class="osp-remote-code-line">
            <input
              type="text"
              aria-label="Viewer link label"
              maxlength={64}
              value={label()}
              onInput={(e) => setLabel(e.currentTarget.value)}
            />
            <select
              aria-label="Viewer link duration"
              value={String(ttlMinutes())}
              onChange={(e) => setTtlMinutes(Number(e.currentTarget.value))}
            >
              {TTL_OPTIONS.map((opt) => (
                <option value={String(opt.minutes)}>{opt.label}</option>
              ))}
            </select>
            <button
              type="button"
              class="osp-action-btn"
              disabled={props.busy || props.disabled}
              onClick={createLink}
            >
              Create link
            </button>
          </div>
          <Show when={invite()}>
            <div class="osp-remote-code-line">
              <code class="osp-remote-code" data-testid="viewer-invite-url">
                {inviteUrl()}
              </code>
              <button type="button" class="osp-action-btn" onClick={copyLink}>
                {copied() ? 'Copied' : 'Copy link'}
              </button>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
