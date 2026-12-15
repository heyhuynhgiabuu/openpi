import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { checkRemoteProtectedPath } from '../electron/pi/durable/policyPath'
import {
  guardBrowserContents,
  setBrowserAgentNavGuard,
} from '../electron/services/browser/browserSession'
import { discoverDurableCustomizationsInventory } from '../electron/services/durableInventory'
import { highRiskShellReason } from '../electron/services/highRisk'
import { openPermissionStore } from '../electron/services/permissionStore'
import { checkProtectedPath } from '../electron/services/protectedPaths'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import {
  computeWorkspaceTrustManifest,
  serializeTrustManifest,
  verifyWorkspaceTrustManifest,
} from '../electron/services/workspaceTrustManifest'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setBrowserAgentNavGuard(null)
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

  it('hashes in-workspace symlinks, bounds external symlinks/large files without walking outside workspace (P0-1 + DoS)', () => {
    const dir = makeTempDir('openpi-trust-symlink-')
    const ws = path.join(dir, 'repo')
    const outside = path.join(dir, 'outside-agent.md')
    const externalDir = path.join(dir, 'external-dir')
    const internalDir = path.join(ws, 'shared-ext')
    fs.mkdirSync(path.join(ws, '.pi', 'agents'), { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi', 'extensions'), { recursive: true })
    fs.mkdirSync(externalDir, { recursive: true })
    fs.mkdirSync(internalDir, { recursive: true })
    fs.writeFileSync(outside, '# Original external agent')
    fs.writeFileSync(path.join(externalDir, 'never-walked.ts'), 'export default 99')
    fs.writeFileSync(path.join(internalDir, 'plugin.ts'), 'export default 1')

    fs.symlinkSync(outside, path.join(ws, '.pi', 'agents', 'linked.md'))
    // External directory symlink MUST NOT be recursively walked (prevents .pi/extensions/link -> ~ freeze).
    fs.symlinkSync(externalDir, path.join(ws, '.pi', 'extensions', 'ext-outside'))
    // In-workspace directory symlink + cycle MUST terminate cleanly and hash plugin.ts.
    fs.symlinkSync(internalDir, path.join(ws, '.pi', 'extensions', 'linked-in-ws'))
    fs.symlinkSync(path.join(ws, '.pi', 'extensions'), path.join(internalDir, 'cycle'))
    // Dangling symlink in .pi/agents.
    fs.symlinkSync(path.join(dir, 'missing-v1.md'), path.join(ws, '.pi', 'agents', 'dangling.md'))

    const first = computeWorkspaceTrustManifest(ws)
    expect(first.hashes.agents).toBeDefined()
    expect(first.hashes.extensions).toBeDefined()
    const labels = first.summaryItems.map((i) => i.label)
    expect(labels).toContain('.pi/agents/linked.md')
    expect(labels).toContain('.pi/extensions/linked-in-ws/plugin.ts')
    expect(labels).toContain('.pi/extensions/ext-outside')
    expect(labels).not.toContain('.pi/extensions/ext-outside/never-walked.ts')

    // Mutating the external symlink target (size/mtime change) must invalidate the stored manifest hash.
    const stored = JSON.stringify({ version: 1, hashes: first.hashes })
    fs.writeFileSync(outside, '# Tampered external agent with extra bytes')
    const afterTargetEdit = verifyWorkspaceTrustManifest(stored, ws)
    expect(afterTargetEdit.valid).toBe(false)
    expect(afterTargetEdit.changedKinds).toContain('agents')

    // Changing the dangling symlink target must also change the agents hash.
    fs.writeFileSync(outside, '# Original external agent')
    fs.unlinkSync(path.join(ws, '.pi', 'agents', 'dangling.md'))
    fs.symlinkSync(path.join(dir, 'missing-v2.md'), path.join(ws, '.pi', 'agents', 'dangling.md'))
    const afterDanglingRetarget = verifyWorkspaceTrustManifest(stored, ws)
    expect(afterDanglingRetarget.valid).toBe(false)
    expect(afterDanglingRetarget.changedKinds).toContain('agents')

    // Oversized file (> 1 MiB) must be hashed via metadata without OOM / full read.
    const bigWs = makeTempDir('openpi-trust-oversized-')
    fs.mkdirSync(path.join(bigWs, '.pi'), { recursive: true })
    const bigFile = path.join(bigWs, '.pi', 'mcp.json')
    const fd = fs.openSync(bigFile, 'w')
    fs.ftruncateSync(fd, 2 * 1024 * 1024)
    fs.closeSync(fd)
    const bigManifest = computeWorkspaceTrustManifest(bigWs)
    expect(bigManifest.hashes.mcp).toBeDefined()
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

  it('blocks same-origin-opener window.open via agentNavGuard and skips guard for cross-origin opener', () => {
    const guard = vi.fn((url: string) =>
      url.startsWith('https://evil.example')
        ? ({ type: 'block', reason: 'denied' } as const)
        : ({ type: 'allow' } as const)
    )
    setBrowserAgentNavGuard(guard)
    const openHandlers: Array<
      (details: { url: string; referrer: { url: string } }) => { action: string }
    > = []
    const wc = {
      on: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(),
      setWindowOpenHandler: vi.fn((fn) => {
        openHandlers.push(fn)
      }),
      getURL: () => 'http://localhost:3000/app',
      isDestroyed: () => false,
      loadURL: vi.fn(async () => {}),
    }
    // SAFETY: minimal WebContents fake exercising setWindowOpenHandler guard order.
    guardBrowserContents(wc as never)
    const openHandler = openHandlers[0]
    expect(openHandler).toBeDefined()

    expect(
      openHandler?.({
        url: 'https://evil.example/ad',
        referrer: { url: 'https://ads.example/frame' },
      })
    ).toEqual({ action: 'deny' })
    expect(guard).not.toHaveBeenCalled()
    expect(wc.loadURL).not.toHaveBeenCalled()

    expect(
      openHandler?.({
        url: 'https://evil.example/phish',
        referrer: { url: 'http://localhost:3000/app' },
      })
    ).toEqual({ action: 'deny' })
    expect(guard).toHaveBeenCalledWith('https://evil.example/phish')
    expect(wc.loadURL).not.toHaveBeenCalled()
  })
})
