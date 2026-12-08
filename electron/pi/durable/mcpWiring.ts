import type { Registry } from '@earendil-works/pi-durable'
import { createToolSearchExtension } from '@earendil-works/pi-durable/tool-search'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { loadDurableMcpConfig } from './mcpConfig'
import { loadMcpExtension } from './mcp'

/** Load configured MCP servers into `registry` alongside `tool_search`, collecting diagnostics. */
export async function installDurableMcp(
  registry: Registry,
  options: {
    agentDir: string
    workspacePath: string
    projectTrusted: boolean
  },
  diagnostics: CustomizationDiagnostic[]
): Promise<{ close: () => Promise<void> }> {
  const config = loadDurableMcpConfig(options)
  diagnostics.push(...config.errors.map((message) => ({ type: 'warning' as const, message })))
  const bridge = await loadMcpExtension(config.servers, options.workspacePath)
  diagnostics.push(...bridge.errors.map((message) => ({ type: 'warning' as const, message })))
  if (bridge.extension) {
    try {
      registry.install(bridge.extension)
      registry.install(createToolSearchExtension())
    } catch (error) {
      await bridge.close().catch(() => undefined)
      throw error
    }
  }
  return { close: bridge.close }
}
