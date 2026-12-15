import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import type { Registry } from '@earendil-works/pi-durable'
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode'
import { readSettingsFlags } from '../../services/mcpConfigRead'

export interface DurableCodemodeHandle {
  installed: boolean
  extensionName?: string
  close: () => Promise<void>
}

export interface DurableCodemodeOptions {
  /** Explicit override; defaults to enabled unless `-builtin:codemode` is set in settings.json. */
  enabled?: boolean
  userAgentDir?: string
  workspacePath?: string | null
  projectTrusted?: boolean
}

export function isCodemodeDisabledInSettings(options: DurableCodemodeOptions): boolean {
  if (!options.userAgentDir) return false
  const flags = readSettingsFlags({
    agentDir: options.userAgentDir,
    cwd: options.workspacePath ?? '',
    workspaceTrusted: options.projectTrusted === true && Boolean(options.workspacePath),
  })
  return flags.disabledBuiltins.has('codemode')
}

export function disabledCodemodeExtensionFor(
  extensionName: string | undefined,
  options: DurableCodemodeOptions
): string[] {
  if (!extensionName || !options.workspacePath) return []
  return isCodemodeDisabledInSettings(options) ? [extensionName] : []
}

/**
 * Install `@earendil-works/pi-durable/codemode` backed by a worker-thread QuickJS
 * `CodemodeSandbox`. Always returns a `close` handle that aborts any in-flight VM runs.
 */
export function installDurableCodemode(
  registry: Registry,
  options: DurableCodemodeOptions = {}
): DurableCodemodeHandle {
  if (options.enabled === false || isCodemodeDisabledInSettings(options)) {
    return { installed: false, close: async () => {} }
  }
  const sandbox = new CodemodeSandbox()
  const extension = createCodemodeExtension({ sandbox })
  try {
    registry.install(extension)
  } catch (error) {
    void sandbox.close().catch(() => undefined)
    throw error
  }
  return {
    installed: true,
    extensionName: extension.name,
    close: () => sandbox.close(),
  }
}
