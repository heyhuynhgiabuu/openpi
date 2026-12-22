import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import {
  dispatchDurableCommand,
  type ActiveDurableContext,
  type DurableMainCommandDeps,
} from './durableMainCommands'

/**
 * Serialized command queue for `DurableMainHost`:
 * - Serializes `sendCommand` and `requestCommand` through one chain, snapshotting `active` at enqueue.
 * - Dispatches `abort` immediately outside the chain so it cancels long-running commands promptly.
 * - Drains in-flight commands with a bounded timeout on shutdown.
 */
export function createDurableCommandQueue(deps: {
  getActive: () => ActiveDurableContext | null
  isClosed: () => boolean
  assertOpen: () => void
  commandDeps: DurableMainCommandDeps
  onError: (type: string, err: unknown) => void
}) {
  let commandChain: Promise<void> = Promise.resolve()

  const depsFor = (target: ActiveDurableContext | null): DurableMainCommandDeps =>
    target
      ? {
          ...deps.commandDeps,
          getActive: () => {
            const current = deps.getActive()
            return current?.conversationId === target.conversationId ? current : target
          },
        }
      : deps.commandDeps

  return {
    sendCommand(cmd: SidecarCommand): boolean {
      const target = deps.getActive()
      if (!target || deps.isClosed()) return false
      const targetDeps = depsFor(target)
      if (cmd.type === 'abort') {
        void dispatchDurableCommand(cmd, targetDeps).catch((err) => deps.onError(cmd.type, err))
        return true
      }
      commandChain = commandChain.then(() =>
        deps.isClosed()
          ? undefined
          : dispatchDurableCommand(cmd, targetDeps).then(
              () => undefined,
              (err) => deps.onError(cmd.type, err)
            )
      )
      return true
    },

    requestCommand<T extends SidecarMessage>(
      cmd: SidecarCommand & { requestId: string }
    ): Promise<T> {
      deps.assertOpen()
      const targetDeps = depsFor(deps.getActive())
      const run = commandChain.then(async (): Promise<T> => {
        deps.assertOpen()
        const response = await dispatchDurableCommand(cmd, targetDeps)
        if (!response) throw new Error(`Durable command "${cmd.type}" produced no response`)
        return response as T
      })
      commandChain = run.then(
        () => undefined,
        () => undefined
      )
      return run
    },

    async drain(timeoutMs = 1500): Promise<void> {
      await Promise.race([commandChain, new Promise<void>((r) => setTimeout(r, timeoutMs))])
    },
  }
}
