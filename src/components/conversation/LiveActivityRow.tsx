import { type Component, createMemo, createSignal, createTrackedEffect } from 'solid-js'
import { formatWorkDuration } from './TurnWorklog'

export interface LiveActivity {
  kind: 'thinking' | 'tool'
  key: string
  label: string
  startedAt?: number
}

export interface LiveActivityRowProps {
  activity: LiveActivity
}

const MAX_FIRST_SEEN_ENTRIES = 200
const firstSeenTimestamps = new Map<string, number>()

function resolveStartTime(key: string, startedAt?: number): number {
  if (typeof startedAt === 'number' && Number.isFinite(startedAt)) return startedAt
  const existing = firstSeenTimestamps.get(key)
  if (existing !== undefined) return existing
  const now = Date.now()
  if (firstSeenTimestamps.size >= MAX_FIRST_SEEN_ENTRIES) {
    const oldestKey = firstSeenTimestamps.keys().next().value
    if (oldestKey !== undefined) firstSeenTimestamps.delete(oldestKey)
  }
  firstSeenTimestamps.set(key, now)
  return now
}

export function clearLiveActivityTimestampsForTest(): void {
  firstSeenTimestamps.clear()
}

export const LiveActivityRow: Component<LiveActivityRowProps> = (props) => {
  const [now, setNow] = createSignal(Date.now())

  createTrackedEffect(() => {
    const key = props.activity.key
    resolveStartTime(key, props.activity.startedAt)
    setNow(Date.now())
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
      firstSeenTimestamps.delete(key)
    }
  })

  const startMs = createMemo(() => resolveStartTime(props.activity.key, props.activity.startedAt))

  const elapsedSec = createMemo(() => Math.max(0, Math.floor((now() - startMs()) / 1000)))

  const labelText = createMemo(() => {
    const sec = elapsedSec()
    const dur = sec > 0 ? formatWorkDuration(sec * 1000) : ''
    if (props.activity.kind === 'thinking') {
      return dur ? `Thinking for ${dur}` : 'Thinking…'
    }
    return dur ? `Running ${props.activity.label} · ${dur}` : `Running ${props.activity.label}…`
  })

  return (
    <div class="live-activity-row" role="status" aria-live="polite">
      <span class="live-activity-dot pulse" aria-hidden="true" />
      <span class="live-activity-label">{labelText()}</span>
    </div>
  )
}
