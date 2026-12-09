import { join } from 'node:path'
import { getSupportedThinkingLevels, type Api, type Model } from '@earendil-works/pi-ai'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { openDurableHarness } from './durable/harness'
import { chooseDurableModel } from './durableModel'
import { registerExtensionProviders } from './legacyExtensionProviders'
import {
  createDurableSessions,
  type DurableIdentity,
  type DurableOpenResult,
} from './durableSession'
import type { ResolvedModel } from './durableSettings'
import { createSessionSettingsManager } from './sessionSettings'
import type { SessionReadyPayload } from './sidecarTypes'
import { fulfillExtensionUiPending, registerExtensionUiPending } from './extensionUiPending'
import { createReviewAsk } from './durable/reviewAsk'
import { getAgentDir, getModelRuntime, outputLine, send } from './sidecarContext'

/**
 * Production wiring for the durable session factory: the real model runtime, settings and session
 * directory. Kept apart from `durableSession.ts` because importing the sidecar context requires a
 * parent process, which tests do not have.
 */

/**
 * Reviewing a diff takes longer than a yes/no glance, matching the SDK gate's ten minutes. An
 * unanswered prompt settles as `cancelled`, which the hook reads as a denial — never as approval.
 */
const REVIEW_TIMEOUT_MS = 600_000

/**
 * Ask the renderer, and wait. This process is the sidecar, so the request goes out as the same
 * `extension_ui_request` every other extension dialog uses, and the answer comes back as an
 * `extension_ui_response` command that `handleExtensionUiResponseCommand` feeds to
 * `fulfillExtensionUiPending`. No new IPC channel, no new schema.
 */
const askReview = createReviewAsk({
  send: (request) => send({ type: 'extension_ui_request', request }),
  register: registerExtensionUiPending,
  fulfill: fulfillExtensionUiPending,
  log: outputLine,
  // Mirrors what the SDK path emits in `extensionUiRpc`: without the end event the renderer keeps
  // the dialog up after an expiry, the "awaiting prompt" indicator never clears, and a bridged
  // remote gate is never withdrawn.
  emitPrompt: (phase, request) =>
    send({
      type: 'session_event',
      event: {
        type: phase === 'start' ? 'ui_prompt_start' : 'ui_prompt_end',
        reason: 'ui_prompt',
        id: request.id,
        kind: request.method,
        title: request.title,
      },
    }),
  defaultTimeoutMs: REVIEW_TIMEOUT_MS,
})

function newIdentity(cwd: string): DurableIdentity {
  // `SessionManager.create` only computes the id and path (no file is written until the first
  // export), so the durable export lands exactly where the sidebar already looks.
  const manager = SessionManager.create(cwd)
  const sessionFile = manager.getSessionFile()
  if (!sessionFile) throw new Error('could not resolve a session file for the durable session')
  return { sessionId: manager.getSessionId(), sessionFile }
}

async function open(
  cwd: string,
  workspaceTrusted: boolean,
  identity: DurableIdentity,
  resuming: boolean
): Promise<DurableOpenResult> {
  const agentDir = getAgentDir()
  const modelRuntime = await getModelRuntime()
  // Extensions can declare the model providers a user runs on (the shipped path names
  // `copilot-provider.ts`), and the durable runtime otherwise loads no extensions at all — so a
  // user whose only model comes from one is told "no model has credentials" below. Registering them
  // has to happen before the choice is made, and failures stay diagnostics rather than blocking a
  // session that could still work on a provider the user already has.
  for (const diagnostic of await registerExtensionProviders({ agentDir, models: modelRuntime }))
    // `outputLine` has no 'warning' level; the diagnostic scale does.
    outputLine(diagnostic.type === 'info' ? 'info' : 'warn', diagnostic.message)
  const settings = createSessionSettingsManager(cwd, agentDir, workspaceTrusted)
  // The harness takes an explicit model, so one is chosen here instead of refusing to start. This
  // approximates the SDK's own choice rather than reproducing it; see `durableModel.ts`.
  const choice = chooseDurableModel(settings, modelRuntime)
  if (!choice) throw new Error('no model has credentials; sign in to one in settings')
  const { provider, modelId } = choice
  // Say so rather than silently running a model the user never chose. Only for a fresh session: a
  // reopened one keeps the model it was using (`durableOpen.ts`), so naming this one there would
  // report a model that is not running. This does not become the default either — `persist.model`
  // is wired to `set_model` only — so choosing one explicitly is what makes both runtimes agree.
  if (choice.fallback && !resuming)
    outputLine('info', `[durable] no usable default model; using ${provider}/${modelId}`)
  const model = modelRuntime.getModel(provider, modelId)
  if (!model) throw new Error(`default model ${provider}/${modelId} is not available`)

  const harness = await openDurableHarness({
    backend: 'sqlite',
    directory: join(agentDir, 'durable', identity.storeId ?? identity.sessionId),
    // Resuming must fail loudly when the store is gone: opening an empty store would cause
    // the export after it to replace the session's history with nothing.
    requireStore: identity.storeId !== undefined,
    conversationIds: identity.conversationIds,
    model: { provider, modelId },
    // The SDK's model runtime implements `Models`: auth.json, models.json and OAuth are shared.
    models: modelRuntime,
    userAgentDir: agentDir,
    workspacePath: cwd,
    projectTrusted: workspaceTrusted,
    mcp: true,
    policy: {
      ask: askReview,
      timeoutMs: REVIEW_TIMEOUT_MS,
    },
    // The pre-apply review gate. pi-durable has no extension host, so the gate's decision lives on
    // `beforeTool` (see `durable/review.ts`) and the prompt travels the same sidecar ->
    // renderer -> sidecar round trip every other extension dialog uses. The app hands the policy in
    // as environment (`sidecarPolicyEnv` at spawn), the only place it is readable here.
    review: {
      enabled: process.env.OPENPI_PREAPPLY_REVIEW === '1',
      ask: askReview,
      timeoutMs: REVIEW_TIMEOUT_MS,
    },
    // A task that faulted or hit the restart limit must say so: the prompt would otherwise just
    // stop answering, with nothing in the transcript to explain why.
    onReport: (report) => {
      const level = report.kind === 'task_interrupted' ? 'warn' : 'error'
      const detail = report.error instanceof Error ? report.error.message : String(report.error)
      outputLine(level, `[durable] ${report.kind}: ${detail}`)
    },
  })
  return {
    harness,
    model: modelInfo(model),
    thinkingLevels: getSupportedThinkingLevels(model),
    persist: {
      model: (p, m) => settings.setDefaultModelAndProvider(p, m),
      thinking: (level) => settings.setDefaultThinkingLevel(level),
    },
  }
}

async function resolveModel(provider: string, modelId: string): Promise<ResolvedModel | undefined> {
  const model = (await getModelRuntime()).getModel(provider, modelId)
  if (!model) return undefined
  return { info: modelInfo(model), thinkingLevels: getSupportedThinkingLevels(model) }
}

function modelInfo(model: Model<Api>): NonNullable<SessionReadyPayload['model']> {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    reasoning: model.reasoning ?? false,
    contextWindow: model.contextWindow ?? 0,
  }
}

export const durableSessions = createDurableSessions({
  send,
  log: outputLine,
  newIdentity,
  open,
  resolveModel,
  now: () => new Date(),
})
