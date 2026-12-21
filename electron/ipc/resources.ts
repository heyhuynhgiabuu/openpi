import fs from 'node:fs'
import path from 'node:path'
import type { IpcMain } from 'electron'
import type {
  ListDirectoryResult,
  PromptTemplate,
  SkillItem,
  SlashCommandItem,
  SubagentPresetInfo,
  TaskAgentInfo,
} from '../../src/lib/ipc'
import { IPC, listDirectoryRequestSchema, readSkillFileRequestSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { discoverSubagentPresets } from '../pi/durable/subagentAgents'
import { isPathInside } from '../../daemon/hostConfig'
import { getDefaultPiAgentDir, listTaskAgents } from '../services/taskAgents'
import type { DurableMainHost } from '../session/durableMainHost'
import { listRemoteWorkspaceDir } from './remoteFiles'

interface ResourcesIpcDeps {
  ipcMain: IpcMain
  activeWorkspacePath: () => string | null
  getCwd: () => string | null
  getAgentDir?: () => string
  isWorkspaceTrusted?: (cwd: string) => boolean
  getDurableMainHost: () => DurableMainHost | null
}

export function registerResourcesIpc(deps: ResourcesIpcDeps): void {
  const localActiveCwd = (): string | undefined => {
    const active = deps.getCwd() ?? deps.activeWorkspacePath()
    return active && !isRemoteWorkspaceKey(active) ? active : undefined
  }

  deps.ipcMain.handle(IPC.LIST_PROMPT_TEMPLATES, async (): Promise<PromptTemplate[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listPromptTemplates(localActiveCwd())
  })

  deps.ipcMain.handle(IPC.LIST_SLASH_COMMANDS, async (): Promise<SlashCommandItem[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listSlashCommands(localActiveCwd())
  })

  deps.ipcMain.handle(IPC.LIST_SKILLS, async (): Promise<SkillItem[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listSkills(localActiveCwd())
  })

  deps.ipcMain.handle(IPC.GET_TASK_AGENTS, async (): Promise<TaskAgentInfo[]> => {
    const cwd = localActiveCwd()
    if (!cwd) return []
    return listTaskAgents({ agentDir: getDefaultPiAgentDir(), cwd })
  })

  deps.ipcMain.handle(IPC.LIST_SUBAGENT_PRESETS, async (): Promise<SubagentPresetInfo[]> => {
    const cwd = localActiveCwd()
    const trusted = cwd ? (deps.isWorkspaceTrusted?.(cwd) ?? false) : false
    const presets = discoverSubagentPresets({
      userAgentDir: deps.getAgentDir?.() ?? getDefaultPiAgentDir(),
      workspacePath: cwd ?? null,
      projectTrusted: trusted,
    })
    return presets
      .map((preset) => ({
        name: preset.name,
        description: preset.description,
        scope: preset.scope,
        readonly: preset.readonly,
        hidden: preset.hidden === true,
        proactive: preset.proactive === true,
        frontmatterModels: (preset.modelSpecs ?? []).map((spec) =>
          spec.thinking ? { model: spec.model, thinking: spec.thinking } : { model: spec.model }
        ),
        thinking: preset.thinking ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  deps.ipcMain.handle(IPC.READ_SKILL_FILE, async (_event, raw: unknown): Promise<string | null> => {
    const { path: filePath } = readSkillFileRequestSchema.parse(raw)
    const durable = deps.getDurableMainHost()
    if (!durable) return null
    return durable.providers.readSkillFile(filePath, localActiveCwd())
  })

  deps.ipcMain.handle(
    IPC.LIST_DIRECTORY,
    async (_event, raw: unknown): Promise<ListDirectoryResult> => {
      const cwd = deps.getCwd()
      if (!cwd) return []
      const { path: relPath } = listDirectoryRequestSchema.parse(raw)
      if (isRemoteWorkspaceKey(cwd)) {
        return listRemoteWorkspaceDir(deps.getDurableMainHost(), cwd, relPath)
      }
      const full = path.resolve(cwd, relPath)
      try {
        const realCwd = fs.realpathSync(cwd)
        const realFull = fs.realpathSync(full)
        if (!isPathInside(realCwd, realFull)) return []
        // A symlink is followed only when its target also stays inside the workspace, so a
        // skills or prompts folder linked to a shared checkout is listed and a link out is not.
        return fs.readdirSync(realFull, { withFileTypes: true }).flatMap((entry) => {
          if (!entry.isSymbolicLink()) {
            // realFull is already canonical and inside realCwd, so its real children are too.
            const isDirectory = entry.isDirectory()
            if (!isDirectory && !entry.name.endsWith('.md')) return []
            return [{ name: entry.name, path: path.join(relPath, entry.name), isDirectory }]
          }
          const entryPath = path.join(realFull, entry.name)
          let target: fs.Stats
          let realEntry: string
          try {
            target = fs.statSync(entryPath)
            realEntry = fs.realpathSync(entryPath)
          } catch {
            return []
          }
          if (!isPathInside(realCwd, realEntry)) return []
          const isDirectory = target.isDirectory()
          if (!isDirectory && !entry.name.endsWith('.md')) return []
          return [{ name: entry.name, path: path.join(relPath, entry.name), isDirectory }]
        })
      } catch {
        return []
      }
    }
  )
}
