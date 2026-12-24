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
  const state = envController.stateOf(conversationId) ?? workspaceEnvStateFromKey(cwd)
  const isRemote = state.kind === 'remote'
  const runnerKey = isRemote
    ? `remote\u0000${state.targetId}\u0000${state.remoteCwd}`
    : `local\u0000${conversationId}\u0000${cwd}`
  const existing = bashRunners.get(runnerKey)
  if (existing) return existing

  const resolveLocalBashEnv = async () => {
    let readOnlyWorkspace = false
    const harness = getHarness()
    if (harness) {
      const convId = conversationIdOf(conversationId)
      const policySnap = await harness.snapshot(ConversationPolicyDoc, convId, ctx)
      const rootId =
        policySnap?.rootConversationId ?? (await resolveOwnerRootId(conversationId, ctx))
      const orchSnap = await harness.snapshot(
        OrchestratorDoc,
        rootId !== undefined ? conversationIdOf(rootId) : convId,
        ctx
      )
      readOnlyWorkspace = isSplitOrchestrator(orchSnap) && orchSnap.phase === 'plan'
    }
    return envController.resolveExecutionEnvForConversation(conversationId, cwd, {
      readOnlyWorkspace,
    })
  }
  const initialEnv = isRemote
    ? await envController.resolveExecutionEnvForConversation(conversationId, cwd)
    : envController.manager.envForLocal(cwd)
  const runner = createBashRunner(
    initialEnv,
    ctx,
    isRemote
      ? undefined
      : {
          resolveEnv: resolveLocalBashEnv,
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
