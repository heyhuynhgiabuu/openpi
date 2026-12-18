import { randomUUID } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import {
  addPermissionRuleInputSchema,
  parsePermissionMode,
  PERMISSION_MODE_PREF_KEYS,
  permissionModeSchema,
  permissionRuleSchema,
  type AddPermissionRuleInput,
  type PermissionMode,
  type PermissionRule,
  type PermissionScope,
  type PermissionSettingsSnapshot,
} from '../../src/lib/permissionTypes'
import { matchPermissionRule, normalizeRulePattern } from './permissionMatch'

export { matchPermissionRule, normalizeRulePattern }

export interface PermissionPrefStore {
  getPref(key: string): string | null
  setPref(key: string, value: string): Promise<void> | void
}

export interface PermissionStore {
  getDefaultMode(scope: PermissionScope): PermissionMode
  setDefaultMode(scope: PermissionScope, mode: PermissionMode): Promise<PermissionSettingsSnapshot>
  listRules(scope?: PermissionScope): PermissionRule[]
  addRule(input: AddPermissionRuleInput): Promise<PermissionRule>
  deleteRule(id: string): Promise<boolean>
  getSnapshot(): PermissionSettingsSnapshot
  onChange(listener: (snapshot: PermissionSettingsSnapshot) => void): () => void
}

interface RuleRow {
  id: string
  scope: string
  category: string
  action: string
  pattern: string
  created_at: string
}

function rowToRule(row: RuleRow): PermissionRule | null {
  const parsed = permissionRuleSchema.safeParse({
    id: row.id,
    scope: row.scope,
    category: row.category,
    action: row.action,
    pattern: row.pattern,
    createdAt: row.created_at,
  })
  return parsed.success ? parsed.data : null
}

/**
 * Electron-main authority for global permission defaults (`policy.mode.local` / `policy.mode.remote`)
 * and `permission_rules` persisted in `openpi.sqlite`. Keeps a synchronous in-memory cache so
 * `ToolTask.beforeTool` and `browserSession` guards read rules without extra DB roundtrips.
 */
export async function openPermissionStore(
  db: SqliteDatabase,
  prefs: PermissionPrefStore
): Promise<PermissionStore> {
  const rows = await db.all<RuleRow>(
    'select id, scope, category, action, pattern, created_at from permission_rules order by created_at asc, id asc'
  )
  let rules: PermissionRule[] = []
  for (const row of rows) {
    const parsed = rowToRule(row)
    if (parsed) rules.push(parsed)
  }

  const listeners = new Set<(snapshot: PermissionSettingsSnapshot) => void>()
  let writeChain: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(fn, fn)
    writeChain = next.catch(() => undefined)
    return next
  }

  const getDefaultMode = (scope: PermissionScope): PermissionMode =>
    parsePermissionMode(prefs.getPref(PERMISSION_MODE_PREF_KEYS[scope]))

  const getSnapshot = (): PermissionSettingsSnapshot => ({
    localMode: getDefaultMode('local'),
    remoteMode: getDefaultMode('remote'),
    rules: rules.slice(),
  })

  const notify = (): void => {
    const snap = getSnapshot()
    for (const listener of listeners) {
      try {
        listener(snap)
      } catch {
        // isolate listener failures
      }
    }
  }

  return {
    getDefaultMode,

    async setDefaultMode(
      scope: PermissionScope,
      mode: PermissionMode
    ): Promise<PermissionSettingsSnapshot> {
      const validMode = permissionModeSchema.parse(mode)
      await prefs.setPref(PERMISSION_MODE_PREF_KEYS[scope], validMode)
      notify()
      return getSnapshot()
    },

    listRules(scope?: PermissionScope): PermissionRule[] {
      return scope ? rules.filter((r) => r.scope === scope) : rules.slice()
    },

    addRule(rawInput: AddPermissionRuleInput): Promise<PermissionRule> {
      return enqueue(async () => {
        const input = addPermissionRuleInputSchema.parse(rawInput)
        if (input.category === 'network_host' && input.action === 'ask') {
          throw new Error('Network egress rules only support Allow or Deny.')
        }
        const pattern = normalizeRulePattern(input.scope, input.category, input.pattern)
        const existing = rules.find(
          (r) => r.scope === input.scope && r.category === input.category && r.pattern === pattern
        )
        if (existing) {
          if (existing.action !== input.action) {
            await db.run(
              'update permission_rules set action = ? where id = ?',
              input.action,
              existing.id
            )
            const updated: PermissionRule = { ...existing, action: input.action }
            rules = rules.map((r) => (r.id === existing.id ? updated : r))
            notify()
            return updated
          }
          return existing
        }

        const created: PermissionRule = {
          id: randomUUID(),
          scope: input.scope,
          category: input.category,
          action: input.action,
          pattern,
          createdAt: new Date().toISOString(),
        }
        await db.run(
          'insert into permission_rules (id, scope, category, action, pattern, created_at) values (?, ?, ?, ?, ?, ?) on conflict(scope, category, pattern) do update set action = excluded.action',
          created.id,
          created.scope,
          created.category,
          created.action,
          created.pattern,
          created.createdAt
        )
        rules = [...rules, created]
        notify()
        return created
      })
    },

    deleteRule(id: string): Promise<boolean> {
      return enqueue(async () => {
        const count = await db.runCounted('delete from permission_rules where id = ?', id)
        if (count === 0) return false
        rules = rules.filter((r) => r.id !== id)
        notify()
        return true
      })
    },

    getSnapshot,

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
