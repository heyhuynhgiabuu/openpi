import { defineExtension, defineTool, type ToolExecutionResult } from '@earendil-works/pi-durable'
import { num, obj, opt, str, unknown } from '@earendil-works/pi-schema'
import { ArtifactStoreError, type ArtifactStore } from '../../services/artifactStore'

export const COCA_ARTIFACT_EXTENSION = 'coca.artifact'

// `type` (not `interface`) is required so `ArtifactSummaryPayload` satisfies `JsonValue`'s index signature.
export type ArtifactSummaryPayload = {
  artifactId: string
  title: string
  version: number
  updatedAt: string
}

/**
 * First-party durable extension `coca.artifact`:
 * - Stores HTML strictly in `conversation_artifacts` (never in `pi_entries`, tool output, or
 *   `structuredOutput`).
 * - All tools are `deferred: true` and `callers: ['model']`.
 */
export function createCocaArtifactExtension(store: ArtifactStore) {
  const publishTool = defineTool({
    name: 'artifact_publish',
    description:
      'Create or update a persisted sandboxed HTML artifact attached to this conversation. HTML executes in an opaque-origin iframe with network disabled (connect-src none). For state persistence across reloads, listen for { type: "coca:artifact:init", nonce, state } and post { type: "coca:artifact:setState", nonce, state } back to window.parent.',
    deferred: true,
    callers: ['model'],
    replay: 'unsafe',
    parameters: obj({
      title: str({ description: 'Short human-readable artifact title.', minLength: 1 }),
      html: str({ description: 'Complete self-contained HTML document (<= 2 MiB).' }),
      artifactId: opt(str({ description: 'Existing artifact ID in this conversation to update.' })),
      initialState: opt(unknown({ description: 'Optional initial JSON state (<= 64 KiB).' })),
    }),
    structuredOutputSchema: obj({
      artifactId: str(),
      title: str(),
      version: num(),
      updatedAt: str(),
    }),
    execute: async (params, api) => {
      try {
        const saved = await store.publish({
          conversationId: Number(api.conversationId),
          title: params.title,
          html: params.html,
          artifactId: params.artifactId,
          initialState: params.initialState,
        })
        const summary: ArtifactSummaryPayload = {
          artifactId: saved.id,
          title: saved.title,
          version: saved.version,
          updatedAt: saved.updatedAt,
        }
        return {
          output: [
            {
              type: 'text',
              text: `Published sandboxed artifact "${saved.title}" (id: ${saved.id}, v${saved.version}).`,
            },
          ],
          structuredOutput: summary,
          details: summary,
        } satisfies ToolExecutionResult<ArtifactSummaryPayload>
      } catch (error) {
        const message =
          error instanceof ArtifactStoreError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error)
        return {
          output: [{ type: 'text', text: `Failed to publish artifact: ${message}` }],
          isError: true,
        }
      }
    },
  })

  const listTool = defineTool({
    name: 'artifact_list',
    description: 'List metadata for persisted sandboxed artifacts attached to this conversation.',
    deferred: true,
    callers: ['model'],
    replay: 'safe',
    parameters: obj({}),
    execute: async (_params, api) => {
      const items = await store.list(Number(api.conversationId))
      const compact = items.map((item) => ({
        artifactId: item.id,
        title: item.title,
        version: item.version,
        updatedAt: item.updatedAt,
      }))
      return {
        output: [
          {
            type: 'text',
            text:
              compact.length === 0 ? 'No artifacts in this conversation.' : JSON.stringify(compact),
          },
        ],
        details: { artifacts: compact },
      }
    },
  })

  const getTool = defineTool({
    name: 'artifact_get',
    description: 'Read metadata and current saved JSON state of an artifact in this conversation.',
    deferred: true,
    callers: ['model'],
    replay: 'safe',
    parameters: obj({
      artifactId: str({ description: 'Artifact ID to inspect.', minLength: 1 }),
    }),
    execute: async (params, api) => {
      const item = await store.get(params.artifactId)
      if (!item || item.conversationId !== Number(api.conversationId)) {
        return {
          output: [{ type: 'text', text: `Artifact "${params.artifactId}" not found.` }],
          isError: true,
        }
      }
      return {
        output: [
          {
            type: 'text',
            text: JSON.stringify({
              artifactId: item.id,
              title: item.title,
              version: item.version,
              updatedAt: item.updatedAt,
              state: item.state,
            }),
          },
        ],
        details: { artifactId: item.id, title: item.title, version: item.version },
      }
    },
  })

  return defineExtension({
    name: COCA_ARTIFACT_EXTENSION,
    tools: [publishTool, listTool, getTool],
  })
}
