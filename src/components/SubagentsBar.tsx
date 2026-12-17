import { Bot, CheckCircle2, CircleAlert, Loader2, Square } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, onCleanup, Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../lib/ipc'
import { formatSubagentModelBadge } from '../lib/subagentDisplay'
import { formatTaskDurationMs } from '../lib/taskToolHelpers'
import {
  isSubagentFailed,
  isSubagentWorking,
  subagentDisplayName,
} from './workbench/RightPanelOverview'

export interface SubagentsBarProps {
  subagents?: readonly OpenPiSubagentNode[]
  onOpenSubagent?: (childConversationId: number) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
}

const SETTLE_MS = 250

/**
 * Compact single-pill subagents bar above the Composer (modeled on upstream Pi `p4`
 * `SubagentsBar`): appears only when a subagent is running or an active background subagent
 * exists, and opens a bounded popover list on click.
 */
export function SubagentsBar(props: SubagentsBarProps) {
  const inspectable = createMemo(() =>
    (props.subagents ?? []).filter((node) => node.childConversationIds.length > 0)
  )
  const working = createMemo(() => inspectable().filter((node) => isSubagentWorking(node)))
  const failed = createMemo(() =>
    inspectable().filter((node) => !isSubagentWorking(node) && isSubagentFailed(node))
  )
  const completed = createMemo(() =>
    inspectable().filter((node) => !isSubagentWorking(node) && !isSubagentFailed(node))
  )
  const activeBackground = createMemo(() =>
    inspectable().filter((node) => node.background && node.status !== 'stopped')
  )
  const shouldShow = createMemo(() => working().length > 0 || activeBackground().length > 0)

  const [open, setOpen] = createSignal(false)
  const [settledWorking, setSettledWorking] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const [stoppingId, setStoppingId] = createSignal<number | null>(null)
  const [stopError, setStopError] = createSignal<string | null>(null)
  let wrapRef: HTMLDivElement | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined

  createTrackedEffect(() => {
    if (working().length === 0) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(tick)
  })
  onCleanup(() => {
    if (settleTimer) clearTimeout(settleTimer)
  })

  createTrackedEffect(() => {
    const busy = working().length > 0
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = undefined
    }
    if (busy) {
      setSettledWorking(true)
      return
    }
    settleTimer = setTimeout(() => setSettledWorking(false), SETTLE_MS)
  })

  createTrackedEffect(() => {
    if (!shouldShow()) setOpen(false)
  })

  createTrackedEffect(() => {
    if (!open()) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && wrapRef?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  const pillLabel = createMemo(() => {
    const runningList = working()
    if (runningList.length === 1) return `${subagentDisplayName(runningList[0])} · running`
    if (runningList.length > 1) return `Subagents · ${runningList.length} running`
    const bgList = activeBackground()
    if (bgList.length === 1) return `${subagentDisplayName(bgList[0])} · background`
    return `Subagents · ${bgList.length}`
  })

  const handleStop = async (node: OpenPiSubagentNode, event: MouseEvent) => {
    event.stopPropagation()
    const childId = node.childConversationIds[0]
    if (!props.onStopSubagent || (node.name === undefined && childId === undefined)) return
    const label = subagentDisplayName(node)
    if (!window.confirm(`Stop background subagent "${label}"?`)) return
    setStoppingId(node.taskId)
    setStopError(null)
    try {
      await props.onStopSubagent(
        childId !== undefined ? { childConversationId: childId } : { name: node.name }
      )
    } catch (err) {
      setStopError(err instanceof Error ? err.message : String(err))
    } finally {
      setStoppingId(null)
    }
  }

  const renderRow = (node: OpenPiSubagentNode) => {
    const childId = node.childConversationIds[0]
    const busy = () => isSubagentWorking(node)
    const err = () => !busy() && isSubagentFailed(node)
    const modelBadge = () => formatSubagentModelBadge(node.model, node.thinkingLevel)
    const fallbackTitle = () =>
      node.failoverTrail?.length
        ? `Fallback after: ${node.failoverTrail.map((f) => `${f.model} (${f.reason})`).join('; ')}`
        : node.model
    return (
      <div class="subagents-bar-row">
        <button
          type="button"
          class="subagents-bar-item"
          title={node.taskPreview ?? subagentDisplayName(node)}
          onClick={() => {
            setOpen(false)
            if (childId !== undefined) props.onOpenSubagent?.(childId)
          }}
        >
          <Show
            when={busy()}
            fallback={
              <Show
                when={err()}
                fallback={<CheckCircle2 size={13} class="rp-overview-done-icon" />}
              >
                <CircleAlert size={13} class="subagents-bar-err-icon" />
              </Show>
            }
          >
            <Loader2 size={13} class="rp-overview-spinner" />
          </Show>
          <span class="subagents-bar-item-name">{subagentDisplayName(node)}</span>
          <Show when={modelBadge()}>
            {(badge) => (
              <span
                class={`subagent-model-pill${node.failoverTrail?.length ? ' is-fallback' : ''}`}
                title={fallbackTitle()}
              >
                {badge()}
              </span>
            )}
          </Show>
          <Show when={node.background}>
            <span class="rp-overview-bg-pill">bg</span>
          </Show>
          <Show when={busy() && node.startedAt !== undefined}>
            <span class="subagents-bar-item-meta">
              {formatTaskDurationMs(Math.max(0, now() - (node.startedAt ?? now())))}
            </span>
          </Show>
        </button>
        <Show when={node.background && node.status !== 'stopped' && props.onStopSubagent}>
          <button
            type="button"
            class="subagents-bar-stop"
            disabled={stoppingId() === node.taskId}
            aria-label={`Stop ${subagentDisplayName(node)}`}
            onClick={(event) => void handleStop(node, event)}
          >
            <Square size={10} />
            <span>{stoppingId() === node.taskId ? 'Stopping…' : 'Stop'}</span>
          </button>
        </Show>
      </div>
    )
  }

  return (
    <Show when={shouldShow()}>
      <div ref={wrapRef} class="subagents-bar">
        <button
          type="button"
          class={`subagents-bar-pill${settledWorking() ? ' is-working' : ''}`}
          aria-expanded={open() ? 'true' : 'false'}
          onClick={() => setOpen((prev) => !prev)}
        >
          <Show when={settledWorking()} fallback={<Bot size={13} aria-hidden="true" />}>
            <Loader2 size={13} class="rp-overview-spinner" aria-hidden="true" />
          </Show>
          <span>{pillLabel()}</span>
          <Show when={failed().length > 0}>
            <span class="subagents-bar-failed-pill">{`${failed().length} failed`}</span>
          </Show>
        </button>

        <Show when={open()}>
          <div class="subagents-bar-popover" role="region" aria-label="Session subagents">
            <Show when={stopError()}>
              {(msg) => <div class="subagents-bar-error">{msg()}</div>}
            </Show>
            <Show when={working().length > 0}>
              <div class="subagents-bar-heading">Working</div>
              <For each={working()}>{renderRow}</For>
            </Show>
            <Show when={failed().length > 0}>
              <div class="subagents-bar-heading">Failed</div>
              <For each={failed()}>{renderRow}</For>
            </Show>
            <Show when={completed().length > 0}>
              <div class="subagents-bar-heading">Completed</div>
              <For each={completed()}>{renderRow}</For>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
