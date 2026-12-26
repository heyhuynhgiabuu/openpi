import type { Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import { scrubLocalBashEnv } from '../../services/envScrub'
import { createBashRunner, type BashRunner } from './bash'
import { quietSshEnv } from './bashGuards'
import { conversationIdOf } from './ids'
import { workspaceEnvStateFromKey, type MultiHarnessEnvController } from './multiHarnessEnv'
import { isSplitOrchestrator, OrchestratorDoc } from './orchestratorDoc'
import { ConversationPolicyDoc } from './policyDoc'

export async function getOrCreateBashRunner(deps: {
  conversationId: number
  cwd: string
  envController: MultiHarnessEnvController
  bashRunners: Map<string, BashRunner>
  getHarness: () => Harness | null
  resolveOwnerRootId: (conversationId: number, ctx: Context) => Promise<number | undefined>
  ctx: Context
}): Promise<BashRunner> {
  const { conversationId, cwd, envController, bashRunners, getHarness, resolveOwnerRootId, ctx } =
    deps
  const liveHarness = getHarness()
  const state = liveHarness
    ? await envController.ensureState(conversationId, liveHarness, ctx)
    : (envController.stateOf(conversationId) ?? workspaceEnvStateFromKey(cwd))
  const isRemote = state.kind === 'remote'
  const isGondolin = state.kind === 'gondolin'
  const runnerKey = isRemote
    ? `remote\u0000${state.targetId}\u0000${state.remoteCwd}`
    : isGondolin
      ? `gondolin\u0000${conversationId}\u0000${cwd}`
      : `local\u0000${conversationId}\u0000${cwd}`
  const existing = bashRunners.get(runnerKey)
  if (existing) return existing

  const resolveConvBashEnv = async () => {
    let readOnlyWorkspace = false
    let rootConversationId: number | undefined
    const harness = getHarness()
    if (harness) {
      const convId = conversationIdOf(conversationId)
      const policySnap = await harness.snapshot(ConversationPolicyDoc, convId, ctx)
      rootConversationId =
        policySnap?.rootConversationId ?? (await resolveOwnerRootId(conversationId, ctx))
      const orchSnap = await harness.snapshot(
        OrchestratorDoc,
        rootConversationId !== undefined ? conversationIdOf(rootConversationId) : convId,
        ctx
      )
      readOnlyWorkspace = isSplitOrchestrator(orchSnap) && orchSnap.phase === 'plan'
    }
    return envController.resolveExecutionEnvForConversation(conversationId, cwd, {
      readOnlyWorkspace,
      rootConversationId,
    })
  }
  const initialEnv = isRemote
    ? await envController.resolveExecutionEnvForConversation(conversationId, cwd)
    : isGondolin
      ? await resolveConvBashEnv()
      : envController.manager.envForLocal(cwd)
  const runner = createBashRunner(
    initialEnv,
    ctx,
    isRemote
      ? undefined
      : isGondolin
        ? {
            resolveEnv: resolveConvBashEnv,
            inheritEnv: false,
          }
        : {
            resolveEnv: resolveConvBashEnv,
            inheritEnv: false,
            prepareEnv: (dir) => ({
              ...scrubLocalBashEnv(process.env),
              ...quietSshEnv(dir, process.env),
            }),
          }
  )
  bashRunners.set(runnerKey, runner)
  return runner
}

export function evictRemoteBashRunners(
  bashRunners: Map<string, BashRunner>,
  targetId: string
): void {
  const prefix = `remote\u0000${targetId}\u0000`
  for (const [key, runner] of bashRunners.entries()) {
    if (!key.startsWith(prefix)) continue
    runner.cancelAll()
    bashRunners.delete(key)
  }
}

export function cancelAllBashRunners(bashRunners: Map<string, BashRunner>): void {
  for (const runner of bashRunners.values()) runner.cancelAll()
  bashRunners.clear()
}
