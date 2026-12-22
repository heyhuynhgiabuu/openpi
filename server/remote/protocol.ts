/**
 * remote/protocol — Zod schemas for the remote HTTP boundary.
 *
 * Every remote request body is decoded here before any handler runs; unknown
 * fields are rejected. These are the remote counterparts of the desktop IPC
 * schemas and share their discipline: decode `unknown` into trusted types.
 */

import { z } from 'zod'
import {
  ASK_QUESTION_MAX_QUESTIONS,
  askQuestionAnswerItemSchema,
} from '../../src/lib/askQuestionTypes'
import type { SessionTrajectoryResponse } from '../../src/lib/ipc'

/** Body of POST /api/pair. The name is what the desktop device list shows. */
export const pairRequestSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    name: z.string().trim().min(1).max(64),
  })
  .strict()
export type PairRequest = z.infer<typeof pairRequestSchema>

/** Body of the gate endpoints; the hunk payload only appears on pre-apply gates.
 *  SLICE-3 OBLIGATION: approvedIndexes entries are unbounded above here because
 *  the bound is the gate's hunk count — the gates registry must range-check
 *  them exactly like the desktop parseReviewAnswer does (out-of-range → empty
 *  approval), before any promise resolution.
 */
export const gateDecisionSchema = z
  .object({
    gateToken: z.string().min(16).max(256),
    approvedIndexes: z.array(z.number().int().nonnegative()).max(1000).optional(),
    answers: z
      .array(askQuestionAnswerItemSchema.strict())
      .max(ASK_QUESTION_MAX_QUESTIONS)
      .optional(),
  })
  .strict()
export type GateDecision = z.infer<typeof gateDecisionSchema>

/** Body of POST /api/session/prompt, /steer, and /follow-up (Phase 9.4). */
const requestIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !v.includes('\0') && !/[\uD800-\uDFFF]/.test(v), 'invalid requestId')

export const remotePromptRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(16_000),
    requestId: requestIdSchema.optional(),
  })
  .strict()
export type RemotePromptRequest = z.infer<typeof remotePromptRequestSchema>

/** Body of daemon POST /api/conversations/:id/{prompt,steer,follow-up} (idempotency required). */
export const daemonPromptRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(16_000),
    requestId: requestIdSchema,
  })
  .strict()
export type DaemonPromptRequest = z.infer<typeof daemonPromptRequestSchema>

/** Body of POST /api/session/abort (Phase 9.4). */
export const remoteAbortRequestSchema = z.object({}).strict()
export type RemoteAbortRequest = z.infer<typeof remoteAbortRequestSchema>

/** Body of daemon POST /api/conversations (creates a background conversation in a registered workspace). */
export const daemonCreateConversationSchema = z
  .object({
    cwd: z.string().trim().min(1).max(4096),
    model: z
      .object({
        provider: z.string().trim().min(1).max(128),
        modelId: z.string().trim().min(1).max(256),
      })
      .strict()
      .optional(),
    thinkingLevel: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
export type DaemonCreateConversationRequest = z.infer<typeof daemonCreateConversationSchema>

/** Body of daemon POST /api/conversations/:id/model. */
export const daemonSetModelSchema = z
  .object({
    provider: z.string().trim().min(1).max(128),
    modelId: z.string().trim().min(1).max(256),
    thinkingLevel: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
export type DaemonSetModelRequest = z.infer<typeof daemonSetModelSchema>

/** Body of GET /api/capabilities and SSE `control_update` frames. */
export interface RemoteCapabilities {
  controlEnabled: boolean
  hasActiveSession: boolean
  browserAvailable?: boolean
  multiSession?: boolean
}

/** Body of GET /api/session/:id — trajectory rows for one authorized session. */
export interface RemoteSessionView {
  sessionPath: string
  trajectory: SessionTrajectoryResponse
}
