import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { mcpToolName } from '../electron/services/mcpNaming'
import {
  matchPermissionRule,
  normalizeRulePattern,
  openPermissionStore,
} from '../electron/services/permissionStore'
import {
  checkProtectedPath,
  clearHardProtectedRoots,
  isHardBlocked,
  registerHardProtectedRoots,
} from '../electron/services/protectedPaths'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('permissionStore — SQLite persistence, normalization & precedence', () => {
  it('defaults to scoped for local & remote, persists mode changes and CRUD rules', async () => {
    const dir = makeTempDir('openpi-perm-store-')
    const dbPath = path.join(dir, 'openpi.sqlite')
    const unified = await openUnifiedDatabase(dbPath)
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      expect(store.getDefaultMode('local')).toBe('scoped')
      expect(store.getDefaultMode('remote')).toBe('scoped')
      expect(store.listRules()).toEqual([])

      await store.setDefaultMode('local', 'yolo')
      await store.setDefaultMode('remote', 'strict')
      expect(store.getDefaultMode('local')).toBe('yolo')
      expect(store.getDefaultMode('remote')).toBe('strict')

      const mcpRule = await store.addRule({
        scope: 'local',
        category: 'mcp_tool',
        action: 'allow',
        pattern: 'mcp__github__*',
      })
      const urlRule = await store.addRule({
        scope: 'local',
        category: 'browser_url',
        action: 'deny',
        pattern: 'https://evil.example.com/path?a=1',
      })
      expect(urlRule.pattern).toBe('https://evil.example.com')

      // Updating the same (scope, category, pattern) mutates action in place without duplicating.
      const updated = await store.addRule({
        scope: 'local',
        category: 'mcp_tool',
        action: 'deny',
        pattern: 'mcp__github__*',
      })
      expect(updated.id).toBe(mcpRule.id)
      expect(updated.action).toBe('deny')
      expect(store.listRules('local')).toHaveLength(2)

      // Reopen store against same SQLite DB to verify persistence.
      const reopened = await openPermissionStore(unified.db, index)
      expect(reopened.getDefaultMode('local')).toBe('yolo')
      expect(reopened.getDefaultMode('remote')).toBe('strict')
      expect(reopened.listRules('local')).toHaveLength(2)

      expect(await reopened.deleteRule(mcpRule.id)).toBe(true)
      expect(await reopened.deleteRule('missing-id')).toBe(false)
      expect(reopened.listRules('local')).toHaveLength(1)
    } finally {
      await unified.close()
    }
  })

  it('rejects invalid MCP and URL patterns', () => {
    expect(() => normalizeRulePattern('local', 'mcp_tool', 'bash')).toThrow(/mcp__/)
    expect(() => normalizeRulePattern('local', 'browser_url', 'javascript:alert(1)')).toThrow()
    expect(() => normalizeRulePattern('local', 'browser_url', 'file:///etc/passwd')).toThrow()
    expect(normalizeRulePattern('local', 'browser_url', 'example.com/docs')).toBe(
      'https://example.com'
    )
    expect(normalizeRulePattern('local', 'browser_url', 'localhost:5173/app')).toBe(
      'http://localhost:5173'
    )
  })

  it('enforces strict deny > ask > allow precedence across wildcards and directories', () => {
    const base = makeTempDir('openpi-perm-match-')
    const sub = path.join(base, 'secret')
    fs.mkdirSync(sub)
    const file = path.join(sub, 'token.txt')

    const rules = [
      {
        id: '1',
        scope: 'local' as const,
        category: 'mcp_tool' as const,
        action: 'allow' as const,
        pattern: 'mcp__github__*',
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: '2',
        scope: 'local' as const,
        category: 'mcp_tool' as const,
        action: 'deny' as const,
        pattern: 'mcp__github__delete_repo',
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: '3',
        scope: 'local' as const,
        category: 'file_read' as const,
        action: 'allow' as const,
        pattern: base,
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: '4',
        scope: 'local' as const,
        category: 'file_read' as const,
        action: 'ask' as const,
        pattern: sub,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]

    expect(matchPermissionRule(rules, 'local', 'mcp_tool', 'mcp__github__list_issues')).toBe(
      'allow'
    )
    expect(matchPermissionRule(rules, 'local', 'mcp_tool', 'mcp__github__delete_repo')).toBe('deny')
    expect(matchPermissionRule(rules, 'remote', 'mcp_tool', 'mcp__github__list_issues')).toBeNull()
    expect(matchPermissionRule(rules, 'local', 'file_read', file)).toBe('ask')
  })

  it('hard-blocks registered userData / openpi.sqlite paths even inside a workspace', () => {
    const userData = makeTempDir('openpi-userdata-')
    registerHardProtectedRoots([userData])

    const dbFile = path.join(userData, 'openpi.sqlite')
    const walFile = path.join(userData, 'openpi.sqlite-wal')
    const knownHosts = path.join(userData, 'ssh_known_hosts')

    expect(isHardBlocked(dbFile)).toBe(true)
    expect(isHardBlocked(walFile)).toBe(true)
    expect(isHardBlocked(knownHosts)).toBe(true)
    expect(checkProtectedPath(dbFile, userData)).toMatchObject({
      level: 'hard',
      rule: 'openpi-app-data',
    })
  })

  it('normalizes remote tilde trailing slashes, traversal, and Windows remote casing (P1-12)', () => {
    expect(normalizeRulePattern('remote', 'file_read', '~/docs/')).toBe('~/docs')
    expect(normalizeRulePattern('remote', 'file_read', '~/docs/../secrets/')).toBe('~/secrets')
    expect(normalizeRulePattern('remote', 'file_read', 'C:\\Users\\Dev\\')).toBe('C:/Users/Dev')

    const rules = [
      {
        id: 'r1',
        scope: 'remote' as const,
        category: 'file_read' as const,
        action: 'deny' as const,
        pattern: 'C:/Users/Dev/Secrets',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    expect(matchPermissionRule(rules, 'remote', 'file_read', 'c:/users/dev/secrets/key.txt')).toBe(
      'deny'
    )
  })

  it('does not widen local allow rules through symlinks escaping the allowed path', () => {
    const root = makeTempDir('openpi-perm-symlink-allow-')
    const allowedDir = path.join(root, 'allowed')
    const outsideDir = path.join(root, 'outside')
    fs.mkdirSync(allowedDir)
    fs.mkdirSync(outsideDir)
    const outsideFile = path.join(outsideDir, 'secret.txt')
    fs.writeFileSync(outsideFile, 'outside')
    const escapeLink = path.join(allowedDir, 'escape.txt')
    fs.symlinkSync(outsideFile, escapeLink)

    const rules = [
      {
        id: 'allow-dir',
        scope: 'local' as const,
        category: 'file_write' as const,
        action: 'allow' as const,
        pattern: allowedDir,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    expect(matchPermissionRule(rules, 'local', 'file_write', escapeLink)).toBeNull()
    expect(
      matchPermissionRule(rules, 'local', 'file_write', path.join(allowedDir, 'inside.txt'))
    ).toBe('allow')

    // Allowed file path later replaced by a symlink pointing outside must NOT stay allowed.
    const swappedFile = path.join(allowedDir, 'swapped.txt')
    fs.symlinkSync(outsideFile, swappedFile)
    const fileRule = [
      {
        id: 'allow-file',
        scope: 'local' as const,
        category: 'file_write' as const,
        action: 'allow' as const,
        pattern: swappedFile,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    expect(matchPermissionRule(fileRule, 'local', 'file_write', swappedFile)).toBeNull()
  })

  it('deduplicates concurrent addRule calls via serialized upsert + unique index', async () => {
    const dir = makeTempDir('openpi-perm-parallel-add-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      const input = {
        scope: 'local' as const,
        category: 'mcp_tool' as const,
        action: 'allow' as const,
        pattern: 'mcp__github__list_issues',
      }
      const [a, b] = await Promise.all([store.addRule(input), store.addRule(input)])
      expect(a.id).toBe(b.id)
      expect(store.listRules('local')).toHaveLength(1)
      const rows = await unified.db.all<{ id: string }>('select id from permission_rules')
      expect(rows).toHaveLength(1)
    } finally {
      await unified.close()
    }
  })

  it('matches hyphenated MCP server/tool rules without double-hashing or colliding with underscore servers', () => {
    const exposedTool = mcpToolName('my-server', 'do-thing')
    expect(normalizeRulePattern('local', 'mcp_tool', 'mcp__my-server__*')).toBe('mcp__my-server__*')
    expect(normalizeRulePattern('local', 'mcp_tool', 'mcp__my-server__do-thing')).toBe(
      'mcp__my-server__do-thing'
    )

    const wildcardRule = [
      {
        id: 'h1',
        scope: 'local' as const,
        category: 'mcp_tool' as const,
        action: 'allow' as const,
        pattern: 'mcp__my-server__*',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    expect(matchPermissionRule(wildcardRule, 'local', 'mcp_tool', exposedTool)).toBe('allow')

    const exactHyphenRule = [{ ...wildcardRule[0], id: 'h2', pattern: 'mcp__my-server__do-thing' }]
    expect(matchPermissionRule(exactHyphenRule, 'local', 'mcp_tool', exposedTool)).toBe('allow')

    // Saved already-hashed tool name from "Always allow" matches without double-hashing.
    const savedHashedRule = [{ ...wildcardRule[0], id: 'h3', pattern: exposedTool }]
    expect(matchPermissionRule(savedHashedRule, 'local', 'mcp_tool', exposedTool)).toBe('allow')

    // A distinct server literally named `my_server` must NOT collide with `my-server`.
    const underscoreRule = [{ ...wildcardRule[0], id: 'h4', pattern: 'mcp__my_server__*' }]
    expect(matchPermissionRule(underscoreRule, 'local', 'mcp_tool', exposedTool)).toBeNull()
  })

  it('persists local network_host Allow/Deny rules and rejects ask action or remote scope', async () => {
    const dir = makeTempDir('openpi-perm-net-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      const added = await store.addRule({
        scope: 'local',
        category: 'network_host',
        action: 'allow',
        pattern: 'API.Stripe.COM.',
      })
      expect(added.pattern).toBe('api.stripe.com')

      await expect(
        store.addRule({
          scope: 'local',
          category: 'network_host',
          action: 'ask',
          pattern: 'api.stripe.com',
        })
      ).rejects.toThrow(/Allow or Deny/)

      await expect(
        store.addRule({
          scope: 'remote',
          category: 'network_host',
          action: 'allow',
          pattern: 'api.stripe.com',
        })
      ).rejects.toThrow(/local/)

      expect(
        matchPermissionRule(store.listRules('local'), 'local', 'network_host', 'api.stripe.com')
      ).toBe('allow')
    } finally {
      await unified.close()
    }
  })
})
