export function formatSlashCommandInput(commandName: string): string {
  const trimmed = commandName.trim()
  const slashName = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return `${slashName} `
}

export function focusComposerTextarea(
  getEl: (() => HTMLTextAreaElement | undefined) | undefined,
  resize: boolean
): void {
  requestAnimationFrame(() => {
    const el = getEl?.()
    if (!el || (!resize && el.value.length === 0)) return
    if (resize) {
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    }
    el.setSelectionRange(el.value.length, el.value.length)
    el.focus()
  })
}

export function truncate(s: string, max = 36): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

// Thinking levels supported by Pi — matches ModelThinkingLevel union in pi-ai
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
