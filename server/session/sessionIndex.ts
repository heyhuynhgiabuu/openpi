import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import type {
  SessionHistoryPage,
  SessionListItem,
  SessionListOptions,
  SessionTreeResponse,
  SessionTrajectoryResponse,
  UsageSummary,
  UsageSummaryRequest,
  WorkspaceInfo,
  WorkspaceTrustResult,
} from '../../src/lib/ipc'
import { listSessionInfos, type SessionHistoryPageOptions } from './sessionEntries'
import { readCachedHistoryPage } from './sessionHistoryCache'
import { canonicalizePath } from './sessionEntryUtils'
import { runMigrations } from './sessionMigration'
import { evaluateWorkspaceTrust, loadLiveWorktreeRootMap } from './worktreeStore'
import {
  archiveDurableSessionsWithNotifications,
  deleteDurableSessionsWithNotifications,
} from './notificationLifecycle'
import * as dsq from './durableSessionQueries'
import type { DurableSessionMeta } from './durableSessionQueries'
import * as sq from './sessionQueries'
import { buildSessionTree } from './sessionTreeBuilder'
import { buildSessionTrajectory } from './sessionTrajectory'
import {
  upsertDurableSessionRow,
  upsertJsonlSessionRow,
  type DurableSessionIndexInput,
} from './sessionUpsert'
import { getUsageSummary as _getUsageSummary } from './sessionUsage'

export const USAGE_INDEX_VERSION = 10

export class SessionIndexStore {
  private readonly db: SqliteDatabase
  private readonly ownsDb: boolean
  private readonly prefsCache = new Map<string, string>()
  private readonly trustedWorkspaces = new Map<string, string | null>()
  private readonly worktreeRoots = new Map<string, string>()
  private readonly sessionTitles = new Map<string, string>()
  private readonly durableMeta = new Map<string, DurableSessionMeta>()
  private readonly MAX_CACHE_ENTRIES = 8
  private readonly messageCache = new Map<string, { mtime: number; page: SessionHistoryPage }>()

  private constructor(db: SqliteDatabase, ownsDb: boolean) {
    this.db = db
    this.ownsDb = ownsDb
  }

  /** Open over an existing unified `SqliteDatabase` adapter (does not close `db` on `close()`). */
  static async open(db: SqliteDatabase): Promise<SessionIndexStore> {
    await runMigrations(db)
    const store = new SessionIndexStore(db, false)
    await store.hydrateCaches()
    return store
  }

  /** Standalone open for isolated tests and tools that own the database file lifecycle. */
  static async openPath(dbPath: string): Promise<SessionIndexStore> {
    const db = await openNodeSqliteDatabase(dbPath)
    try {
      await db.exec('PRAGMA foreign_keys = ON')
      await runMigrations(db)
      const store = new SessionIndexStore(db, true)
      await store.hydrateCaches()
      return store
    } catch (error) {
      await db.close().catch(() => undefined)
      throw error
    }
  }

  /** Shared handle for sibling stores in the same unified `coca.sqlite` (e.g. remote devices). */
  get database(): SqliteDatabase {
    return this.db
  }

  private async hydrateCaches(): Promise<void> {
    const [prefs, trusted, titles, durable, worktrees] = await Promise.all([
      sq.loadAllPrefs(this.db),
      sq.loadTrustedWorkspaces(this.db),
      sq.loadSessionTitles(this.db),
      dsq.loadDurableSessionMeta(this.db),
      loadLiveWorktreeRootMap(this.db),
    ])
    this.prefsCache.clear()
    for (const [k, v] of prefs) this.prefsCache.set(k, v)
    this.trustedWorkspaces.clear()
    for (const [cwd, manifestJson] of trusted) this.trustedWorkspaces.set(cwd, manifestJson)
    this.worktreeRoots.clear()
    for (const [wtPath, root] of worktrees) this.worktreeRoots.set(wtPath, root)
    this.sessionTitles.clear()
    for (const [p, title] of titles) this.sessionTitles.set(p, title)
    this.durableMeta.clear()
    for (const [p, meta] of durable) this.durableMeta.set(p, meta)
  }

  async close(): Promise<void> {
    if (this.ownsDb) await this.db.close()
  }

  // ── Workspace methods ───────────────────────────────────────────────────────

  async upsertWorkspace(cwd: string): Promise<string> {
    return sq.upsertWorkspace(this.db, cwd)
  }

  async setWorkspaceTrust(
    cwd: string,
    trusted: boolean,
    expectedManifestJson?: string
  ): Promise<WorkspaceTrustResult> {
    const result = await sq.setWorkspaceTrust(this.db, cwd, trusted, expectedManifestJson)
    if (trusted) this.trustedWorkspaces.set(result.cwd, result.manifestJson)
    else this.trustedWorkspaces.delete(result.cwd)
    return { cwd: result.cwd, trusted: result.trusted, trustedAt: result.trustedAt }
  }
  async refreshWorktreeRoots(): Promise<void> {
    const next = await loadLiveWorktreeRootMap(this.db)
    this.worktreeRoots.clear()
    for (const [wtPath, root] of next) this.worktreeRoots.set(wtPath, root)
  }
  listLiveWorktreePathsForRoot(rootCwd: string): string[] {
    const target = canonicalizePath(rootCwd)
    return [...this.worktreeRoots].filter(([, root]) => root === target).map(([wt]) => wt)
  }
  isWorkspaceTrusted(cwd: string): boolean {
    return evaluateWorkspaceTrust(cwd, this.trustedWorkspaces, this.worktreeRoots).trusted
  }
  getWorkspaceTrustMismatch(cwd: string): string[] {
    return evaluateWorkspaceTrust(cwd, this.trustedWorkspaces, this.worktreeRoots).changedKinds
  }
  async getLastWorkspace(): Promise<string | null> {
    return sq.getLastWorkspace(this.db)
  }
  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    return sq.listWorkspaces(this.db)
  }
  // ── Session refresh + listing ────────────────────────────────────────────────

  async refreshSessions(
    activeSessionPath?: string | null,
    workspacePath?: string
  ): Promise<SessionListItem[]> {
    const infos = listSessionInfos(workspacePath)
    const seen = new Set<string>()

    await this.db.transaction(async (tx) => {
      for (const info of infos) {
        seen.add(info.path)
        await upsertJsonlSessionRow(tx, info, USAGE_INDEX_VERSION, (p) =>
          this.invalidateMessageCache(p)
        )
      }
    })

    await sq.deleteMissingSessions(this.db, seen, workspacePath)
    const titles = await sq.loadSessionTitles(this.db, workspacePath)
    if (!workspacePath) this.sessionTitles.clear()
    for (const [p, title] of titles) this.sessionTitles.set(p, title)
    return this.listSessions({}, activeSessionPath, workspacePath)
  }

  async listSessions(
    options: SessionListOptions = {},
    activeSessionPath?: string | null,
    workspacePath?: string
  ): Promise<SessionListItem[]> {
    return sq.listSessions(this.db, options, activeSessionPath, workspacePath)
  }
  async getUsageSummary(request: UsageSummaryRequest = {}): Promise<UsageSummary> {
    return _getUsageSummary(this.db, request)
  }
  // ── Durable session index helpers ───────────────────────────────────────────

  async upsertDurableSession(input: DurableSessionIndexInput): Promise<void> {
    await this.db.transaction((tx) => upsertDurableSessionRow(tx, input))
    this.sessionTitles.set(input.path, input.title)
    const existing = this.durableMeta.get(input.path)
    this.durableMeta.set(input.path, {
      rootConversationId:
        existing?.rootConversationId ?? input.rootConversationId ?? input.durableConversationId,
      ownerTaskId: input.ownerTaskId ?? null,
      deleted: existing?.deleted ?? false,
      archived: existing?.archived ?? false,
      // Mirrors upsertDurableSessionRow's workspace column derivation.
      workspacePath: canonicalizePath((input.workspacePath ?? input.cwd).trim()),
    })
  }

  isAuthorizedDurableSession(sessionPath: string): boolean {
    const meta = this.durableMeta.get(sessionPath)
    return meta !== undefined && !meta.deleted && meta.ownerTaskId === null
  }
  getDurableRootConversationId(sessionPath: string): number | null {
    return this.durableMeta.get(sessionPath)?.rootConversationId ?? null
  }
  /** Sync lifecycle lookup for the activity tracker's prompt admission checks. */
  isDurableSessionArchivedOrDeleted(sessionPath: string): boolean {
    const meta = this.durableMeta.get(sessionPath)
    return meta !== undefined && (meta.deleted || meta.archived)
  }
  /** Sync workspace lookup for the durable activity tracker's meta resolution. */
  getDurableWorkspacePath(sessionPath: string): string | null {
    return this.durableMeta.get(sessionPath)?.workspacePath ?? null
  }
  setDurableBranchHead(rootId: number, activeId: number) {
    return dsq.setDurableBranchHead(this.db, rootId, activeId)
  }
  listDurableBranchIds(rootId: number) {
    return dsq.listDurableBranchIds(this.db, rootId)
  }
  async markDurableSessionsArchived(
    paths: readonly string[],
    archivedAt: string | null,
    notificationPaths: readonly string[] = []
  ) {
    const changes =
      notificationPaths.length > 0
        ? await archiveDurableSessionsWithNotifications(
            this.db,
            paths,
            notificationPaths,
            archivedAt
          )
        : await dsq.markDurableSessionsArchived(this.db, paths, archivedAt)
    for (const [p, meta] of await dsq.loadDurableSessionMeta(this.db)) this.durableMeta.set(p, meta)
    return changes
  }
  async markDurableSessionsDeleted(
    paths: readonly string[],
    deletedAt: string,
    notificationPaths: readonly string[] = []
  ): Promise<number> {
    const changes =
      notificationPaths.length > 0
        ? await deleteDurableSessionsWithNotifications(this.db, paths, notificationPaths, deletedAt)
        : await dsq.markDurableSessionsDeleted(this.db, paths, deletedAt)
    for (const [p, meta] of await dsq.loadDurableSessionMeta(this.db)) this.durableMeta.set(p, meta)
    return changes
  }
  listDurableDeletionTargets(paths: readonly string[]): Promise<number[]> {
    return dsq.listDurableDeletionTargets(this.db, paths)
  }
  async findDurableSessionByJsonl(jsonlPath: string): Promise<number | null> {
    const row = await this.db.get<{ durable_conversation_id: number | null }>(
      'select durable_conversation_id from sessions where imported_from_jsonl = ? and deleted_at is null limit 1',
      jsonlPath
    )
    return row?.durable_conversation_id != null ? Number(row.durable_conversation_id) : null
  }
  listArchivedDurableSessions() {
    return dsq.listArchivedDurableSessions(this.db)
  }
  async getSessionWorkspace(sessionPath: string): Promise<string | null> {
    const row = await this.db.get<{ workspace_path: string }>(
      'select workspace_path from sessions where path = ?',
      sessionPath
    )
    return row?.workspace_path ?? null
  }
  getSessionTitle(sessionPath: string): string | null {
    return this.sessionTitles.get(sessionPath) ?? null
  }

  async getSessionMessages(
    sessionPath: string,
    options: SessionHistoryPageOptions = {}
  ): Promise<SessionHistoryPage> {
    return readCachedHistoryPage(this.messageCache, this.MAX_CACHE_ENTRIES, sessionPath, options)
  }

  // ── Session tree ────────────────────────────────────────────────────────────
  getSessionTree(sessionPath: string, leafId?: string): SessionTreeResponse {
    return buildSessionTree(sessionPath, leafId)
  }
  getSessionTrajectory(sessionPath: string, leafId?: string): SessionTrajectoryResponse {
    return buildSessionTrajectory(sessionPath, leafId)
  }
  // ── Preferences (write-through cache over single SqliteDatabase queue) ──────
  getPref(key: string): string | null {
    return this.prefsCache.get(key) ?? null
  }
  async setPref(key: string, value: string): Promise<void> {
    await sq.setPref(this.db, key, value)
    this.prefsCache.set(key, value)
  }

  private invalidateMessageCache(sessionPath: string): void {
    const prefix = `${sessionPath}\u0000`
    for (const key of this.messageCache.keys()) {
      if (key.startsWith(prefix)) this.messageCache.delete(key)
    }
  }
}
