import { createTrackedEffect, Show } from 'solid-js'
import { Button } from '../ui/button'

export interface McpStdioConfirmTarget {
  readonly title: string
  readonly name: string
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly actionNote: string
}

const SECRET_FLAG_RE = /^(--?(?:token|api[-_]?key|secret|password|auth|bearer)[^=]*=)(.+)$/i
const SECRET_VALUE_RE = /^(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|Bearer\s+\S+)$/i
const SECRET_FLAG_NAME_RE = /^--?(?:token|api[-_]?key|secret|password|auth|bearer)$/i

export function scrubStdioCommand(command: string, args: readonly string[] = []): string {
  const scrubbedArgs: string[] = []
  let redactNext = false
  for (const arg of args) {
    if (redactNext) {
      scrubbedArgs.push('[REDACTED]')
      redactNext = false
      continue
    }
    if (SECRET_FLAG_NAME_RE.test(arg)) {
      scrubbedArgs.push(arg)
      redactNext = true
      continue
    }
    const flagMatch = SECRET_FLAG_RE.exec(arg)
    if (flagMatch) {
      scrubbedArgs.push(`${flagMatch[1]}[REDACTED]`)
      continue
    }
    scrubbedArgs.push(
      arg
        .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
        .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-[REDACTED]')
        .replace(SECRET_VALUE_RE, '[REDACTED]')
    )
  }
  const full = [command, ...scrubbedArgs].join(' ')
  return full.length > 300 ? `${full.slice(0, 299)}…` : full
}

interface McpStdioConfirmDialogProps {
  target: McpStdioConfirmTarget | null
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function McpStdioConfirmDialog(props: McpStdioConfirmDialogProps) {
  createTrackedEffect(() => {
    if (!props.target) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !props.busy) props.onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  return (
    <Show when={props.target}>
      {(target) => (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mcp-stdio-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !props.busy) props.onCancel()
          }}
        >
          <div class="w-full max-w-md rounded-[var(--r-lg)] border border-[var(--hairline-strong)] bg-[var(--surface-card)] p-4 shadow-xl">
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
