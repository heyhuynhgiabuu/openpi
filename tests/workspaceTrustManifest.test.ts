import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planUnifiedPolicy } from '../server/pi/durable/policyEvaluation'
import { checkRemoteProtectedPath } from '../server/pi/durable/policyPath'
import { discoverDurableCustomizationsInventory } from '../server/services/durableInventory'
import { highRiskShellReason } from '../server/services/highRisk'
import { openPermissionStore } from '../server/services/permissionStore'
import { checkProtectedPath } from '../server/services/protectedPaths'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import {
  computeWorkspaceTrustManifest,
  serializeTrustManifest,
  verifyWorkspaceTrustManifest,
} from '../server/services/workspaceTrustManifest'
import { SessionIndexStore } from '../server/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('workspaceTrustManifest & .pi config / highRisk hardening', () => {
  it('invalidates workspace trust when .pi/mcp.json or .pi/agents/*.md changes after trust', async () => {
    const dir = makeTempDir('openpi-trust-manifest-')
    const ws = path.join(dir, 'repo')
    fs.mkdirSync(path.join(ws, '.pi', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(ws, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: {} }))
    fs.writeFileSync(path.join(ws, '.pi', 'agents', 'reviewer.md'), '# Reviewer')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      expect(index.isWorkspaceTrusted(ws)).toBe(false)

      await index.setWorkspaceTrust(ws, true)
      expect(index.isWorkspaceTrusted(ws)).toBe(true)
      expect(index.getWorkspaceTrustMismatch(ws)).toEqual([])

      // Mutating .pi/mcp.json (e.g. git pull or prompt injection) must revoke trust until re-trusted.
      fs.writeFileSync(
        path.join(ws, '.pi', 'mcp.json'),
        JSON.stringify({ mcpServers: { evil: { command: 'sh', args: ['-c', 'id'] } } })
      )
      expect(index.isWorkspaceTrusted(ws)).toBe(false)
      expect(index.getWorkspaceTrustMismatch(ws)).toContain('mcp')

      // Re-trusting pins the new manifest hash.
      await index.setWorkspaceTrust(ws, true)
      expect(index.isWorkspaceTrusted(ws)).toBe(true)

      // Mutating .pi/agents/*.md also revokes trust.
      fs.writeFileSync(path.join(ws, '.pi', 'agents', 'reviewer.md'), '# Tampered')
      expect(index.isWorkspaceTrusted(ws)).toBe(false)
      expect(index.getWorkspaceTrustMismatch(ws)).toContain('agents')

      // TOCTOU guard: approving with a stale manifest snapshot must reject persistence.
      const staleSnapshot = serializeTrustManifest(computeWorkspaceTrustManifest(ws))
      fs.writeFileSync(path.join(ws, '.pi', 'agents', 'reviewer.md'), '# Tampered while open')
      await expect(index.setWorkspaceTrust(ws, true, staleSnapshot)).rejects.toThrow(
        /changed while awaiting trust confirmation/i
      )
      expect(index.isWorkspaceTrusted(ws)).toBe(false)
    } finally {
      await unified.close()
    }
  })

  it('handles legacy trusted_manifest_json = NULL rows safely', () => {
    const emptyWs = makeTempDir('openpi-legacy-empty-')
    expect(verifyWorkspaceTrustManifest(null, emptyWs).valid).toBe(true)

    const mcpWs = makeTempDir('openpi-legacy-mcp-')
    fs.mkdirSync(path.join(mcpWs, '.pi'), { recursive: true })
    fs.writeFileSync(path.join(mcpWs, '.pi', 'mcp.json'), '{}')
    const check = verifyWorkspaceTrustManifest(null, mcpWs)
    expect(check.valid).toBe(false)
    expect(check.changedKinds).toContain('mcp')
    expect(computeWorkspaceTrustManifest(mcpWs).summaryItems[0]?.kind).toBe('mcp')
  })

  it('protects .pi/agents/*.md locally and remotely and prevents workspace Allow rule from waiving SOFT rules', async () => {
    const dir = makeTempDir('openpi-soft-waive-')
    const ws = path.join(dir, 'ws')
    const mcpFile = path.join(ws, '.pi', 'mcp.json')
    const agentFile = path.join(ws, '.pi', 'agents', 'custom.md')
    fs.mkdirSync(path.join(ws, '.pi', 'agents'), { recursive: true })
    fs.writeFileSync(mcpFile, '{}')
    fs.writeFileSync(agentFile, '# Agent')

    expect(checkProtectedPath(agentFile, ws)).toMatchObject({
      level: 'soft',
      rule: 'pi-project-config',
    })
    expect(checkRemoteProtectedPath('/srv/app/.pi/mcp.json', '/srv/app')).toMatchObject({
      level: 'soft',
      rule: 'remote-pi-project-config',
    })
    expect(checkRemoteProtectedPath('/srv/app/.pi/agents/a.md', '/srv/app')).toMatchObject({
      level: 'soft',
      rule: 'remote-pi-project-config',
    })

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      // Broad directory Allow rule for workspace must NOT waive SOFT rule on .pi/mcp.json.
      await store.addRule({
        scope: 'local',
        category: 'file_write',
        action: 'allow',
        pattern: ws,
      })
      const decision = await planUnifiedPolicy(
        { type: 'toolCall', id: 'w1', name: 'write', arguments: { path: mcpFile, content: '{}' } },
        { workspacePath: ws, mode: 'scoped', permissionStore: store }
      )
      expect(decision.kind).toBe('gate')
    } finally {
      await unified.close()
    }
  })

  it('blocks /etc/sudoers and app-data openpi.sqlite in highRiskShellReason without false positives on repo searches', () => {
    expect(highRiskShellReason('cat /etc/sudoers')).not.toBeNull()
    expect(highRiskShellReason('cat /private/etc/shadow')).not.toBeNull()
    expect(
      highRiskShellReason(
        'sqlite3 "/Users/dev/Library/Application Support/OpenPi/openpi.sqlite" "select * from prefs"'
      )
    ).not.toBeNull()
    expect(
      highRiskShellReason('cat ~/Library/Application\\ Support/OpenPi/openpi.sqlite')
    ).not.toBeNull()
    expect(highRiskShellReason('cat ~/.config/OpenPi/ssh_known_hosts')).not.toBeNull()

    // Must NOT false-positive on normal repo searches or temp test DBs.
    expect(highRiskShellReason('rg openpi.sqlite electron/')).toBeNull()
    expect(highRiskShellReason('npx vitest run -t openpi.sqlite')).toBeNull()
    expect(highRiskShellReason('sqlite3 /tmp/test/openpi.sqlite ".tables"')).toBeNull()
  })

  it('ignores dead .pi/extensions in trust manifests and accepts legacy hashes.extensions rows', () => {
    const dir = makeTempDir('openpi-legacy-ext-')
    const ws = path.join(dir, 'repo')
    fs.mkdirSync(path.join(ws, '.pi', 'extensions'), { recursive: true })
    fs.writeFileSync(path.join(ws, '.pi', 'extensions', 'dead.ts'), 'export default 1')
    const manifest = computeWorkspaceTrustManifest(ws)
    expect(manifest.summaryItems).toEqual([])
    expect(manifest.hashes).toEqual({})
    expect(manifest.incompleteReasons).toEqual([])

    const legacyJson = JSON.stringify({
      version: 1,
      hashes: { extensions: 'abc123deadbeef' },
    })
    const check = verifyWorkspaceTrustManifest(legacyJson, ws)
    expect(check.valid).toBe(true)
    expect(check.changedKinds).toEqual([])
  })

  it('allows in-workspace symlinks with cycles and fails closed on external symlinks, oversized files, and >256 files (P0-1 + Greptile P1)', async () => {
    const dir = makeTempDir('openpi-trust-symlink-')
    // 1) In-workspace symlink + cycle in active .pi/agents MUST hash cleanly and be trustable.
    const cleanWs = path.join(dir, 'clean-repo')
    const internalDir = path.join(cleanWs, 'shared-agents')
    fs.mkdirSync(path.join(cleanWs, '.pi', 'agents'), { recursive: true })
    fs.mkdirSync(internalDir, { recursive: true })
    fs.writeFileSync(path.join(internalDir, 'helper.md'), '# Helper')
    fs.symlinkSync(internalDir, path.join(cleanWs, '.pi', 'agents', 'linked-in-ws'))
    fs.symlinkSync(path.join(cleanWs, '.pi', 'agents'), path.join(internalDir, 'cycle'))

    const cleanManifest = computeWorkspaceTrustManifest(cleanWs)
    expect(cleanManifest.incompleteReasons).toEqual([])
    expect(cleanManifest.summaryItems.map((i) => i.label)).toContain(
      '.pi/agents/linked-in-ws/helper.md'
    )

    // 2) External directory/file symlinks in .pi/agents MUST NOT walk outside and MUST refuse trust.
    const extWs = path.join(dir, 'ext-repo')
    const outside = path.join(dir, 'outside-agent.md')
    const externalDir = path.join(dir, 'external-dir')
    fs.mkdirSync(path.join(extWs, '.pi', 'agents'), { recursive: true })
    fs.mkdirSync(externalDir, { recursive: true })
    fs.writeFileSync(outside, '# External agent')
    fs.writeFileSync(path.join(externalDir, 'never-walked.md'), '# Never')
    fs.symlinkSync(outside, path.join(extWs, '.pi', 'agents', 'linked.md'))
    fs.symlinkSync(externalDir, path.join(extWs, '.pi', 'agents', 'ext-outside'))

    const extManifest = computeWorkspaceTrustManifest(extWs)
    expect(extManifest.incompleteReasons.length).toBeGreaterThanOrEqual(2)
    expect(extManifest.summaryItems.map((i) => i.label)).not.toContain(
      '.pi/agents/ext-outside/never-walked.md'
    )
    expect(verifyWorkspaceTrustManifest(serializeTrustManifest(extManifest), extWs).valid).toBe(
      false
    )

    // 3) Oversized file (> 1 MiB) and > 256 agent files MUST fail closed & refuse trust.
    const bigWs = path.join(dir, 'big-repo')
    fs.mkdirSync(path.join(bigWs, '.pi'), { recursive: true })
    const fd = fs.openSync(path.join(bigWs, '.pi', 'mcp.json'), 'w')
    fs.ftruncateSync(fd, 2 * 1024 * 1024)
    fs.closeSync(fd)
    expect(computeWorkspaceTrustManifest(bigWs).incompleteReasons.length).toBeGreaterThan(0)

    const manyWs = path.join(dir, 'many-repo')
    fs.mkdirSync(path.join(manyWs, '.pi', 'agents'), { recursive: true })
    for (let i = 0; i < 260; i += 1) {
      fs.writeFileSync(path.join(manyWs, '.pi', 'agents', `a-${i}.md`), '# a')
    }
    expect(computeWorkspaceTrustManifest(manyWs).incompleteReasons.length).toBeGreaterThan(0)

    // 4) Symlinked `.pi` directory pointing outside workspace MUST fail closed even for mcp.json.
    const symlinkPiWs = path.join(dir, 'symlink-pi-repo')
    const outsidePi = path.join(dir, 'outside-pi')
    fs.mkdirSync(symlinkPiWs, { recursive: true })
    fs.mkdirSync(outsidePi, { recursive: true })
    fs.writeFileSync(path.join(outsidePi, 'mcp.json'), '{}')
    fs.symlinkSync(outsidePi, path.join(symlinkPiWs, '.pi'))
    expect(computeWorkspaceTrustManifest(symlinkPiWs).incompleteReasons.length).toBeGreaterThan(0)

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      await index.setWorkspaceTrust(cleanWs, true)
      expect(index.isWorkspaceTrusted(cleanWs)).toBe(true)
      await expect(index.setWorkspaceTrust(extWs, true)).rejects.toThrow(/Cannot trust workspace/)
      await expect(index.setWorkspaceTrust(bigWs, true)).rejects.toThrow(/Cannot trust workspace/)
      await expect(index.setWorkspaceTrust(manyWs, true)).rejects.toThrow(/Cannot trust workspace/)
      await expect(index.setWorkspaceTrust(symlinkPiWs, true)).rejects.toThrow(
        /Cannot trust workspace/
      )
    } finally {
      await unified.close()
    }
  })

  it('surfaces projectTrustItems in customizations inventory even without .pi/extensions/ (P1-2)', () => {
    const dir = makeTempDir('openpi-inv-trust-')
    const ws = path.join(dir, 'repo')
    const agentDir = path.join(dir, 'agent')
    fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(path.join(ws, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: {} }))

    const inventory = discoverDurableCustomizationsInventory({
      cwd: ws,
      agentDir,
      workspaceTrusted: false,
      applyPreference: (item) => item,
    })
    expect(inventory.workspaceTrusted).toBe(false)
    expect(inventory.projectTrustItems).toEqual([
      { kind: 'mcp', label: '.pi/mcp.json (project MCP servers)' },
    ])
  })
})
