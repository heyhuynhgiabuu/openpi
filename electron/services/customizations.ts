import type { CustomizationsInventory } from '../../src/lib/ipc'
import { discoverDurableCustomizationsInventory } from './durableInventory'
import { inspectMcpAndBuiltins } from './mcpStatus'

export async function discoverCustomizations(options: {
  cwd: string | null
  agentDir: string
  workspaceTrusted: boolean
  runtime?: 'sdk' | 'durable'
}): Promise<CustomizationsInventory> {
  const { cwd, agentDir, workspaceTrusted } = options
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
  })
}
