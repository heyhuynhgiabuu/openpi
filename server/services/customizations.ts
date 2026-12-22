import type { CustomizationsInventory, McpOAuthStatus } from '../../src/lib/ipc'
import { discoverDurableCustomizationsInventory } from './durableInventory'
import { inspectMcpAndBuiltins } from './mcpStatus'

export async function discoverCustomizations(options: {
  cwd: string | null
  agentDir: string
  workspaceTrusted: boolean
  runtime?: 'sdk' | 'durable'
  oauthStatuses?: ReadonlyMap<string, McpOAuthStatus>
}): Promise<CustomizationsInventory> {
  const { cwd, agentDir, workspaceTrusted, oauthStatuses } = options
  if (!cwd) {
    return {
      cwd: null,
      workspaceTrusted: false,
      runtime: 'durable',
      mcpStatus: inspectMcpAndBuiltins({
        agentDir,
        cwd: null,
        workspaceTrusted: false,
        runtime: 'durable',
        oauthStatusForUrl: oauthStatuses
          ? (url) => oauthStatuses.get(url) ?? 'signed_out'
          : undefined,
      }),
      items: [],
      diagnostics: [],
    }
  }
  return discoverDurableCustomizationsInventory({
    cwd,
    agentDir,
    workspaceTrusted,
    applyPreference: (item) => item,
    oauthStatuses,
  })
}
