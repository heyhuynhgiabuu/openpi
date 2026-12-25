import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { SessionSearchIndex } from '../../session/sessionSearchIndex'

export const COCA_SEARCH_EXTENSION = 'coca.search'

export interface SessionSearchToolDeps {
  readonly searchIndex: SessionSearchIndex
  readonly getWorkspacePath: (conversationId: number) => string | null
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
}

/**
 * First-party durable extension `coca.search`:
 * - `session_search`: searches past durable entries strictly within the current conversation or
 *   caller workspace (cross-workspace `scope: 'all'` is intentionally omitted so prompt injection
 *   cannot exfiltrate other workspaces).
 * - `session_read`: reads bounded entry history (including pre-compaction entries) strictly
 *   authorized for active, non-deleted, non-subagent conversations in the caller's workspace.
 */
export function createCocaSearchExtension(deps: SessionSearchToolDeps) {
  const searchTool = defineTool({
    name: 'session_search',
    description:
      'Search prior messages (including pre-compaction history) using SQLite FTS5. Defaults to the current conversation; pass scope="workspace" to search other sessions in the current workspace.',
    deferred: true,
    callers: ['model'],
    replay: 'safe',
    parameters: obj({
      query: str({ description: 'Search terms (matched literally).', minLength: 1 }),
      scope: opt(
        oneOf(['conversation', 'workspace'], {
          description: 'Search scope (default: "conversation").',
        })
      ),
      limit: opt(int({ description: 'Max hits (1-20, default 10).' })),
    }),
    execute: async (params, api) => {
      const convId = Number(api.conversationId)
      if (!(await deps.isAuthorizedConversation(convId))) {
        return {
          output: [
            { type: 'text', text: 'Current conversation is not authorized to search sessions.' },
          ],
          isError: true,
        }
      }
      const scope = params.scope ?? 'conversation'
      const limit = Math.min(Math.max(params.limit ?? 10, 1), 20)
      const queryInput: {
        query: string
        conversationId?: number
        workspacePath?: string
        limit: number
      } = { query: params.query, limit }
      let callerWs: string | null = null
      if (scope === 'conversation') {
        queryInput.conversationId = convId
      } else {
        callerWs = deps.getWorkspacePath(convId)
        if (!callerWs) {
          return {
            output: [{ type: 'text', text: 'Current conversation has no workspace path.' }],
            isError: true,
          }
        }
        queryInput.workspacePath = callerWs
      }
      const hits = await deps.searchIndex.search(queryInput)
      const filtered = []
      for (const hit of hits) {
        if (
          (await deps.isAuthorizedConversation(hit.conversationId)) &&
          (scope === 'conversation' || deps.getWorkspacePath(hit.conversationId) === callerWs)
        ) {
          filtered.push(hit)
        }
      }
      const text =
        filtered.length === 0
          ? 'No matching session entries found.'
          : filtered
              .map(
                (hit) =>
                  `[conv:${hit.conversationId} entry:${hit.entryId} ${hit.role}] ${hit.title}: ${hit.snippet}`
              )
              .join('\n')
      return {
        output: [{ type: 'text', text }],
        details: { count: filtered.length, scope },
      }
    },
  })

  const readTool = defineTool({
    name: 'session_read',
    description:
      'Read a bounded range of entries (including pre-compaction history) from an authorized non-deleted session in the current workspace.',
    deferred: true,
    callers: ['model'],
    replay: 'safe',
    parameters: obj({
      conversationId: opt(int({ description: 'Target conversation ID (default: current).' })),
      startEntryId: opt(int({ description: 'Minimum entry ID to read from (default: 0).' })),
      limit: opt(int({ description: 'Max entries to return (1-20, default 10).' })),
    }),
    execute: async (params, api) => {
      const callerId = Number(api.conversationId)
      if (!(await deps.isAuthorizedConversation(callerId))) {
        return {
          output: [
            { type: 'text', text: 'Current conversation is not authorized to read sessions.' },
          ],
          isError: true,
        }
      }
      const targetId = params.conversationId ?? callerId
      if (!(await deps.isAuthorizedConversation(targetId))) {
        return {
          output: [{ type: 'text', text: `Conversation ${targetId} is not authorized.` }],
          isError: true,
        }
      }
      if (targetId !== callerId) {
        const callerWs = deps.getWorkspacePath(callerId)
        const targetWs = deps.getWorkspacePath(targetId)
        if (!callerWs || !targetWs || callerWs !== targetWs) {
          return {
            output: [{ type: 'text', text: 'Cross-workspace session reads are not permitted.' }],
            isError: true,
          }
        }
      }
      const limit = Math.min(Math.max(params.limit ?? 10, 1), 20)
      const page = await deps.searchIndex.readEntriesPage({
        conversationId: targetId,
        startEntryId: params.startEntryId,
        limit,
      })
      const baseText =
        page.entries.length === 0
          ? 'No entries found in range.'
          : page.entries.map((e) => `[entry:${e.entryId} ${e.role}]\n${e.text}`).join('\n\n')
      const hint =
        page.truncated && page.nextStartEntryId !== null
          ? `\n[More entries remain; continue with startEntryId=${page.nextStartEntryId}.]`
          : ''
      return {
        output: [{ type: 'text', text: `${baseText}${hint}` }],
        details: {
          conversationId: targetId,
          count: page.entries.length,
          truncated: page.truncated,
          nextStartEntryId: page.nextStartEntryId,
        },
      }
    },
  })

  return defineExtension({
    name: COCA_SEARCH_EXTENSION,
    tools: [searchTool, readTool],
  })
}
