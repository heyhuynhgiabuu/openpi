import { createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js'
import { Shield, ShieldAlert, Trash2 } from '@/lib/icons'
import type { RemoteTargetSummary, ScanSshHostKeyResult, TestSshTargetResult } from '../../lib/ipc'

interface SshTargetPanelProps {
  target: RemoteTargetSummary
  busy: boolean
  scanResult: ScanSshHostKeyResult | null
  testResult: TestSshTargetResult | null
  remoteCwd: string
  onRemoteCwdChange: (value: string) => void
  onEdit: () => void
  onDelete: () => void
  onScan: () => void
  onAccept: (scan: ScanSshHostKeyResult) => void
  onForget: () => void
  onTest: () => void
  onOpenWorkspace: () => void
}

export function SshTargetPanel(props: SshTargetPanelProps) {
  const [confirmingDelete, setConfirmingDelete] = createSignal(false)
  let deleteTimer: ReturnType<typeof setTimeout> | undefined

  const clearDeleteTimer = () => {
    if (deleteTimer !== undefined) clearTimeout(deleteTimer)
    deleteTimer = undefined
  }
  onCleanup(clearDeleteTimer)

  // A pending confirmation must never carry over to a different target.
  let confirmTargetId: string | null = null
  createTrackedEffect(() => {
    if (props.target.id !== confirmTargetId) {
      confirmTargetId = props.target.id
      clearDeleteTimer()
      setConfirmingDelete(false)
    }
  })

  const handleDeleteClick = () => {
    if (confirmingDelete()) {
      clearDeleteTimer()
      setConfirmingDelete(false)
      props.onDelete()
      return
    }
    setConfirmingDelete(true)
    clearDeleteTimer()
    deleteTimer = setTimeout(() => setConfirmingDelete(false), 3500)
  }

  return (
    <>
      <div class="ssh-detail-head">
        <div>
          <div class="ssh-detail-title">{props.target.label}</div>
          <div class="ssh-detail-subtitle">
            {props.target.user ? `${props.target.user}@` : ''}
            {props.target.host}
            {props.target.port ? `:${props.target.port}` : ''}
            {props.target.detectedPlatform
              ? ` · ${props.target.detectedPlatform.platform}/${props.target.detectedPlatform.arch}`
              : ''}
          </div>
        </div>
        <div class="ssh-detail-actions">
          <button type="button" class="ssh-btn" onClick={props.onEdit} disabled={props.busy}>
            Edit
          </button>
          <button
            type="button"
            class={confirmingDelete() ? 'ssh-btn-danger' : 'ssh-btn ssh-btn-icon'}
            aria-label="Delete target"
            title="Delete target"
            onClick={handleDeleteClick}
            disabled={props.busy}
          >
            {confirmingDelete() ? 'Confirm delete?' : <Trash2 size={13} />}
          </button>
        </div>
      </div>

      <section class="ssh-section">
        <div class="ssh-step-header">
          <span class="ssh-step-num">1</span>
          <span>Verify host key</span>
        </div>
        <div class="ssh-step-body">
          <span class="ssh-status-line">
            {props.target.hostKeyTrusted ? (
              <>
                <Shield size={14} class="ssh-status-ok" />
                <span>Host key trusted</span>
              </>
            ) : (
              <>
                <ShieldAlert size={14} class="ssh-status-warn" />
                <span>Host key not verified</span>
              </>
            )}
          </span>
          <div class="ssh-step-actions">
            <button type="button" class="ssh-btn" onClick={props.onScan} disabled={props.busy}>
              Scan host key
            </button>
            <Show when={props.target.hostKeyTrusted}>
              <button
                type="button"
                class="ssh-btn-quiet"
                onClick={props.onForget}
                disabled={props.busy}
              >
                Forget key
              </button>
            </Show>
          </div>
        </div>

        <Show when={props.scanResult}>
          {(getScan) => (
            <div class="ssh-scan-card">
              <p class="ssh-scan-lead">
                Verify this SHA-256 fingerprint out-of-band before trusting:
              </p>
              <pre class="ssh-fingerprint">{getScan().fingerprints.join('\n')}</pre>
              <Show when={getScan().alreadyTrusted}>
                <p class="ssh-scan-note">
                  A host key is already stored for this target. If the server key changed, click
                  Forget key first.
                </p>
              </Show>
              <div class="ssh-scan-actions">
                <button
                  type="button"
                  class="ssh-btn-primary"
                  onClick={() => props.onAccept(getScan())}
                  disabled={props.busy}
                >
                  Trust this key
                </button>
              </div>
            </div>
          )}
        </Show>
      </section>

      <section class="ssh-section">
        <div class="ssh-step-header">
          <span class="ssh-step-num">2</span>
          <span>Test connection</span>
        </div>
        <div class="ssh-step-body">
          <button
            type="button"
            class="ssh-btn"
            onClick={props.onTest}
            disabled={props.busy || !props.target.hostKeyTrusted}
            title={!props.target.hostKeyTrusted ? 'Verify the host key first' : undefined}
          >
            Test connection
          </button>
          <Show when={!props.target.hostKeyTrusted && !props.testResult}>
            <span class="ssh-step-hint">Verify the host key in step 1 first.</span>
          </Show>
          <Show when={props.testResult}>
            {(getRes) => (
              <span
                class={
                  getRes().ok ? 'ssh-status-ok ssh-test-result' : 'ssh-status-err ssh-test-result'
                }
              >
                {getRes().ok
                  ? `Connected (${getRes().platform?.platform}/${getRes().platform?.arch}, home: ${getRes().platform?.home})`
                  : (getRes().error ?? 'Connection failed')}
              </span>
            )}
          </Show>
        </div>
      </section>

      <section class="ssh-section">
        <div class="ssh-step-header">
          <span class="ssh-step-num">3</span>
          <span>Open folder</span>
        </div>
        <label class="cp-form-label" for="ssh-remote-path">
          Remote folder path
        </label>
        <div class="ssh-open-row">
          <input
            id="ssh-remote-path"
            type="text"
            class="cp-form-input ssh-path-input"
            placeholder="/home/ubuntu/project"
            value={props.remoteCwd}
            onInput={(e) => props.onRemoteCwdChange(e.currentTarget.value)}
          />
          <button
            type="button"
            class="ssh-btn-primary"
            disabled={props.busy || !props.target.hostKeyTrusted || !props.remoteCwd.trim()}
            title={
              !props.target.hostKeyTrusted
                ? 'Verify the host key first'
                : !props.remoteCwd.trim()
                  ? 'Enter a remote folder path'
                  : undefined
            }
            onClick={props.onOpenWorkspace}
          >
            Open workspace
          </button>
        </div>
      </section>
    </>
  )
}
