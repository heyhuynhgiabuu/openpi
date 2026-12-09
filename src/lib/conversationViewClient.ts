import { applyImmutable, decoder, isBase, type Decoder } from '@earendil-works/chord/delta'
import {
  conversationViewPatchSchema,
  openPiConversationViewSchema,
  type ConversationViewPatch,
  type OpenPiConversationView,
} from './ipc/conversationView'

/**
 * Shared `@earendil-works/chord/delta` client applier for `OpenPiConversationView`.
 * Used by both Desktop SolidJS renderer and Phase 9 PWA SSE consumers.
 *
 * Security & correctness guarantees:
 * - Validates every incoming wire op with `chord/delta` `decoder().decode(...)`, rejecting
 *   malformed tuples and prototype-polluting path segments (`__proto__`, `constructor`, `prototype`).
 * - Requires `isBase: true` on initial frame and on every conversation switch; uses a local
 *   decoder until validation succeeds so a rejected frame never clobbers the active stream.
 * - Detects sequence gaps (`patch.seq !== lastSeq + 1`) and resets state on incremental failure
 *   so recovery requires a fresh `isBase` snapshot.
 */

export interface ConversationViewClient {
  readonly current: OpenPiConversationView | null
  readonly lastSeq: number
  apply(rawPatch: unknown): OpenPiConversationView
  reset(): void
}

export function createConversationViewClient(): ConversationViewClient {
  let current: OpenPiConversationView | null = null
  let lastSeq = -1
  let activeConversationId: number | null = null
  let wireDecoder: Decoder = decoder()

  const reset = (): void => {
    current = null
    lastSeq = -1
    activeConversationId = null
    wireDecoder = decoder()
  }

  return {
    get current(): OpenPiConversationView | null {
      return current
    },
    get lastSeq(): number {
      return lastSeq
    },

    apply(rawPatch: unknown): OpenPiConversationView {
      const patch: ConversationViewPatch = conversationViewPatchSchema.parse(rawPatch)
      const isNewConversation =
        activeConversationId !== null && activeConversationId !== patch.conversationId

      if (isNewConversation && !patch.isBase) {
        throw new Error(
          `Received incremental patch for conversation ${patch.conversationId} while viewing ${activeConversationId}`
        )
      }

      if (patch.isBase) {
        const nextDecoder = decoder()
        const ops = nextDecoder.decode(patch.ops)
        if (!isBase(ops)) {
          throw new Error('ConversationView base patch must begin with a root replacement op')
        }
        const applied = applyImmutable<unknown>(undefined, ops)
        const validated = openPiConversationViewSchema.parse(applied)
        if (validated.conversationId !== patch.conversationId) {
          throw new Error(
            `ConversationView base patch id mismatch (${validated.conversationId} !== ${patch.conversationId})`
          )
        }
        current = validated
        activeConversationId = patch.conversationId
        lastSeq = patch.seq
        wireDecoder = nextDecoder
        return validated
      }

      if (current === null) {
        throw new Error('Received incremental ConversationView patch before initial base snapshot')
      }
      if (patch.seq <= lastSeq) {
        return current
      }
      if (patch.seq !== lastSeq + 1) {
        const expected = lastSeq + 1
        reset()
        throw new Error(
          `ConversationView sequence gap: expected ${expected}, received ${patch.seq}; base snapshot required`
        )
      }

      try {
        const ops = wireDecoder.decode(patch.ops)
        const applied = applyImmutable<unknown>(current, ops)
        const validated = openPiConversationViewSchema.parse(applied)
        if (validated.conversationId !== patch.conversationId) {
          throw new Error(
            `ConversationView incremental patch mutated conversationId (${validated.conversationId} !== ${patch.conversationId})`
          )
        }
        current = validated
        lastSeq = patch.seq
        return validated
      } catch (error) {
        reset()
        throw error
      }
    },

    reset,
  }
}
