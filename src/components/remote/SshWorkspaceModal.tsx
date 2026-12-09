import { createSignal, For, onSettled, Show } from 'solid-js'
import { Globe, Plus, X } from '@/lib/icons'
import type {
  RemoteTargetSummary,
  SaveRemoteTargetRequest,
  ScanSshHostKeyResult,
  TestSshTargetResult,
} from '../../lib/ipc'
import { SshTargetForm } from './SshTargetForm'
import { SshTargetPanel } from './SshTargetPanel'

interface SshWorkspaceModalProps {
  onClose: () => void
  onOpenRemoteWorkspace: (workspaceKey: string) => void
}

export function SshWorkspaceModal(props: SshWorkspaceModalProps) {
  const [targets, setTargets] = createSignal<RemoteTargetSummary[]>([])
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [editing, setEditing] = createSignal<'new' | RemoteTargetSummary | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [scanResult, setScanResult] = createSignal<ScanSshHostKeyResult | null>(null)
  const [testResult, setTestResult] = createSignal<TestSshTargetResult | null>(null)
  const [remoteCwd, setRemoteCwd] = createSignal('')

  const selected = () => targets().find((t) => t.id === selectedId()) ?? null

  const loadTargets = async (preferId?: string) => {
    try {
      const list = await window.openpi.listRemoteTargets()
      setTargets(list)
      const nextId = preferId ?? selectedId() ?? list[0]?.id ?? null
      setSelectedId(list.some((t) => t.id === nextId) ? nextId : (list[0]?.id ?? null))
      const cur = list.find((t) => t.id === nextId)
      if (cur?.detectedPlatform?.home && !remoteCwd()) setRemoteCwd(cur.detectedPlatform.home)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  onSettled(() => {
    void loadTargets()
  })

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const selectTarget = (target: RemoteTargetSummary) => {
    setSelectedId(target.id)
    setEditing(null)
    setScanResult(null)
    setTestResult(null)
    setError(null)
    setRemoteCwd(target.detectedPlatform?.home ?? '')
  }

  const handleSave = (input: SaveRemoteTargetRequest) =>
    runAction(async () => {
      const saved = await window.openpi.saveRemoteTarget(input)
      setEditing(null)
      setScanResult(null)
      setTestResult(null)
      setRemoteCwd(saved.detectedPlatform?.home ?? '')
      await loadTargets(saved.id)
    })

  const handleDelete = (id: string) =>
    runAction(async () => {
      await window.openpi.deleteRemoteTarget(id)
      setScanResult(null)
      setTestResult(null)
      await loadTargets()
    })

  const handleScan = (id: string) =>
    runAction(async () => {
      setScanResult(null)
      setScanResult(await window.openpi.scanSshHostKey(id))
    })

  const handleAccept = (scan: ScanSshHostKeyResult) =>
    runAction(async () => {
      await window.openpi.acceptSshHostKey({ id: scan.targetId, lines: scan.lines })
      setScanResult(null)
      await loadTargets(scan.targetId)
    })

  const handleForget = (id: string) =>
    runAction(async () => {
      await window.openpi.forgetSshHostKey(id)
      setScanResult(null)
      setTestResult(null)
      await loadTargets(id)
    })

  const handleTest = (id: string) =>
    runAction(async () => {
      setTestResult(null)
      const res = await window.openpi.testSshTarget(id)
      setTestResult(res)
      if (res.ok && res.platform?.home && !remoteCwd()) setRemoteCwd(res.platform.home)
      await loadTargets(id)
    })

  const handleOpenWorkspace = () =>
    runAction(async () => {
      const target = selected()
      if (!target) return
      const res = await window.openpi.addRemoteWorkspace({
        targetId: target.id,
        remoteCwd: remoteCwd().trim(),
      })
      props.onOpenRemoteWorkspace(res.workspaceKey)
      props.onClose()
    })

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Connect SSH Workspace"
    >
      <div class="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl">
        <div class="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <div class="flex items-center gap-2 text-sm font-semibold">
            <Globe size={15} />
            <span>SSH Remote Workspaces (Phase 9.1)</span>
          </div>
          <button
            type="button"
            class="rounded p-1 opacity-70 hover:opacity-100"
            onClick={props.onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div class="grid min-h-[360px] flex-1 grid-cols-[210px_1fr] overflow-hidden">
          <div class="flex flex-col border-r border-[var(--border)] p-2.5">
            <button
              type="button"
              class="mb-2 flex items-center justify-center gap-1.5 rounded border border-[var(--border)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-elevated)] disabled:opacity-40"
              disabled={busy()}
              onClick={() => {
                setEditing('new')
                setError(null)
              }}
            >
              <Plus size={13} />
              <span>Add SSH target</span>
            </button>
            <div class="flex flex-1 flex-col gap-1 overflow-y-auto">
              <For
                each={targets()}
                fallback={<p class="px-2 py-4 text-xs opacity-60">No SSH targets saved.</p>}
              >
                {(t) => (
                  <button
                    type="button"
                    disabled={busy()}
                    class={`flex flex-col items-start rounded px-2.5 py-2 text-left text-xs disabled:opacity-50 ${
                      selectedId() === t.id && !editing()
                        ? 'bg-[var(--bg-elevated)] font-medium'
                        : 'hover:bg-[var(--bg-elevated)]/60'
                    }`}
                    onClick={() => selectTarget(t)}
                  >
                    <span class="w-full truncate">{t.label}</span>
                    <span class="w-full truncate text-[11px] opacity-60">
                      {t.user ? `${t.user}@${t.host}` : t.host}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </div>

          <div class="flex flex-col gap-3 overflow-y-auto p-4">
            <Show when={error()}>
              {(msg) => (
                <div class="rounded border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-300">
                  {msg()}
                </div>
              )}
            </Show>

            <Show
              when={editing()}
              keyed
              fallback={
                <Show
                  when={selected()}
                  fallback={
                    <p class="text-xs opacity-60">
                      Select or add an SSH target to connect a remote workspace.
                    </p>
                  }
                >
                  {(getTarget) => (
                    <SshTargetPanel
                      target={getTarget()}
                      busy={busy()}
                      scanResult={scanResult()}
                      testResult={testResult()}
                      remoteCwd={remoteCwd()}
                      onRemoteCwdChange={setRemoteCwd}
                      onEdit={() => setEditing(getTarget())}
                      onDelete={() => void handleDelete(getTarget().id)}
                      onScan={() => void handleScan(getTarget().id)}
                      onAccept={(scan) => void handleAccept(scan)}
                      onForget={() => void handleForget(getTarget().id)}
                      onTest={() => void handleTest(getTarget().id)}
                      onOpenWorkspace={() => void handleOpenWorkspace()}
                    />
                  )}
                </Show>
              }
            >
              {(editTarget) => (
                <SshTargetForm
                  initial={editTarget === 'new' ? null : editTarget}
                  busy={busy()}
                  onSave={handleSave}
                  onCancel={() => setEditing(null)}
                />
              )}
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}
