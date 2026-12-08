import { createMemo, createSignal, createTrackedEffect, onCleanup } from 'solid-js'
import {
  type FileMentionTrigger,
  findFileMentionTrigger,
  removeFileMentionToken,
} from '../../lib/fileMentions'
import type { FffFileResult } from '../../lib/ipc'

/** One delegate offered by the @mention picker. Display-only: authority stays
 * with pi-task's own enforcement, never these labels. */
export interface AgentMentionOption {
  name: string
  description: string
  /** pi-task provenance: bundled agent, user-global, or project-local. */
  source?: 'bundled' | 'user' | 'project'
  readonly?: boolean
  proactive?: boolean
  /** Explicit `tools:` allowlist; absent/empty = the default toolset. */
  tools?: string[]
}

export interface UseComposerMentionsConfig {
  getCwd: () => string | null
  input: () => string
  shellMode: () => boolean
  onInput: (val: string) => void
  attachedPaths: () => Set<string>
  onAddFile: (relPath: string) => void
  getAvailableAgentTypes: () => AgentMentionOption[] | undefined
  textareaEl?: () => HTMLTextAreaElement | undefined
  onCloseOtherPickers: () => void
}

export function useComposerMentions(config: UseComposerMentionsConfig) {
  const [fileMentionOpen, setFileMentionOpen] = createSignal(false)
  const [fileMentionTrigger, setFileMentionTrigger] = createSignal<FileMentionTrigger | null>(null)
  const [fileMentionResults, setFileMentionResults] = createSignal<FffFileResult[]>([])
  const [fileMentionActiveIdx, setFileMentionActiveIdx] = createSignal(0)
  let fileMentionDebounceRef: ReturnType<typeof setTimeout> | null = null

  const [agentMentions, setAgentMentions] = createSignal<AgentMentionOption[]>([])

  const filteredAgents = createMemo(() => {
    const types = config.getAvailableAgentTypes()
    if (!types || types.length === 0) return []
    const trigger = fileMentionTrigger()
    const query = (trigger?.query ?? '').toLowerCase()
    if (!query) return types
    return types.filter(
      (a) => a.name.toLowerCase().includes(query) || a.description.toLowerCase().includes(query)
    )
  })

  const closeFileMentionPicker = () => {
    setFileMentionOpen(false)
    setFileMentionTrigger(null)
    setFileMentionResults([])
    setFileMentionActiveIdx(0)
  }

  const updateFileMentionPicker = (value: string, cursor: number) => {
    const trigger = findFileMentionTrigger(value, cursor)
    if (!trigger || config.shellMode()) {
      closeFileMentionPicker()
      return null
    }

    setFileMentionTrigger(trigger)
    setFileMentionOpen(true)
    setFileMentionActiveIdx(0)
    config.onCloseOtherPickers()
    return trigger
  }

  createTrackedEffect(() => {
    const trigger = fileMentionTrigger()
    if (fileMentionDebounceRef) clearTimeout(fileMentionDebounceRef)
    const cwd = config.getCwd()
    if (!fileMentionOpen() || !trigger || !cwd) return

    const query = trigger.query
    const delay = query.trim() ? 80 : 0
    fileMentionDebounceRef = setTimeout(() => {
      void window.openpi.fff
        .fileSearch(query, 12, cwd)
        .then((items) => setFileMentionResults(items))
        .catch(() => setFileMentionResults([]))
    }, delay)
  })

  onCleanup(() => {
    if (fileMentionDebounceRef) clearTimeout(fileMentionDebounceRef)
  })

  const focusTextareaAt = (cursor: number) => {
    requestAnimationFrame(() => {
      const el = config.textareaEl?.()
      if (!el) return
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`
      el.setSelectionRange(cursor, cursor)
      el.focus()
    })
  }

  const applyFileMention = (file: FffFileResult) => {
    const trigger = fileMentionTrigger()
    if (!trigger) return

    if (!config.attachedPaths().has(file.relativePath)) {
      config.onAddFile(file.relativePath)
    }

    const next = removeFileMentionToken(config.input(), trigger)
    config.onInput(next.text)
    closeFileMentionPicker()
    focusTextareaAt(next.cursor)
  }

  const applyAgentMention = (name: string) => {
    const trigger = fileMentionTrigger()
    if (!trigger) return

    // Add chip state — do NOT insert @name into the input text; the chip IS the visual
    const agentType = config.getAvailableAgentTypes()?.find((a) => a.name === name)
    const description = agentType?.description ?? `${name} subagent`
    setAgentMentions((prev) => {
      if (prev.some((a) => a.name === name)) return prev
      return [
        ...prev,
        {
          name,
          description,
          source: agentType?.source,
          readonly: agentType?.readonly,
        },
      ]
    })

    const next = removeFileMentionToken(config.input(), trigger)
    config.onInput(next.text)
    closeFileMentionPicker()
    focusTextareaAt(next.cursor)
  }

  const removeAgentMention = (name: string) => {
    setAgentMentions((prev) => prev.filter((a) => a.name !== name))
  }

  const clearAgentMentions = () => {
    setAgentMentions([])
  }

  return {
    fileMentionOpen,
    setFileMentionOpen,
    fileMentionTrigger,
    fileMentionResults,
    fileMentionActiveIdx,
    setFileMentionActiveIdx,
    filteredAgents,
    agentMentions,
    updateFileMentionPicker,
    closeFileMentionPicker,
    applyFileMention,
    applyAgentMention,
    removeAgentMention,
    clearAgentMentions,
  }
}
