/**
 * durableMainInput.ts — prompt/steer/follow-up dispatch for the active durable
 * conversation: slash-command expansion, image preparation (vision gate +
 * pi-images fitting), and submission. Extracted from durableMainCommands to keep
 * both files under the size cap.
 */
import { randomUUID } from 'node:crypto'
import { clampThinkingLevel } from '@earendil-works/pi-ai'
import { prepareActivePromptInput, type InputImageModelsRuntime } from '../pi/durable/inputImages'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { formatQueuedTexts } from '../pi/durable/queueText'
import { promptText, errorText } from '../pi/durablePrompt'
import type { SidecarCommand } from '../pi/hostProtocol'
import type { ActiveDurableContext, DurableMainCommandDeps } from './durableMainCommands'

type InputCommand = Extract<SidecarCommand, { type: 'prompt' | 'steer' | 'follow_up' }>

export type InputHarness = Pick<
  MultiDurableHarness,
  'renderInput' | 'prompt' | 'queue' | 'getImageProcessor'
> &
  Partial<Pick<MultiDurableHarness, 'agentState' | 'configure' | 'disableOrchestratorAndConfigure'>>

export type InputCommandDeps = Pick<
  DurableMainCommandDeps,
  'emitMessage' | 'log' | 'syncActiveSessionRow'
> & {
  getModelsRuntime: () => Promise<InputImageModelsRuntime>
}

export async function dispatchInputCommand(
  cmd: InputCommand,
  active: ActiveDurableContext,
  harness: InputHarness,
  deps: InputCommandDeps
): Promise<void> {
  const convId = active.conversationId
  const applyModel = harness.disableOrchestratorAndConfigure ?? harness.configure
  if (harness.agentState && applyModel) {
    const [state, runtime] = await Promise.all([
      harness.agentState(convId),
      deps.getModelsRuntime(),
    ])
    const savedMissing =
      state.model !== undefined &&
      runtime.models.getModel(state.model.provider, state.model.modelId) === undefined
    if (savedMissing && state.model) {
      const fallback = active.model
        ? runtime.models.getModel(active.model.provider, active.model.id)
        : undefined
      if (fallback) {
        const clamped = clampThinkingLevel(fallback, active.thinkingLevel)
        // Atomically disable any Orchestrator config referencing the missing provider so
        // `resetOrchestratorIfIdleBeforeSubmit` cannot restore the dead planner model on send.
        await applyModel(convId, {
          model: { provider: fallback.provider, modelId: fallback.id },
          thinkingLevel: clamped,
        })
        active.thinkingLevel = clamped
      } else {
        deps.emitMessage({
          type: 'session_error',
          message: `Model ${state.model.provider}/${state.model.modelId} is unavailable. Sign in or select another model before sending.`,
        })
        return
      }
    }
  }
  const expanded = await harness.renderInput(convId, cmd.text.trim())
  const parsed = promptText(cmd, () => expanded, cmd.type === 'prompt' ? 'prompt' : 'queue')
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
  const prepared = await prepareActivePromptInput(active, parsed.text, cmd.images, {
    harness,
    getModelsRuntime: deps.getModelsRuntime,
  })
  if (prepared.type === 'error') {
    deps.emitMessage({ type: 'session_error', message: prepared.message })
    return
  }
  const origin: ActiveDurableContext = { ...active }
  const requestId = cmd.requestId ?? `ipc:${convId}:${cmd.type}:${randomUUID()}`
  if (cmd.type === 'prompt') {
    void harness
      .prompt(convId, prepared.content, requestId)
      .then(() => deps.syncActiveSessionRow(origin))
      .catch((err) => deps.log('error', `[durable] prompt failed: ${errorText(err)}`))
    return
  }
  const mode = cmd.type === 'steer' ? 'steer' : 'followUp'
  const queuedTexts = formatQueuedTexts(cmd.text, cmd.images?.length ?? 0)
  const queued = await harness.queue(convId, prepared.content, mode, queuedTexts, requestId)
  void queued.settled
    .then(() => deps.syncActiveSessionRow(origin))
    .catch((err) => deps.log('warn', `[durable] queued prompt failed: ${errorText(err)}`))
}
