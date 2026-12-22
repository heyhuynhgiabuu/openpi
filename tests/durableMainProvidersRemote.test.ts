import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDurableMainProviders } from '../electron/session/durableMainProviders'
import { createRemoteTargetStore } from '../electron/session/remoteTargetStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('durableMainProviders remote ssh: workspace guard', () => {
  it('never scans host CWD resources for a trusted ssh: workspace key', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-prov-ssh-')))
    tempDirs.push(root)
    const agentDir = path.join(root, 'agent')
    const hostWs = path.join(root, 'host-ws')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(hostWs, '.git'), { recursive: true })
    fs.mkdirSync(path.join(hostWs, '.agents', 'skills', 'secret-host'), { recursive: true })
    fs.writeFileSync(
      path.join(hostWs, '.agents', 'skills', 'secret-host', 'SKILL.md'),
      '---\nname: secret-host\ndescription: host only\n---\nhost secret skill\n'
    )

    const db: UnifiedDatabase = await openUnifiedDatabase(path.join(root, 'openpi.sqlite'))
    const prevCwd = process.cwd()
    try {
      const sessionIndex = await SessionIndexStore.open(db.db)
      const remoteTargetStore = createRemoteTargetStore(db.db, path.join(root, 'known_hosts'))
      const target = await remoteTargetStore.saveTarget({ host: 'dev.test', label: 'Dev' })
      const sshKey = await remoteTargetStore.upsertRemoteWorkspace(target.id, '/srv/app')
      await sessionIndex.upsertWorkspace(hostWs)
      await sessionIndex.setWorkspaceTrust(hostWs, true)
      await sessionIndex.setWorkspaceTrust(sshKey, true)

      const providers = createDurableMainProviders({
        getModelsRuntime: vi.fn(),
        getCredentialStore: vi.fn(),
        getAgentDir: () => agentDir,
        sessionIndex,
        emitLoginEvent: () => undefined,
        onError: () => undefined,
      })

      process.chdir(hostWs)
      expect(providers.listSkills(hostWs).some((skill) => skill.name === 'secret-host')).toBe(true)
      expect(
        providers.listSlashCommands(hostWs).some((cmd) => cmd.name === 'skill:secret-host')
      ).toBe(true)
      expect(providers.listSkills(sshKey).some((skill) => skill.name === 'secret-host')).toBe(false)
      expect(
        providers.listSlashCommands(sshKey).some((cmd) => cmd.name === 'skill:secret-host')
      ).toBe(false)
    } finally {
      process.chdir(prevCwd)
      await db.close()
    }
  })
})
