import { type Component, createSignal, onCleanup, onSettled, Show } from 'solid-js'
import type { SessionStats } from '../../lib/ipc'
import type { RunUsage } from '../../lib/runUsage'

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function formatCost(cost: number): string {
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  if (cost < 1) return `$${cost.toFixed(3)}`
  return `$${cost.toFixed(2)}`
}

export const ContextUsageButton: Component<{ percent: number; stats?: SessionStats | null }> = (
  props
) => {
  const [open, setOpen] = createSignal(false)
  let btnRef: HTMLButtonElement | undefined
  let popoverRef: HTMLDivElement | undefined

  const r = 7
  const circ = 2 * Math.PI * r
  const dash = () => (circ * Math.min(props.percent, 100)) / 100
  const isHigh = () => props.percent >= 80
  const isMedium = () => props.percent >= 50 && props.percent < 80
  const display = () => Math.round(props.percent)

  const toggle = () => {
    if (!props.stats) return
    setOpen((prev) => !prev)
  }

  const close = (e: MouseEvent) => {
    if (
      popoverRef &&
      !popoverRef.contains(e.target as Node) &&
      btnRef &&
      !btnRef.contains(e.target as Node)
    ) {
      setOpen(false)
    }
  }

  onSettled(() => {
    document.addEventListener('mousedown', close)
  })
  onCleanup(() => {
    document.removeEventListener('mousedown', close)
  })

  const totalTokens = () => (props.stats?.inputTokens ?? 0) + (props.stats?.outputTokens ?? 0)
  const pct = () => props.percent
  // contextTokens/contextWindow come from contextUsage — current context window fill
  // (what Pi TUI shows), NOT cumulative session totals.
  const contextUsed = () => props.stats?.contextTokens ?? totalTokens()
  const contextMax = () =>
    props.stats?.contextWindow ?? (pct() > 0 ? Math.round(contextUsed() / (pct() / 100)) : 0)
  const contextAvail = () => Math.max(0, contextMax() - contextUsed())

  return (
    <div class="ctx-usage-wrap">
      <button
        ref={btnRef}
        type="button"
        class={`ctx-usage-btn${isHigh() ? ' is-high' : isMedium() ? ' is-medium' : ''}${isHigh() ? ' ctx-usage-pulse' : ''}`}
        title={`Context window: ${display()}% used`}
        aria-label={`Context window ${display()}% used`}
        onClick={toggle}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
          {/* track */}
          <circle
            cx="9"
            cy="9"
            r={r}
            stroke="currentColor"
            stroke-width="2"
            stroke-opacity="0.18"
          />
          {/* fill arc */}
          <circle
            cx="9"
            cy="9"
            r={r}
            stroke="currentColor"
            stroke-width="2"
            stroke-dasharray={`${dash()} ${circ - dash()}`}
            stroke-dashoffset={circ * 0.25}
            /* start at top */
            stroke-linecap="round"
          />
        </svg>
        <span class="ctx-usage-label">{display()}%</span>
      </button>

      <Show when={open() && props.stats}>
        <div ref={popoverRef} class="ctx-popover">
          <div class="ctx-pop-header">Context window</div>

          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Tokens</span>
            <span class="ctx-pop-value">{formatNumber(totalTokens())}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Input</span>
            <span class="ctx-pop-value">{formatNumber(props.stats!.inputTokens)}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Output</span>
            <span class="ctx-pop-value">{formatNumber(props.stats!.outputTokens)}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Cache read</span>
            <span class="ctx-pop-value">{formatNumber(props.stats!.cacheReadTokens)}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Cache write</span>
            <span class="ctx-pop-value">{formatNumber(props.stats!.cacheWriteTokens)}</span>
          </div>

          <div class="ctx-pop-divider" />

          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Cost</span>
            <span class="ctx-pop-value">{formatCost(props.stats!.cost)}</span>
          </div>
          <Show when={props.stats?.cacheHitRate != null}>
            <div class="ctx-pop-row">
              <span class="ctx-pop-label">Cache hit</span>
              <span class="ctx-pop-value">
                {((props.stats?.cacheHitRate ?? 0) * 100).toFixed(1)}%
              </span>
            </div>
          </Show>
          <Show when={(props.stats?.turns ?? 0) > 0}>
            <div class="ctx-pop-row">
              <span class="ctx-pop-label">Turns</span>
              <span class="ctx-pop-value">
                {props.stats?.turns ?? 0} ({props.stats?.toolCalls ?? 0} tools
                {props.stats?.toolCallsPerTurn != null
                  ? `, ${props.stats.toolCallsPerTurn.toFixed(1)}/t`
                  : ''}
                )
              </span>
            </div>
          </Show>
          <Show when={(props.stats?.subagentCount ?? 0) > 0}>
            <div class="ctx-pop-row">
              <span class="ctx-pop-label">Subagents</span>
              <span class="ctx-pop-value">
                {props.stats?.subagentCount ?? 0} · {formatNumber(props.stats?.subagentTokens ?? 0)}{' '}
                · {formatCost(props.stats?.subagentCost ?? 0)}
              </span>
            </div>
          </Show>
          <Show when={props.stats?.systemPromptChars != null}>
            <div
              class="ctx-pop-row"
              title={Object.entries(props.stats?.systemSections ?? {})
                .sort((a, b) => b[1] - a[1])
                .map(([name, chars]) => `${name}: ${formatNumber(chars)}c`)
                .join(', ')}
            >
              <span class="ctx-pop-label">Prompt</span>
              <span class="ctx-pop-value">
                ~{formatNumber(Math.round((props.stats?.systemPromptChars ?? 0) / 4))} tok ·{' '}
                {props.stats?.declaredToolCount ?? 0} tools
              </span>
            </div>
          </Show>

          <div class="ctx-pop-divider" />

          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Used</span>
            <span class="ctx-pop-value">{formatNumber(contextUsed())}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Available</span>
            <span class="ctx-pop-value">{formatNumber(contextAvail())}</span>
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Window</span>
            <span class="ctx-pop-value">{formatNumber(contextMax())}</span>
          </div>

          <div class="ctx-pop-usage-bar">
            <div class="ctx-pop-usage-fill" style={{ width: `${Math.min(pct(), 100)}%` }} />
          </div>
          <div class="ctx-pop-row">
            <span class="ctx-pop-label">Usage</span>
            <span class="ctx-pop-value">{pct().toFixed(1)}%</span>
          </div>
        </div>
      </Show>
    </div>
  )
}

export const TpsBadge: Component<{ tps: number }> = (props) => (
  <span class="composer-tps-badge" title={`Last run TPS: ${props.tps.toFixed(1)} tokens/second`}>
    TPS {props.tps.toFixed(1)}
  </span>
)

/**
 * Live token/cost totals for the current agent run, updated on every
 * `turn_end`. Stays visible after the run finishes until the next one starts.
 */
export const RunUsageBadge: Component<{ usage: RunUsage; streaming: boolean }> = (props) => (
  <span
    class={`composer-run-usage-badge${!props.streaming ? ' is-idle' : ''}`}
    title={`${props.streaming ? 'This run' : 'Last run'}: ${props.usage.turns} turn(s) · ${props.usage.total.toLocaleString()} tokens · ${formatCost(props.usage.cost)}`}
  >
    <span>{props.usage.turns}t</span>
    <span>{formatNumber(props.usage.total)} tok</span>
    <Show when={props.usage.cost > 0}>
      <span>{formatCost(props.usage.cost)}</span>
    </Show>
  </span>
)
