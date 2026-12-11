/** Tracks the latest in-flight session replacement so renderer hydration can wait for it. */

let latestStart: Promise<boolean> | null = null

/** Latest in-flight session start (resolves true on success), or null when none is running. */
export const sessionStartSettled = (): Promise<boolean> | null => latestStart

export function trackSessionStart(run: Promise<void>): Promise<void> {
  const settled = run.then(
    () => true,
    () => false
  )
  latestStart = settled
  void settled.then(() => {
    if (latestStart === settled) latestStart = null
  })
  return run
}
