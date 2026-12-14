import { createSignal, For, onCleanup, onSettled, Show } from 'solid-js'
import { Plus, TerminalSquare, X } from '@/lib/icons'
import type {
  RemoteTargetSummary,
  SaveRemoteTargetRequest,
  ScanSshHostKeyResult,
  TestSshTargetResult,
} from '../../lib/ipc'
import { SshTargetForm } from './SshTargetForm'
import { SshTargetPanel } from './SshTargetPanel'
import { useSshTargets } from './useSshTargets'

interface SshWorkspaceModalProps {
  onClose: () => void
  onOpenRemoteWorkspace: (workspaceKey: string) => void
}

export function SshWorkspaceModal(props: SshWorkspaceModalProps) {
  const [editing, setEditing] = createSignal<'new' | RemoteTargetSummary | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [scanResult, setScanResult] = createSignal<ScanSshHostKeyResult | null>(null)
  const [testResult, setTestResult] = createSignal<TestSshTargetResult | null>(null)
  const list = useSshTargets((message) => setError(message))
  const {
    targets,
    selectedId,
    setSelectedId,
    remoteCwd,
    setRemoteCwd,
    loaded,
    selected,
    loadTargets,
  } = list

  onSettled(() => {
    void loadTargets()
  })

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.onClose()
  }
  document.addEventListener('keydown', onKeyDown)
  onCleanup(() => document.removeEventListener('keydown', onKeyDown))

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
      class="modal-backdrop ssh-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose()
      }}
    >
      <div
        class="modal-sheet ssh-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-modal-title"
      >
        <div class="cp-header ssh-header">
          <div class="ssh-header-title">
            <TerminalSquare size={15} />
            <h2 id="ssh-modal-title" class="cp-title">
              Connect SSH workspace
            </h2>
          </div>
          <button type="button" class="modal-close-btn" aria-label="Close" onClick={props.onClose}>
            <X size={15} />
          </button>
        </div>

        <div class="ssh-body">
          <div class="ssh-target-list">
            <button
              type="button"
              class="ssh-btn ssh-add-target"
              disabled={busy()}
              onClick={() => {
                setEditing('new')
                setError(null)
              }}
            >
              <Plus size={13} />
              <span>Add SSH target</span>
            </button>
            <div class="ssh-target-scroll">
              <For each={targets()}>
                {(t) => (
                  <button
                    type="button"
                    disabled={busy()}
                    class={`ssh-target-item${selectedId() === t.id && !editing() ? ' is-selected' : ''}`}
                    onClick={() => selectTarget(t)}
                  >
                    <span class="ssh-target-label">{t.label}</span>
                    <span class="ssh-target-host">{t.user ? `${t.user}@${t.host}` : t.host}</span>
                  </button>
                )}
              </For>
            </div>
          </div>

          <div class="ssh-detail">
            <Show when={error()}>{(msg) => <div class="ssh-error-banner">{msg()}</div>}</Show>

            <Show
              when={editing()}
              keyed
              fallback={
                <Show
                  when={selected()}
                  fallback={
                    <Show when={loaded() && targets().length === 0}>
                      <SshTargetForm
                        initial={null}
                        busy={busy()}
                        lead="No SSH targets yet. Add a host to get started."
                        showCancel={false}
                        onSave={handleSave}
                        onCancel={() => setEditing(null)}
                      />
                    </Show>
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
                  showCancel={targets().length > 0}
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
