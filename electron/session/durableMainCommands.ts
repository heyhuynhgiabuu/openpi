import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { ModelInfo, SessionReady } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { sessionInfoMessage, statsMessage } from '../pi/durableInfo'
import { promptText, errorText } from '../pi/durablePrompt'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { parseThinkingLevel } from './durableAuthSync'
import { toModelInfo } from './durableMainProviders'
import { durableSessionPath } from './durablePath'

/**
 * Active-conversation command dispatcher for `DurableMainHost`.
 * Executes `SidecarCommand` messages directly against `MultiDurableHarness` in Main.
 */

export interface ActiveDurableContext {
  conversationId: number
  rootConversationId: number
  ownerTaskId: number | null
  sessionId: string
  cwd: string
  workspacePath?: string
  startedAt: string
  sessionName: string | null
  model: ModelInfo | null
  thinkingLevel: ModelThinkingLevel
  thinkingLevels: ModelThinkingLevel[]
  streaming: boolean
}

export interface DurableMainCommandDeps {
  getActive: () => ActiveDurableContext | null
  getHarness: () => Promise<MultiDurableHarness>
  getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  getAgentDir: () => string
  isWorkspaceTrusted?: (cwd: string) => boolean
  emitMessage: (message: SidecarMessage) => void
  log: (level: 'info' | 'warn' | 'error', text: string) => void
  syncActiveSessionRow: (target?: ActiveDurableContext) => Promise<void>
  openForkedConversation: (
    forkedId: number,
    rootConversationId: number,
    cwd: string
  ) => Promise<SessionReady>
  switchActiveBranch: (
    nextConversationId: number,
    rootConversationId: number,
    cwd: string
  ) => Promise<SessionReady>
  reloadActive: () => Promise<SessionReady>
}

const THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

function isThinkingLevel(value: string): value is ModelThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value)
}

export async function dispatchDurableCommand(
  cmd: SidecarCommand,
  deps: DurableMainCommandDeps
): Promise<SidecarMessage | void> {
  const active = deps.getActive()
  if (!active) {
    throw new Error(`No active durable session for command "${cmd.type}"`)
  }
  const harness = await deps.getHarness()
  const convId = active.conversationId

  switch (cmd.type) {
    case 'prompt': {
      const expanded = await harness.renderInput(convId, cmd.text.trim())
      const parsed = promptText(cmd, () => expanded, 'prompt')
      if (parsed.unknownCommand) {
        deps.emitMessage({
          type: 'session_event',
          event: {
            type: 'extension_error',
            extensionPath: 'openpi',
            event: 'prompt',
            error: `Unknown command ${parsed.unknownCommand}`,
          },
        })
        return
      }
      const origin: ActiveDurableContext = { ...active }
      void harness
        .prompt(convId, parsed.text)
        .then(() => deps.syncActiveSessionRow(origin))
        .catch((err) => deps.log('error', `[durable] prompt failed: ${errorText(err)}`))
      return
    }

    case 'steer':
    case 'follow_up': {
      const origin: ActiveDurableContext = { ...active }
      const expanded = await harness.renderInput(convId, cmd.text.trim())
      const parsed = promptText(cmd, () => expanded, 'queue')
      const mode = cmd.type === 'steer' ? 'steer' : 'followUp'
      const queued = await harness.queue(convId, parsed.text, mode)
      void queued.settled
        .then(() => deps.syncActiveSessionRow(origin))
        .catch((err) => deps.log('warn', `[durable] queued prompt failed: ${errorText(err)}`))
      return
    }

    case 'execute_bash': {
      const result = await harness.executeBash(convId, cmd.command, {
        excludeFromContext: cmd.excludeFromContext,
      })
      await deps.syncActiveSessionRow()
      return { type: 'bash_result', requestId: cmd.requestId, result }
    }

    case 'abort': {
      await harness.abort(convId)
      return
    }

    case 'set_session_name': {
      const name = cmd.name.trim()
      await harness.setSessionName(convId, name)
      active.sessionName = name || null
      await deps.syncActiveSessionRow()
      return
    }

    case 'set_model': {
      const runtime = await deps.getModelsRuntime()
      const model = runtime.models.getModel(cmd.provider, cmd.modelId)
      if (!model) {
        deps.log('warn', `[durable] model ${cmd.provider}/${cmd.modelId} not found`)
        return
      }
      const remote = isRemoteWorkspaceKey(active.cwd)
      const settings = createOpenPiSettingsStore({
        agentDir: deps.getAgentDir(),
        cwd: remote ? undefined : active.cwd,
        projectTrusted: remote ? false : (deps.isWorkspaceTrusted?.(active.cwd) ?? false),
      })
      const modelKey = `${cmd.provider}/${cmd.modelId}`
      const configuredForModel = parseThinkingLevel(settings.getModelThinkingLevels()[modelKey])
      const prevThinking = active.thinkingLevel
      const nextThinking = clampThinkingLevel(model, configuredForModel ?? prevThinking)
      const change: {
        model: { provider: string; modelId: string }
        thinkingLevel?: ModelThinkingLevel
      } = { model: { provider: cmd.provider, modelId: cmd.modelId } }
      if (nextThinking !== prevThinking) change.thinkingLevel = nextThinking
      await harness.configure(convId, change)
      active.model = toModelInfo(model)
      active.thinkingLevels = getSupportedThinkingLevels(model)
      active.thinkingLevel = nextThinking
      try {
        settings.setDefaultModel(cmd.provider, cmd.modelId)
      } catch (err) {
        deps.log('warn', `[durable] failed to persist default model: ${errorText(err)}`)
      }
      deps.emitMessage({
        type: 'session_event',
        event: { type: 'model_changed', model: active.model },
      })
      if (nextThinking !== prevThinking) {
        deps.emitMessage({
          type: 'session_event',
          event: { type: 'thinking_changed', level: nextThinking },
        })
      }
      await deps.syncActiveSessionRow()
      return
    }

    case 'set_thinking': {
      if (!isThinkingLevel(cmd.level)) return
      if (active.thinkingLevels.length > 0 && !active.thinkingLevels.includes(cmd.level)) return
      await harness.configure(convId, { thinkingLevel: cmd.level })
      active.thinkingLevel = cmd.level
      try {
        const modelKey = active.model ? `${active.model.provider}/${active.model.id}` : undefined
        createOpenPiSettingsStore({ agentDir: deps.getAgentDir() }).setDefaultThinkingLevel(
          cmd.level,
          modelKey
        )
      } catch (err) {
        deps.log('warn', `[durable] failed to persist default thinking level: ${errorText(err)}`)
      }
      deps.emitMessage({
        type: 'session_event',
        event: { type: 'thinking_changed', level: cmd.level },
      })
      return
    }

    case 'get_stats': {
      const stats = await harness.stats(convId)
      return statsMessage(
        cmd.requestId,
        {
          model: active.model,
          identity: { sessionId: active.sessionId, sessionFile: durableSessionPath(convId) },
          streaming: active.streaming,
          sessionName: stats.sessionName ?? active.sessionName,
          thinkingLevel: active.thinkingLevel,
        },
        stats
      )
    }

    case 'get_session_info': {
      const stats = await harness.stats(convId)
      return sessionInfoMessage(
        cmd.requestId,
        {
          model: active.model,
          identity: { sessionId: active.sessionId, sessionFile: durableSessionPath(convId) },
          streaming: active.streaming,
          sessionName: stats.sessionName ?? active.sessionName,
          thinkingLevel: active.thinkingLevel,
        },
        stats
      )
    }

    case 'copy_last_assistant_text': {
      const stats = await harness.stats(convId)
      return {
        type: 'last_assistant_text_result',
        requestId: cmd.requestId,
        text: stats.lastAssistantText ?? null,
      }
    }

    case 'compact': {
      const outcome = await harness.compact(convId, cmd.customInstructions)
      if (outcome.status === 'failed') {
        return { type: 'error', requestId: cmd.requestId, message: outcome.message }
      }
      await deps.syncActiveSessionRow()
      return { type: 'compact_result', requestId: cmd.requestId }
    }

    case 'fork_session': {
      const forkedId = await harness.fork(convId, cmd.entryId, {
        sessionId: active.sessionId,
        cwd: active.cwd,
        startedAt: active.startedAt,
      })
      // Independent forks start their own session root so sidebar/deletion stay isolated from parent.
      const ready = await deps.openForkedConversation(forkedId, forkedId, active.cwd)
      return { type: 'session_ready', requestId: cmd.requestId, payload: ready }
    }

    case 'navigate_tree': {
      const { result, activeConversationId } = await harness.navigate(convId, cmd.entryId, {
        sessionId: active.sessionId,
        cwd: active.cwd,
        startedAt: active.startedAt,
      })
      if (activeConversationId !== convId) {
        await deps.switchActiveBranch(activeConversationId, active.rootConversationId, active.cwd)
      } else {
        await deps.syncActiveSessionRow()
      }
      const navResult: { cancelled: boolean; leafId: string | null; editorText?: string } = {
        cancelled: !result.switched,
        leafId: result.leafEntryId,
      }
      if (result.editorText !== undefined) navResult.editorText = result.editorText
      return {
        type: 'navigate_tree_result',
        requestId: cmd.requestId,
        result: navResult,
      }
    }

    case 'reload_session': {
      const ready = await deps.reloadActive()
      return { type: 'session_ready', requestId: cmd.requestId, payload: ready }
    }

    default:
      throw new Error(`Unsupported durable command: ${cmd.type}`)
  }
}
