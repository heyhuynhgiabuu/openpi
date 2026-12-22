import { ChevronDown, ChevronRight, CircleAlert, Loader2 } from '@/lib/icons'
import type { JSX } from '@solidjs/web'
import { type Component, Show } from 'solid-js'

export function readStrArg(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  return typeof val === 'string' ? val.trim() : ''
}

export function fileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').pop() || filePath
}

export const ToolRowStatusIcon: Component<{
  isError?: boolean
  streaming?: boolean
  fallback?: JSX.Element
}> = (props) => (
  <Show
    when={props.isError && !props.streaming}
    fallback={
      <Show when={props.streaming} fallback={props.fallback}>
        <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
      </Show>
    }
  >
    <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
  </Show>
)

export const ToolFailedBadge: Component<{
  show: boolean
  hint: string | null
}> = (props) => (
  <Show when={props.show}>
    <span class="tool-failed-pill">Failed</span>
    <Show when={props.hint}>{(hint) => <span class="tool-error-hint">{hint()}</span>}</Show>
  </Show>
)

export const ToolChevron: Component<{ open: boolean }> = (props) => (
  <span class="tool-chevron" data-open={props.open ? 'true' : 'false'} aria-hidden="true">
    <Show when={props.open} fallback={<ChevronRight size={13} />}>
      <ChevronDown size={13} />
    </Show>
  </span>
)
