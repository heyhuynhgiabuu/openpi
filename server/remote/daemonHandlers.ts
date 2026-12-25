const CREATE_WINDOW_MS = 60_000
const MAX_CREATES_PER_DEVICE = 10
const MAX_CREATES_GLOBAL = 30

interface CreateAttempt {
  deviceId: number
  at: number
}

export interface ConversationCreateLimiter {
  tryAcquire: (deviceId: number) => boolean
}

export function createConversationCreateLimiter(
  now: () => number = Date.now
): ConversationCreateLimiter {
  let attempts: CreateAttempt[] = []
  return {
    tryAcquire: (deviceId: number): boolean => {
      const current = now()
      const cutoff = current - CREATE_WINDOW_MS
      attempts = attempts.filter((attempt) => attempt.at >= cutoff)
      const byDevice = attempts.filter((attempt) => attempt.deviceId === deviceId).length
      if (byDevice >= MAX_CREATES_PER_DEVICE) return false
      if (attempts.length >= MAX_CREATES_GLOBAL) return false
      attempts.push({ deviceId, at: current })
      return true
    },
  }
}
