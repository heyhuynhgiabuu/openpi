/**
 * Text of queued messages by submission id.
 *
 * `inbox_update` carries only ids, but the renderer shows pending messages as text. The event fires
 * *inside* `submit()`, before the submission's id is known to the caller, so the text is registered
 * first and the first unknown id claims the oldest registration (items arrive in id order).
 */

export interface QueuedTextEntry {
  readonly displayText: string
  readonly draftText: string
}

export type QueuedTextInput = string | QueuedTextEntry

export interface QueuedTexts {
  /** Display text for an id, claiming the oldest unclaimed registration if the id is new. */
  textFor: (id: number) => string | undefined
  /** Clean user-typed draft text for an id (for withdraw-to-composer). */
  draftFor: (id: number) => string | undefined
  /** Register a message about to be submitted; returns the exact token for `cancel`/`bind`. */
  expect: (input: QueuedTextInput) => QueuedTextEntry
  /** The submission failed: drop its registration. */
  cancel: (entry: QueuedTextInput) => void
  /** The submission returned `id`; if no event named it yet, bind its text now. */
  bind: (id: number, entry: QueuedTextInput) => void
  /** Settled or withdrawn: it can no longer appear in an `inbox_update`, so its text can go. */
  forget: (id: number) => void
}

function normalizeEntry(input: QueuedTextInput): QueuedTextEntry {
  return typeof input === 'string' ? { displayText: input, draftText: input } : input
}

export function createQueuedTexts(): QueuedTexts {
  const byId = new Map<number, QueuedTextEntry>()
  const awaiting: QueuedTextEntry[] = []

  const unregister = (target: QueuedTextInput): void => {
    const index =
      typeof target === 'string'
        ? awaiting.findIndex((item) => item.displayText === target)
        : awaiting.indexOf(target)
    if (index >= 0) awaiting.splice(index, 1)
  }

  const claimFor = (id: number): QueuedTextEntry | undefined => {
    const known = byId.get(id)
    if (known !== undefined) return known
    const claimed = awaiting.shift()
    if (claimed !== undefined) byId.set(id, claimed)
    return claimed
  }

  return {
    textFor: (id) => claimFor(id)?.displayText,
    draftFor: (id) => claimFor(id)?.draftText,
    expect(input) {
      const entry = normalizeEntry(input)
      awaiting.push(entry)
      return entry
    },
    cancel: unregister,
    bind(id, input) {
      if (byId.has(id)) return
      const entry = normalizeEntry(input)
      // No event named this submission (it ran at once): drop its unclaimed registration.
      unregister(input)
      byId.set(id, entry)
    },
    forget: (id) => void byId.delete(id),
  }
}
