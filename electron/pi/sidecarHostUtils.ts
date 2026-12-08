import { type ChildProcess, spawnSync } from 'node:child_process'
import { app, type UtilityProcess } from 'electron'
import type { SidecarCommand, SidecarMessage } from './sidecar'
import { sidecarCommandSchema } from './sidecarContracts'

export type SidecarProcess = UtilityProcess | ChildProcess

export type PendingRequest = {
  resolve: (msg: SidecarMessage) => void
  reject: (err: Error) => void
  timeout: NodeJS.Timeout
  expectedTypes: ReadonlySet<SidecarMessage['type']>
}

export function expectedResponseTypes(
  command: SidecarCommand
): ReadonlySet<SidecarMessage['type']> {
  switch (command.type) {
    case 'start_session':
    case 'reload_session':
    case 'fork_session':
      return new Set(['session_ready'])
    case 'get_stats':
      return new Set(['stats_result'])
    case 'get_models':
      return new Set(['models_result'])
    case 'execute_bash':
      return new Set(['bash_result'])
    case 'compact':
      return new Set(['compact_result'])
    case 'get_session_info':
      return new Set(['session_info_result'])
    case 'copy_last_assistant_text':
      return new Set(['last_assistant_text_result'])
    case 'get_settings':
      return new Set(['settings_result'])
    case 'get_default_project_trust':
      return new Set(['default_project_trust_result'])
    case 'get_providers':
      return new Set(['providers_result'])
    case 'set_provider_key':
    case 'remove_provider_key':
    case 'logout_provider':
      return new Set(['provider_mutation_result'])
    case 'login_provider':
      return new Set(['provider_login_event'])
    case 'list_prompt_templates':
      return new Set(['prompt_templates_result'])
    case 'list_slash_commands':
      return new Set(['slash_commands_result'])
    case 'list_skills':
      return new Set(['skills_result'])
    case 'read_skill_file':
      return new Set(['skill_file_result'])
    default:
      throw new Error(`Sidecar command does not support request correlation: ${command.type}`)
  }
}

export function isUtilityProcess(child: SidecarProcess): child is UtilityProcess {
  return 'postMessage' in child
}

export function findNodeExecutable(): string | null {
  // In the packaged app every module (including the Pi SDK) lives inside
  // app.asar. Standalone node cannot read ASAR archives, so the sidecar
  // would fail to require('@earendil-works/pi-coding-agent') and crash
  // immediately. Electron's utilityProcess has native ASAR support, so
  // always use it when packaged.
  if (app.isPackaged) return null

  // In development, prefer regular Node so user extensions with native
  // dependencies (e.g. better-sqlite3 in DCP) use the system-Node ABI
  // they were installed/rebuilt for.
  const candidates = [process.env.OPENPI_NODE_EXECUTABLE, 'node'].filter(
    (candidate): candidate is string => Boolean(candidate)
  )

  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['-e', 'process.exit(process.versions.electron ? 1 : 0)'], {
      encoding: 'utf-8',
      timeout: 3000,
    })
    if (result.status === 0) return candidate
  }

  return null
}

export function requestIdFromUnknown(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('requestId' in value)) return undefined
  return typeof value.requestId === 'string' ? value.requestId : undefined
}

export function sendToSidecar(child: SidecarProcess, command: SidecarCommand): void {
  const parsedCommand = sidecarCommandSchema.parse(command)
  if (isUtilityProcess(child)) {
    child.postMessage(parsedCommand)
    return
  }
  child.send(parsedCommand)
}
