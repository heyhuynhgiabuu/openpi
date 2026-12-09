import fs from 'node:fs'
import path from 'node:path'
import type { IpcMain } from 'electron'
import type {
  ListDirectoryResult,
  PromptTemplate,
  SkillItem,
  SlashCommandItem,
  TaskAgentInfo,
} from '../../src/lib/ipc'
import { IPC, listDirectoryRequestSchema, readSkillFileRequestSchema } from '../../src/lib/ipc'
import { getDefaultPiAgentDir, listTaskAgents } from '../services/taskAgents'
import type { DurableMainHost } from '../session/durableMainHost'

interface ResourcesIpcDeps {
  ipcMain: IpcMain
  activeWorkspacePath: () => string | null
  getCwd: () => string | null
  getDurableMainHost: () => DurableMainHost | null
}

export function registerResourcesIpc(deps: ResourcesIpcDeps): void {
  deps.ipcMain.handle(IPC.LIST_PROMPT_TEMPLATES, async (): Promise<PromptTemplate[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listPromptTemplates(deps.activeWorkspacePath() ?? undefined)
  })

  deps.ipcMain.handle(IPC.LIST_SLASH_COMMANDS, async (): Promise<SlashCommandItem[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listSlashCommands(deps.activeWorkspacePath() ?? undefined)
  })

  deps.ipcMain.handle(IPC.LIST_SKILLS, async (): Promise<SkillItem[]> => {
    const durable = deps.getDurableMainHost()
    if (!durable) return []
    return durable.providers.listSkills(deps.activeWorkspacePath() ?? undefined)
  })

  deps.ipcMain.handle(IPC.GET_TASK_AGENTS, async (): Promise<TaskAgentInfo[]> => {
    const cwd = deps.activeWorkspacePath()
    if (!cwd) return []
    return listTaskAgents({ agentDir: getDefaultPiAgentDir(), cwd })
  })

  deps.ipcMain.handle(IPC.READ_SKILL_FILE, async (_event, raw: unknown): Promise<string | null> => {
    const { path: filePath } = readSkillFileRequestSchema.parse(raw)
    const durable = deps.getDurableMainHost()
    if (!durable) return null
    return durable.providers.readSkillFile(filePath, deps.activeWorkspacePath() ?? undefined)
  })

  deps.ipcMain.handle(IPC.LIST_DIRECTORY, (_event, raw: unknown): ListDirectoryResult => {
    const cwd = deps.getCwd()
    if (!cwd) return []
    const { path: relPath } = listDirectoryRequestSchema.parse(raw)
    const full = path.resolve(cwd, relPath)
    const sep = path.sep
    if (full !== cwd && !full.startsWith(cwd + sep)) return []
    try {
      return fs
        .readdirSync(full, { withFileTypes: true })
        .filter((entry) => entry.name.endsWith('.md') || entry.isDirectory())
        .map((entry) => ({
          name: entry.name,
          path: path.join(relPath, entry.name),
          isDirectory: entry.isDirectory(),
        }))
    } catch {
      return []
    }
  })
}
