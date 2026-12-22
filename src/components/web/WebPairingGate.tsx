import { createSignal, createTrackedEffect, Show } from 'solid-js'
import { DaemonRpcError, type DaemonClient } from '../../lib/daemon/daemonClient'
import { OpenPiLogo } from '../ui/logo'

export interface WebPairingGateProps {
  readonly client: DaemonClient
  readonly initialError?: string | null
  readonly onPaired: (deviceToken: string) => void
}

function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Web browser'
  const ua = navigator.userAgent
  if (/iPhone|iPad/i.test(ua)) return 'Safari (iOS)'
  if (/Android/i.test(ua)) return 'Chrome (Android)'
  if (/Mac/i.test(ua)) return 'Browser (macOS)'
  return 'Web browser'
}

export function WebPairingGate(props: WebPairingGateProps) {
  const [code, setCode] = createSignal('')
  const [deviceName, setDeviceName] = createSignal(defaultDeviceName())
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  createTrackedEffect(() => {
    setError(props.initialError ?? null)
  })

  const submit = async (event: Event): Promise<void> => {
    event.preventDefault()
    const cleanCode = code().replace(/\D/g, '').slice(0, 6)
    const cleanName = deviceName().trim() || defaultDeviceName()
    if (cleanCode.length !== 6) {
      setError('Enter the 6-digit pairing code shown by the daemon.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const result = await props.client.pair(cleanCode, cleanName)
      props.onPaired(result.deviceToken)
    } catch (err) {
      if (err instanceof DaemonRpcError) {
        if (err.status === 429) setError('Too many pairing attempts. Wait a moment and retry.')
        else if (err.code === 'forbidden_origin' || err.code === 'forbidden_host')
          setError(
            'This origin or host is blocked by the daemon. Start the daemon with --allowed-origin matching this URL and verify the Host header.'
          )
        else if (err.code === 'cf_access_invalid') setError(err.message)
        else if (err.status === 401 || err.status === 403)
          setError('Invalid or expired pairing code.')
        else setError(err.message)
      } else {
        setError(err instanceof Error ? err.message : 'Unable to reach daemon')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div class="web-pair-screen">
      <form class="web-pair-card" onSubmit={(e) => void submit(e)}>
        <div class="web-pair-brand">
          <OpenPiLogo class="web-pair-logo" aria-label="OpenPi" />
          <h1>Connect to OpenPi Daemon</h1>
          <p>Pair this browser with your running host to access workspaces and live sessions.</p>
        </div>

        <label class="web-pair-field">
          <span>Device name</span>
          <input
            type="text"
            value={deviceName()}
            maxlength={64}
            placeholder="MacBook Browser"
            onInput={(e) => setDeviceName(e.currentTarget.value)}
          />
        </label>

        <label class="web-pair-field">
          <span>6-digit pairing code</span>
          <input
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            class="web-pair-code-input"
            value={code()}
            maxlength={6}
            placeholder="000000"
            onInput={(e) => setCode(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
          />
        </label>

        <Show when={error()}>
          {(msg) => (
            <div class="web-pair-error" role="alert">
              {msg()}
            </div>
          )}
        </Show>

        <button
          type="submit"
          class="button-primary web-pair-submit"
          disabled={submitting() || code().length !== 6}
        >
          {submitting() ? 'Pairing…' : 'Pair device'}
        </button>

        <div class="web-pair-hint">
          Mint a code on the host with <code>openpi pair</code> or start with{' '}
          <code>--print-pair-code</code>.
        </div>
      </form>
    </div>
  )
}
