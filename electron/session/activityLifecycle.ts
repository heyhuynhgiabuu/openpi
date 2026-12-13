import type { DurableMainHost } from './durableMainTypes'

type ActivityHost = DurableMainHost | null | undefined

/** Serialize lifecycle critical sections; a rejected operation still releases the queue. */
export function createLifecycleSerializer() {
  let tail: Promise<void> = Promise.resolve()
  return function serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const run = tail.then(operation)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

/**
 * Archive/delete visibility cleanup is best-effort: the lifecycle mutation is
 * the authoritative operation and must not fail because the host is closing.
 * Resolves to the ids that had actually been admitted this run, so failure
 * restore does not widen tracking to never-opened cascade rows.
 */
export async function removeActivityEntries(
  host: ActivityHost,
  conversationIds: readonly number[]
): Promise<number[]> {
  if (!host) return []
  const removed = await Promise.all(
    conversationIds.map(async (id) => {
      try {
        return (await host.removeActivity(id)) ? id : null
      } catch {
        return null
      }
    })
  )
  return removed.filter((id): id is number => id !== null)
}

async function restoreActivityEntries(
  host: ActivityHost,
  conversationIds: readonly number[]
): Promise<void> {
  if (!host) return
  await Promise.all(conversationIds.map((id) => host.restoreActivity(id).catch(() => undefined)))
}

/**
 * Run the lifecycle mutation after activity removal. If it fails, the durable
 * conversations are still live, so best-effort re-admit them before surfacing
 * the original error; restore failure must not mask that mutation error.
 */
export async function withActivityRestoreOnFailure<T>(
  host: ActivityHost,
  conversationIds: readonly number[],
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    await restoreActivityEntries(host, conversationIds)
    throw error
  }
}
