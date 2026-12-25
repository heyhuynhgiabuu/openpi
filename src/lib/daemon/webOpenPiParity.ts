import { z } from 'zod'
import {
  diagnosticsBundleSchema,
  mcpMutationResultSchema,
  mcpSignInResultSchema,
  networkProxyStatusSchema,
  skillItemSchema,
  subagentPresetInfoSchema,
  taskAgentInfoSchema,
  type McpCompleteSignInRequest,
  type McpOAuthEvent,
  type McpOAuthServerRequest,
  type McpRemoveServerRequest,
  type McpSaveServerRequest,
  type McpUpdateServerRequest,
  type ProviderLoginEvent,
  type SideQuestionAskRequest,
  type SideQuestionEvent,
} from '../ipc'
import {
  reviewSeenBucketSnapshotSchema,
  type ReviewSeenEntry,
  type ReviewSeenSource,
} from '../reviewSeenStorage'
import type { WebTabState } from './webOpenPiState'

const defaultProjectTrustSchema = z.enum(['ask', 'always', 'never'])
const startedSchema = z.object({ started: z.boolean() })
const abortedSchema = z.object({ aborted: z.boolean() })
const mcpStdioConfirmInfoSchema = z.object({
  name: z.string(),
  command: z.string(),
  cwd: z.string().optional(),
})

function subscribeSet<T>(set: Set<T>, item: T): () => void {
  set.add(item)
  return () => {
    set.delete(item)
  }
}

export function createWebParityMethods(state: WebTabState) {
  const { client } = state
  const currentCwdParam = () => (state.activeRootCwd ? { cwd: state.activeRootCwd } : {})

  return {
    listSkills: () =>
      client.rpc('resources.listSkills', currentCwdParam(), z.array(skillItemSchema)),
    readSkillFile: (filePath: string) =>
      client.rpc(
        'resources.readSkillFile',
        { path: filePath, ...currentCwdParam() },
        z.string().nullable()
      ),
    getTaskAgents: () =>
      client.rpc('resources.getTaskAgents', currentCwdParam(), z.array(taskAgentInfoSchema)),
    listSubagentPresets: () =>
      client.rpc(
        'resources.listSubagentPresets',
        currentCwdParam(),
        z.array(subagentPresetInfoSchema)
      ),

    getDefaultProjectTrust: () =>
      client.rpc('settings.getDefaultProjectTrust', {}, defaultProjectTrustSchema),
    setDefaultProjectTrust: async (defaultProjectTrust: 'ask' | 'always' | 'never') => {
      await client.rpc('settings.setDefaultProjectTrust', { defaultProjectTrust })
    },

    getChangelog: () => client.rpc('app.getChangelog', {}, z.string().nullable()),
    getDiagnosticsBundle: () =>
      client.rpc('diagnostics.getBundle', currentCwdParam(), diagnosticsBundleSchema),
    getNetworkProxyStatus: () =>
      client.rpc('diagnostics.getNetworkProxyStatus', {}, networkProxyStatusSchema),

    getMcpStdioConfirmInfo: (input: { name: string }) =>
      client.rpc('mcp.getStdioConfirmInfo', input, mcpStdioConfirmInfoSchema.nullable()),
    saveMcpServer: (input: McpSaveServerRequest) =>
      client.rpc('mcp.saveServer', { ...input }, mcpMutationResultSchema),
    updateMcpServer: (input: McpUpdateServerRequest) =>
      client.rpc('mcp.updateServer', { ...input }, mcpMutationResultSchema),
    removeMcpServer: (input: McpRemoveServerRequest) =>
      client.rpc('mcp.removeServer', { ...input }, mcpMutationResultSchema),
    reloadMcp: () => client.rpc('mcp.reload', {}, mcpMutationResultSchema),
    signInMcpServer: (input: McpOAuthServerRequest) =>
      client.rpc('mcp.signIn', { ...input, ...currentCwdParam() }, mcpSignInResultSchema),
    completeMcpSignIn: (input: McpCompleteSignInRequest) =>
      client.rpc('mcp.completeSignIn', { ...input }, mcpMutationResultSchema),
    cancelMcpSignIn: (input: McpOAuthServerRequest) =>
      client.rpc('mcp.cancelSignIn', { ...input }, mcpMutationResultSchema),
    onMcpOAuthEvent: (cb: (event: McpOAuthEvent) => void): (() => void) =>
      state.mcpOAuthEvents.subscribe(cb),
    signOutMcpServer: (input: McpOAuthServerRequest) =>
      client.rpc('mcp.signOut', { ...input, ...currentCwdParam() }, mcpMutationResultSchema),

    loginProvider: async (providerId: string): Promise<void> => {
      await client.rpc('providers.login', { providerId }, startedSchema)
    },
    cancelProviderLogin: async (providerId?: string): Promise<void> => {
      await client.rpc('providers.cancelLogin', providerId ? { providerId } : {})
    },
    logoutProvider: async (providerId: string): Promise<void> => {
      await client.rpc('providers.logout', { providerId })
    },
    resolveProviderPrompt: async (providerId: string, value: string): Promise<void> => {
      await client.rpc('providers.resolvePrompt', { providerId, value })
    },
    onProviderLoginEvent: (cb: (event: ProviderLoginEvent) => void): (() => void) =>
      subscribeSet(state.providerLoginEvents, cb),

    sideQuestion: {
      ask: (request: SideQuestionAskRequest) => {
        const conversationId = state.activeConversationId
        const body =
          conversationId !== null
            ? { ...request, conversationId }
            : state.activeCwd
              ? { ...request, cwd: state.activeCwd }
              : { ...request }
        return client.rpc('sideQuestion.ask', body, startedSchema)
      },
      abort: (requestId: string) => client.rpc('sideQuestion.abort', { requestId }, abortedSchema),
      onEvent: (cb: (event: SideQuestionEvent) => void): (() => void) =>
        subscribeSet(state.sideQuestionEvents, cb),
    },

    reviewSeen: {
      list: (cwd: string, source?: ReviewSeenSource) =>
        client.rpc(
          'reviewSeen.list',
          source ? { cwd, source } : { cwd },
          z.array(reviewSeenBucketSnapshotSchema)
        ),
      mark: (cwd: string, source: ReviewSeenSource, entries: ReadonlyArray<ReviewSeenEntry>) =>
        client.rpc(
          'reviewSeen.mark',
          { cwd, source, entries: [...entries] },
          reviewSeenBucketSnapshotSchema
        ),
      unmark: (cwd: string, source: ReviewSeenSource, path: string) =>
        client.rpc('reviewSeen.unmark', { cwd, source, path }, reviewSeenBucketSnapshotSchema),
      clear: async (cwd: string, source?: ReviewSeenSource) => {
        await client.rpc('reviewSeen.clear', source ? { cwd, source } : { cwd })
      },
      onChanged: (cb: (snapshot: z.infer<typeof reviewSeenBucketSnapshotSchema>) => void) =>
        subscribeSet(state.reviewSeenChanged, cb),
    },
  }
}
