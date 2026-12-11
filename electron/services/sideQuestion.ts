import fs from 'node:fs'
import type { Api, Context, Message as AiMessage, Model, Models } from '@earendil-works/pi-ai'
import type { SideQuestionAskRequest, SideQuestionEvent } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { OpenPiModelsRuntime } from './credentials/modelsRuntime'
import { safeResolveWorkspacePath } from './agentReviewFiles'
import { filterBlockedPaths } from './protectedPaths'
import { createOpenPiSettingsStore } from './settingsStore'

/**
 * Pure context Q&A service for `/btw` (Side Question).
 * Streams directly through `@earendil-works/pi-ai` `runtime.models.streamSimple(...)`
 * with ZERO tools, zero side effects, and zero mutation of the main durable session.
 */

const MAX_TRANSCRIPT_CHARS = 24_000
const MAX_FILE_BYTES = 24 * 1024
const MAX_TOTAL_ATTACHMENT_BYTES = 64 * 1024

export interface SideQuestionHistoryTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface SideQuestionModelsRuntime {
  readonly models: Pick<Models, 'getModel' | 'streamSimple'>
  chooseModel: OpenPiModelsRuntime['chooseModel']
}

export interface SideQuestionServiceDeps {
  getModelsRuntime: () => Promise<SideQuestionModelsRuntime>
  getActiveModelInfo: () => { provider: string; modelId: string } | null
  getActiveCwd: () => string | null
  getAgentDir: () => string
  getRecentTranscript: () => Promise<SideQuestionHistoryTurn[]>
}

export interface SideQuestionService {
  ask(request: SideQuestionAskRequest, emit: (event: SideQuestionEvent) => void): Promise<void>
  abort(requestId: string): boolean
  abortAll(): void
}

function buildSystemPrompt(
  cwd: string | null,
  transcript: readonly SideQuestionHistoryTurn[],
  attachments: ReadonlyArray<{ path: string; content: string }>
): string {
  const sections: string[] = [
    [
      'You are answering a quick side question (/btw) alongside the user’s active coding session.',
      'You have NO tools and cannot edit files or run commands.',
      'Answer concisely and directly using the provided session context and any attached files.',
    ].join(' '),
  ]

  if (cwd) sections.push(`Active workspace: ${cwd}`)

  if (transcript.length > 0) {
    let used = 0
    const lines: string[] = []
    for (let i = transcript.length - 1; i >= 0; i--) {
      const turn = transcript[i]
      if (!turn?.text.trim()) continue
      const formatted = `[${turn.role}]: ${turn.text.trim()}`
      if (used + formatted.length > MAX_TRANSCRIPT_CHARS && lines.length > 0) break
      lines.unshift(formatted.slice(0, MAX_TRANSCRIPT_CHARS))
      used += formatted.length
    }
    if (lines.length > 0) {
      sections.push(`<session_context>\n${lines.join('\n\n')}\n</session_context>`)
    }
  }

  if (attachments.length > 0) {
    const blocks = attachments.map((file) => `<file path="${file.path}">\n${file.content}\n</file>`)
    sections.push(`<attached_files>\n${blocks.join('\n\n')}\n</attached_files>`)
  }

  return sections.join('\n\n')
}

function readSafeAttachments(
  cwd: string | null,
  relPaths: readonly string[]
): Array<{ path: string; content: string }> {
  if (!cwd || relPaths.length === 0 || isRemoteWorkspaceKey(cwd)) return []
  const allowed = filterBlockedPaths([...relPaths], cwd).allowed
  const results: Array<{ path: string; content: string }> = []
  let totalBytes = 0
  for (const relPath of allowed) {
    const resolved = safeResolveWorkspacePath(cwd, relPath)
    if (!resolved) continue
    if (filterBlockedPaths([resolved.relPath, resolved.fullPath]).allowed.length !== 2) continue
    try {
      const stat = fs.statSync(resolved.fullPath)
      if (!stat.isFile() || stat.size > 512 * 1024) continue
      const raw = fs.readFileSync(resolved.fullPath, 'utf-8')
      if (raw.includes('\0')) continue
      const remaining = MAX_TOTAL_ATTACHMENT_BYTES - totalBytes
      if (remaining <= 0) break
      const cap = Math.min(MAX_FILE_BYTES, remaining)
      const content = raw.length > cap ? `${raw.slice(0, cap)}\n…(truncated)` : raw
      totalBytes += content.length
      results.push({ path: resolved.relPath, content })
    } catch {
      // Skip unreadable files rather than failing the whole Q&A.
    }
  }
  return results
}

async function resolveModel(
  runtime: SideQuestionModelsRuntime,
  request: SideQuestionAskRequest,
  activeModel: { provider: string; modelId: string } | null,
  agentDir: string
): Promise<Model<Api>> {
  const candidates: Array<{ provider: string; modelId: string }> = []
  if (request.provider && request.modelId) {
    candidates.push({ provider: request.provider, modelId: request.modelId })
  }
  if (activeModel) candidates.push(activeModel)

  for (const candidate of candidates) {
    const found = runtime.models.getModel(candidate.provider, candidate.modelId)
    if (found) return found
  }

  const settings = createOpenPiSettingsStore({ agentDir })
  const chosen = await runtime.chooseModel(settings)
  if (chosen) {
    const found = runtime.models.getModel(chosen.provider, chosen.modelId)
    if (found) return found
  }
  throw new Error('No configured model available for Side Question. Sign in to a provider first.')
}

function buildMessages(request: SideQuestionAskRequest, model: Model<Api>): AiMessage[] {
  const now = Date.now()
  const messages: AiMessage[] = []
  for (let i = 0; i < request.history.length; i++) {
    const turn = request.history[i]
    if (!turn) continue
    if (turn.role === 'user') {
      messages.push({
        role: 'user',
        content: turn.text,
        timestamp: now - (request.history.length - i),
      })
    } else {
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: turn.text }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: now - (request.history.length - i),
      })
    }
  }
  messages.push({ role: 'user', content: request.question, timestamp: now })
  return messages
}

export function createSideQuestionService(deps: SideQuestionServiceDeps): SideQuestionService {
  const inflight = new Map<string, AbortController>()

  return {
    async ask(request, emit) {
      const existing = inflight.get(request.requestId)
      if (existing) existing.abort()
      const controller = new AbortController()
      inflight.set(request.requestId, controller)

      // Capture session-bound values synchronously before any await so switching
      // workspaces mid-flight never mixes an old transcript with a new checkout.
      const cwd = deps.getActiveCwd()
      const activeModel = deps.getActiveModelInfo()
      const agentDir = deps.getAgentDir()

      try {
        const [runtime, transcript] = await Promise.all([
          deps.getModelsRuntime(),
          deps.getRecentTranscript().catch(() => []),
        ])
        const model = await resolveModel(runtime, request, activeModel, agentDir)
        const attachments = readSafeAttachments(cwd, request.attachedFiles)
        const context: Context = {
          systemPrompt: buildSystemPrompt(cwd, transcript, attachments),
          messages: buildMessages(request, model),
        }

        const stream = runtime.models.streamSimple(model, context, { signal: controller.signal })
        let fullText = ''
        for await (const event of stream) {
          if (controller.signal.aborted) break
          if (event.type === 'text_delta') {
            fullText += event.delta
            emit({ type: 'delta', requestId: request.requestId, delta: event.delta })
          } else if (event.type === 'error') {
            emit({
              type: 'error',
              requestId: request.requestId,
              error: event.error.errorMessage ?? 'Side question failed.',
            })
            return
          }
        }

        if (controller.signal.aborted) {
          emit({ type: 'done', requestId: request.requestId, text: fullText, model: model.id })
          return
        }

        const finalMsg = await stream.result().catch(() => null)
        const finalText =
          fullText ||
          (finalMsg?.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join('') ??
            '')
        emit({
          type: 'done',
          requestId: request.requestId,
          text: finalText,
          model: model.id,
          usage: finalMsg
            ? {
                input: finalMsg.usage.input,
                output: finalMsg.usage.output,
                total: finalMsg.usage.totalTokens,
              }
            : undefined,
        })
      } catch (err) {
        if (controller.signal.aborted) {
          emit({ type: 'done', requestId: request.requestId, text: '' })
          return
        }
        emit({
          type: 'error',
          requestId: request.requestId,
          error: err instanceof Error ? err.message : String(err),
        })
      } finally {
        if (inflight.get(request.requestId) === controller) inflight.delete(request.requestId)
      }
    },

    abort(requestId: string): boolean {
      const controller = inflight.get(requestId)
      if (!controller) return false
      controller.abort()
      inflight.delete(requestId)
      return true
    },

    abortAll(): void {
      for (const controller of inflight.values()) controller.abort()
      inflight.clear()
    },
  }
}
