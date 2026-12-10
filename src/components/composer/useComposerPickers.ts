import fuzzysort from 'fuzzysort'
import { createMemo, createSignal, createTrackedEffect, onSettled } from 'solid-js'
import { mergeSlashCommandsForPicker } from '../../lib/composerSlashCommands'
import type { CoreSlashCommand } from '../../lib/coreCommands'
import { findCoreCommand } from '../../lib/coreCommands'
import type { FileMentionTrigger } from '../../lib/fileMentions'
import type { FffFileResult, SkillItem, SlashCommandItem } from '../../lib/ipc'
import { formatSlashCommandInput } from './helpers'
import type { SlashCommand } from './types'
import { type AgentMentionOption, useComposerMentions } from './useComposerMentions'

export type { AgentMentionOption } from './useComposerMentions'

export interface ComposerPickers {
  /** Slash command picker */
  slashOpen: () => boolean
  slashQuery: () => string
  slashActiveIdx: () => number
  setSlashActiveIdx: (idx: number | ((prev: number) => number)) => void
  setSlashQuery: (q: string | ((prev: string) => string)) => void
  filteredCmds: () => SlashCommand[]
  applySlashCommand: (cmd: SlashCommand) => void
  setSlashOpen: (v: boolean | ((prev: boolean) => boolean)) => void

  /** Skill picker */
  skillOpen: () => boolean
  skillQuery: () => string
  skillActiveIdx: () => number
  setSkillActiveIdx: (idx: number | ((prev: number) => number)) => void
  setSkillQuery: (q: string | ((prev: string) => string)) => void
  filteredSkills: () => SkillItem[]
  applySkill: (skill: SkillItem) => void
  setSkillOpen: (v: boolean | ((prev: boolean) => boolean)) => void

  /** File mention picker */
  fileMentionOpen: () => boolean
  fileMentionTrigger: () => FileMentionTrigger | null
  fileMentionResults: () => FffFileResult[]
  fileMentionActiveIdx: () => number
  setFileMentionActiveIdx: (idx: number | ((prev: number) => number)) => void
  filteredAgents: () => AgentMentionOption[]
  agentMentions: () => AgentMentionOption[]

  updateFileMentionPicker: (value: string, cursor: number) => FileMentionTrigger | null
  closeFileMentionPicker: () => void
  applyFileMention: (file: FffFileResult) => void
  applyAgentMention: (name: string) => void
  removeAgentMention: (name: string) => void
  clearAgentMentions: () => void
}

interface UseComposerPickersConfig {
  cwd: () => string | null
  input: () => string
  shellMode: () => boolean
  onInput: (val: string) => void
  attachedPaths: () => Set<string>
  onAddFile: (relPath: string) => void
  onAddSkill: (skill: SkillItem) => void
  availableAgentTypes?: () => AgentMentionOption[] | undefined
  textareaEl?: () => HTMLTextAreaElement | undefined
  /** OpenPi core slash commands. Intercepted before session command dispatch. */
  coreCommands?: () => CoreSlashCommand[]
}

export function useComposerPickers(config: UseComposerPickersConfig): ComposerPickers {
  // ─ Slash command picker state ───────────────────────────────────────────
  const [slashOpen, setSlashOpen] = createSignal(false)
  const [slashQuery, setSlashQuery] = createSignal('')
  const [slashActiveIdx, setSlashActiveIdx] = createSignal(0)
  const [sessionSlashCommands, setSessionSlashCommands] = createSignal<SlashCommand[]>([])
  const [slashCommandsReloadNonce, setSlashCommandsReloadNonce] = createSignal(0)

  onSettled(() => {
    const unsub = window.openpi.onSessionReady(() => {
      setSlashCommandsReloadNonce((n) => n + 1)
    })
    return unsub
  })

  // Pi session commands: extension registerCommand and prompt templates (not TUI-only builtins or skills).
  createTrackedEffect(() => {
    void config.cwd()
    void slashCommandsReloadNonce()

    void window.openpi
      .listSlashCommands()
      .then((commands: SlashCommandItem[]) => {
        setSessionSlashCommands(mergeSlashCommandsForPicker(commands))
      })
      .catch(() => {
        setSessionSlashCommands([])
      })
  })

  const coreCommandsAsPicker = (): SlashCommand[] => {
    const list = config.coreCommands?.() ?? []
    return list.map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
      argHint: cmd.argHint,
    }))
  }

  const filteredCmds = createMemo<SlashCommand[]>(() => {
    const q = slashQuery()
    const session = sessionSlashCommands()
    const core = coreCommandsAsPicker()
    const cmds = [...core, ...session]
    if (!q) return cmds

    const ql = q.toLowerCase()
    const seen = new Set<string>()
    const prefix = cmds.filter((c) => {
      const hit = c.name.slice(1).toLowerCase().startsWith(ql)
      if (hit) seen.add(c.name)
      return hit
    })

    const fuzzy = fuzzysort
      .go(
        q,
        cmds.filter((c) => !seen.has(c.name)),
        {
          keys: ['name', 'description'],
          threshold: -10000,
          limit: 14,
        }
      )
      .map((r) => r.obj)

    return [...prefix, ...fuzzy].slice(0, 14)
  })

  // Reset active index when filtered set changes
  createTrackedEffect(() => {
    filteredCmds()
    setSlashActiveIdx(0)
  })

  const applySlashCommand = (cmd: SlashCommand) => {
    setSlashOpen(false)
    mentions.setFileMentionOpen(false)

    // Core commands are handled by OpenPi itself (not by Pi). They run their
    // action and clear the input. We do NOT submit them through session.prompt.
    const coreList = config.coreCommands?.() ?? []
    const invocation = cmd.name.startsWith('/') ? cmd.name.slice(1) : cmd.name
    const core = findCoreCommand(coreList, invocation)
    if (core) {
      const trimmed = config.input().trim()
      // The picker appends the slash name; treat anything after it as the arg.
      const arg =
        trimmed === core.name
          ? ''
          : trimmed.startsWith(`${core.name} `)
            ? trimmed.slice(core.name.length + 1)
            : ''
      const handled = core.onSelect(arg)
      if (handled === false) {
        // Explicit fallback to session.prompt() path.
        const newVal = formatSlashCommandInput(cmd.name)
        config.onInput(newVal)
      } else {
        config.onInput('')
      }
      return
    }

    // Pi SDK requires the leading `/` to recognise prompt templates and extension commands.
    // Without it, session.prompt() receives e.g. `review` instead of `/review` and
    // expandPromptTemplates check (`text.startsWith("/")`) skips expansion entirely.
    const newVal = formatSlashCommandInput(cmd.name)
    config.onInput(newVal)
    requestAnimationFrame(() => {
      const el = config.textareaEl?.()
      if (el) {
        el.style.height = 'auto'
        el.style.height = `${Math.min(el.scrollHeight, 200)}px`
        el.setSelectionRange(newVal.length, newVal.length)
        el.focus()
      }
    })
  }

  // ─ Skill picker state ─────────────────────────────────────────────────────
  const [skillOpen, setSkillOpen] = createSignal(false)
  const [skillQuery, setSkillQuery] = createSignal('')
  const [skillActiveIdx, setSkillActiveIdx] = createSignal(0)
  const [allSkills, setAllSkills] = createSignal<SkillItem[]>([])
  const [skillsLoaded, setSkillsLoaded] = createSignal(false)

  // Lazy-load skills when skill picker first opens
  createTrackedEffect(() => {
    if (skillOpen() && !skillsLoaded()) {
      void window.openpi
        .listSkills()
        .then((skills) => {
          setAllSkills(skills)
          setSkillsLoaded(true)
        })
        .catch(() => {})
    }
  })

  // Reload skills when cwd changes
  createTrackedEffect(() => {
    const currentCwd = config.cwd()
    void currentCwd
    setSkillsLoaded(false)
  })

  const filteredSkills = createMemo<SkillItem[]>(() => {
    const q = skillQuery()
    const skills = allSkills()
    if (!q) return skills

    const ql = q.toLowerCase()
    const seen = new Set<string>()
    const prefix = skills.filter((s) => {
      const hit = s.name.toLowerCase().startsWith(ql)
      if (hit) seen.add(s.name)
      return hit
    })

    const fuzzy = fuzzysort
      .go(
        q,
        skills.filter((s) => !seen.has(s.name)),
        {
          keys: ['name', 'description'],
          threshold: -10000,
          limit: 14,
        }
      )
      .map((r) => r.obj)

    return [...prefix, ...fuzzy].slice(0, 14)
  })

  createTrackedEffect(() => {
    filteredSkills()
    setSkillActiveIdx(0)
  })

  const applySkill = (skill: SkillItem) => {
    config.onInput('')
    setSkillOpen(false)
    mentions.closeFileMentionPicker()
    config.onAddSkill(skill)
    requestAnimationFrame(() => config.textareaEl?.()?.focus())
  }

  const mentions = useComposerMentions({
    getCwd: () => config.cwd(),
    input: config.input,
    shellMode: config.shellMode,
    onInput: config.onInput,
    attachedPaths: config.attachedPaths,
    onAddFile: config.onAddFile,
    getAvailableAgentTypes: () => config.availableAgentTypes?.(),
    textareaEl: config.textareaEl,
    onCloseOtherPickers: () => {
      setSlashOpen(false)
      setSkillOpen(false)
    },
  })

  return {
    slashOpen,
    slashQuery,
    setSlashQuery,
    setSlashOpen,
    slashActiveIdx,
    setSlashActiveIdx,
    filteredCmds,
    applySlashCommand,
    skillOpen,
    skillQuery,
    setSkillQuery,
    setSkillOpen,
    skillActiveIdx,
    setSkillActiveIdx,
    filteredSkills,
    applySkill,
    agentMentions: mentions.agentMentions,
    fileMentionOpen: mentions.fileMentionOpen,
    fileMentionTrigger: mentions.fileMentionTrigger,
    fileMentionResults: mentions.fileMentionResults,
    fileMentionActiveIdx: mentions.fileMentionActiveIdx,
    setFileMentionActiveIdx: mentions.setFileMentionActiveIdx,
    filteredAgents: mentions.filteredAgents,
    updateFileMentionPicker: mentions.updateFileMentionPicker,
    closeFileMentionPicker: mentions.closeFileMentionPicker,
    applyFileMention: mentions.applyFileMention,
    applyAgentMention: mentions.applyAgentMention,
    removeAgentMention: mentions.removeAgentMention,
    clearAgentMentions: mentions.clearAgentMentions,
  }
}
