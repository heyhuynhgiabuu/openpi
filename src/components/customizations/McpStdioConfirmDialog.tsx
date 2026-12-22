import { createTrackedEffect, Show } from 'solid-js'
import { scrubStdioCommand } from '../../lib/mcpStdioScrub'
import { Button } from '../ui/button'

export { scrubStdioCommand }

export interface McpStdioConfirmTarget {
  readonly title: string
  readonly name: string
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly actionNote: string
}

interface McpStdioConfirmDialogProps {
  target: McpStdioConfirmTarget | null
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function McpStdioConfirmDialog(props: McpStdioConfirmDialogProps) {
  let dialogEl: HTMLDivElement | undefined

  createTrackedEffect(() => {
    if (!props.target) return
    let active = true
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    queueMicrotask(() => {
      if (active) dialogEl?.focus()
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !props.busy) {
        event.preventDefault()
        props.onCancel()
        return
      }
      if (event.key === 'Tab' && dialogEl) {
        const focusables = [...dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
        if (focusables.length === 0) {
          event.preventDefault()
          dialogEl.focus()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const current = document.activeElement
        if (event.shiftKey) {
          if (current === first || current === dialogEl || !dialogEl.contains(current)) {
            event.preventDefault()
            last.focus()
          }
        } else if (current === last || !dialogEl.contains(current)) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      active = false
      document.removeEventListener('keydown', onKeyDown)
      if (prevFocused?.isConnected) prevFocused.focus()
    }
  })

  return (
    <Show when={props.target}>
      {(target) => (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !props.busy) props.onCancel()
          }}
        >
          <div
            ref={dialogEl}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-stdio-confirm-title"
            tabindex={-1}
            class="w-full max-w-md rounded-[var(--r-lg)] border border-[var(--hairline-strong)] bg-[var(--surface-card)] p-4 shadow-xl outline-none"
          >
            <h3 id="mcp-stdio-confirm-title" class="text-sm font-semibold text-[var(--ink)]">
              {target().title}
            </h3>
            <p class="mt-2 text-xs text-[var(--ink-soft)]">
              Allow the daemon host to run local MCP server <strong>{target().name}</strong>?
            </p>
            <div class="mt-3 space-y-2 rounded-[var(--r-md)] border border-[var(--hairline)] bg-[var(--surface-soft)] p-2.5 text-xs">
              <div>
                <div class="text-[11px] text-[var(--ink-muted)]">Command</div>
                <code class="mt-0.5 block break-all font-mono text-[var(--ink)]">
                  {scrubStdioCommand(target().command, target().args)}
                </code>
              </div>
              <Show when={target().cwd}>
                {(cwd) => (
                  <div>
                    <div class="text-[11px] text-[var(--ink-muted)]">Working directory</div>
                    <code class="mt-0.5 block break-all font-mono text-[var(--ink)]">{cwd()}</code>
                  </div>
                )}
              </Show>
            </div>
            <p class="mt-3 text-xs text-[var(--ink-muted)]">{target().actionNote}</p>
            <div class="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={props.busy}
                onClick={props.onCancel}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={props.busy}
                onClick={props.onConfirm}
              >
                Allow &amp; continue
              </Button>
            </div>
          </div>
        </div>
      )}
    </Show>
  )
}
