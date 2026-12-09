import { Show } from 'solid-js'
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
  return (
    <>
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="text-sm font-semibold">{props.target.label}</div>
          <div class="text-xs opacity-70">
            {props.target.user ? `${props.target.user}@` : ''}
            {props.target.host}
            {props.target.port ? `:${props.target.port}` : ''}
            {props.target.detectedPlatform
              ? ` · ${props.target.detectedPlatform.platform}/${props.target.detectedPlatform.arch}`
              : ''}
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="rounded border border-[var(--border)] px-2 py-1 text-xs"
            onClick={props.onEdit}
            disabled={props.busy}
          >
            Edit
          </button>
          <button
            type="button"
            class="rounded border border-[var(--border)] p-1 text-red-400"
            title="Delete target"
            onClick={props.onDelete}
            disabled={props.busy}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div class="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)]/40 p-3">
        <div class="mb-2 flex items-center justify-between text-xs">
          <span class="flex items-center gap-1.5 font-medium">
            {props.target.hostKeyTrusted ? (
              <>
                <Shield size={14} class="text-emerald-400" />
                <span>Host key trusted</span>
              </>
            ) : (
              <>
                <ShieldAlert size={14} class="text-amber-400" />
                <span>Host key not verified</span>
              </>
            )}
          </span>
          <div class="flex gap-1.5">
            <button
              type="button"
              class="rounded border border-[var(--border)] px-2 py-1 text-xs"
              onClick={props.onScan}
              disabled={props.busy}
            >
              Scan Host Key
            </button>
            <Show when={props.target.hostKeyTrusted}>
              <button
                type="button"
                class="rounded border border-[var(--border)] px-2 py-1 text-xs text-amber-300"
                onClick={props.onForget}
                disabled={props.busy}
              >
                Forget Host Key
              </button>
            </Show>
          </div>
        </div>

        <Show when={props.scanResult}>
          {(getScan) => (
            <div class="mt-2 flex flex-col gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
              <p class="font-medium text-amber-200">
                Verify this SHA-256 fingerprint out-of-band before trusting:
              </p>
              <pre class="overflow-x-auto rounded bg-black/30 p-2 font-mono text-[11px]">
                {getScan().fingerprints.join('\n')}
              </pre>
              <Show when={getScan().alreadyTrusted}>
                <p class="text-[11px] text-amber-300">
                  A host key is already stored for this target. If the server key changed, click
                  Forget Host Key first.
                </p>
              </Show>
              <div class="flex justify-end">
                <button
                  type="button"
                  class="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                  onClick={() => props.onAccept(getScan())}
                  disabled={props.busy}
                >
                  Trust Host Key
                </button>
              </div>
            </div>
          )}
        </Show>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded border border-[var(--border)] px-3 py-1.5 text-xs"
          onClick={props.onTest}
          disabled={props.busy || !props.target.hostKeyTrusted}
        >
          Test Connection
        </button>
        <Show when={props.testResult}>
          {(getRes) => (
            <span class={`text-xs ${getRes().ok ? 'text-emerald-400' : 'text-red-400'}`}>
              {getRes().ok
                ? `Connected (${getRes().platform?.platform}/${getRes().platform?.arch}, home: ${getRes().platform?.home})`
                : (getRes().error ?? 'Connection failed')}
            </span>
          )}
        </Show>
      </div>

      <div class="flex flex-col gap-1.5 pt-1">
        <label class="text-xs opacity-75">Remote folder path</label>
        <div class="flex gap-2">
          <input
            type="text"
            class="flex-1 rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono text-xs"
            placeholder="/home/ubuntu/project"
            value={props.remoteCwd}
            onInput={(e) => props.onRemoteCwdChange(e.currentTarget.value)}
          />
          <button
            type="button"
            class="rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
            disabled={props.busy || !props.target.hostKeyTrusted || !props.remoteCwd.trim()}
            onClick={props.onOpenWorkspace}
          >
            Open Remote Workspace
          </button>
        </div>
      </div>
    </>
  )
}
