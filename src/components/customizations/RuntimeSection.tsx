import { Check, RotateCcw } from '@/lib/icons'
import { For, Show, createSignal, onSettled } from 'solid-js'
import {
  AGENT_RUNTIME_OPTIONS,
  DEFAULT_AGENT_RUNTIME,
  RUNTIME_PREF_KEY,
  type AgentRuntime,
  loadAgentRuntime,
  parseAgentRuntime,
} from '../../lib/runtimePreferences'

interface RuntimeSectionProps {
  onError: (message: string) => void
}

export function RuntimeSection(props: RuntimeSectionProps) {
  const [runtime, setRuntime] = createSignal<AgentRuntime>(DEFAULT_AGENT_RUNTIME)
  const [saved, setSaved] = createSignal(false)
  let persistedRuntime: AgentRuntime = DEFAULT_AGENT_RUNTIME
  let reqId = 0
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  onSettled(() => {
    const id = ++reqId
    void loadAgentRuntime()
      .then((value) => {
        if (id !== reqId) return
        persistedRuntime = value
        setRuntime(value)
      })
      .catch((err) => {
        if (id !== reqId) return
        props.onError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      reqId += 1
      if (savedTimer) clearTimeout(savedTimer)
    }
  })

  const saveRuntime = (next: AgentRuntime): void => {
    setRuntime(next)
    const id = ++reqId
    void window.openpi
      .setPref(RUNTIME_PREF_KEY, next)
      .then(() => {
        if (id !== reqId) return
        persistedRuntime = next
        setSaved(true)
        if (savedTimer) clearTimeout(savedTimer)
        savedTimer = setTimeout(() => setSaved(false), 1800)
      })
      .catch((err) => {
        if (id !== reqId) return
        setRuntime(persistedRuntime)
        props.onError(err instanceof Error ? err.message : String(err))
      })
  }

  const isDefault = () => runtime() === DEFAULT_AGENT_RUNTIME

  return (
    <section class="osp-section">
      <div class="osp-section-head">Agent runtime</div>
      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">
            Session runtime
            <Show when={saved()}>
              <span class="osp-saved">
                <Check size={10} /> saved
              </span>
            </Show>
          </div>
          <div class="osp-row-desc">
            Applies when starting or reopening the next session. Durable provides crash-resumable
            SQLite conversations, native streaming, global provider extensions, MCP, codemode, and
            OpenPi&apos;s pre-apply review gate. Third-party extension hooks (tool_call,
            registerTool, commands) and project-local extensions are not loaded on durable — select
            Pi SDK (legacy) if a workspace needs them.
          </div>
        </div>
        <div class="osp-row-right">
          <Show when={!isDefault()}>
            <button
              class="osp-reset-btn"
              type="button"
              onClick={() => saveRuntime(DEFAULT_AGENT_RUNTIME)}
              title="Reset to default"
            >
              <RotateCcw size={11} />
            </button>
          </Show>
          <select
            class="osp-select"
            aria-label="Session runtime"
            value={runtime()}
            onChange={(e) => saveRuntime(parseAgentRuntime(e.currentTarget.value))}
          >
            <For each={AGENT_RUNTIME_OPTIONS}>
              {(option) => <option value={option.value}>{option.label}</option>}
            </For>
          </select>
        </div>
      </div>
    </section>
  )
}
