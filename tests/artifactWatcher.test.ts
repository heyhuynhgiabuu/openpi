import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startArtifactWatcher } from '../electron/services/artifactWatcher'
import { type ArtifactUpdate, artifactUpdateSchema, IPC } from '../src/lib/ipc'

const tempDirs: string[] = []

function makeWorkspace(todo?: string): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-artifacts-'))
  tempDirs.push(cwd)
  if (todo !== undefined) writeTodo(cwd, todo)
  return cwd
}

function writeTodo(cwd: string, content: string, name = 'TODO.md') {
  const dir = path.join(cwd, '.pi', 'artifacts')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), content)
}

function watch(getWorkspacePath: () => string | null) {
  const send = vi.fn()
  const watcher = startArtifactWatcher({
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    getWorkspacePath,
  })
  const updates = (): ArtifactUpdate[] =>
    send.mock.calls
      .filter(([ch]) => ch === IPC.ARTIFACT_UPDATE)
      .map(([, p]) => artifactUpdateSchema.parse(p))
  const itemTexts = () =>
    updates()
      .at(-1)
      ?.todoFiles.flatMap((f) => f.items.map((i) => i.text))
  return { watcher, updates, itemTexts }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('artifactWatcher', () => {
  it('emits TODO files', () => {
    const cwd = makeWorkspace('- [ ] open item\n- [x] done item\n')
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    expect(updates()).toHaveLength(1)
    expect(updates()[0].todoFiles).toEqual([
      expect.objectContaining({ source: 'TODO.md', openCount: 1 }),
    ])
  })

  it('emits when items change but the open count stays the same', () => {
    const cwd = makeWorkspace('- [ ] first\n')
    const { watcher, updates, itemTexts } = watch(() => cwd)

    writeTodo(cwd, '- [ ] renamed\n')
    vi.advanceTimersByTime(2000)
    watcher.stop()

    expect(updates()).toHaveLength(2)
    expect(itemTexts()).toEqual(['renamed'])
  })

  it('does not re-emit when nothing changed', () => {
    const cwd = makeWorkspace('- [ ] same\n')
    const { watcher, updates } = watch(() => cwd)

    vi.advanceTimersByTime(6000)
    watcher.stop()

    expect(updates()).toHaveLength(1)
  })

  it('resend sends the current list again without a file change', () => {
    const cwd = makeWorkspace('- [ ] kept\n')
    const { watcher, updates, itemTexts } = watch(() => cwd)

    watcher.resend()
    watcher.stop()

    expect(updates()).toHaveLength(2)
    expect(itemTexts()).toEqual(['kept'])
  })

  it("replaces the previous folder's items when the workspace changes", () => {
    const a = makeWorkspace('- [ ] from a\n')
    const b = makeWorkspace('- [ ] from b\n')
    let active = a
    const { watcher, updates, itemTexts } = watch(() => active)
    expect(itemTexts()).toEqual(['from a'])

    active = b
    vi.advanceTimersByTime(2000)
    watcher.stop()

    expect(updates()).toHaveLength(2)
    expect(itemTexts()).toEqual(['from b'])
  })

  it('emits an empty list when the new workspace has no artifacts folder', () => {
    const a = makeWorkspace('- [ ] from a\n')
    const b = makeWorkspace()
    let active = a
    const { watcher, updates } = watch(() => active)

    active = b
    vi.advanceTimersByTime(2000)
    watcher.stop()

    expect(updates()).toHaveLength(2)
    expect(updates()[1].todoFiles).toEqual([])
  })

  it('emits an empty list when there is no workspace', () => {
    const a = makeWorkspace('- [ ] from a\n')
    let active: string | null = a
    const { watcher, updates } = watch(() => active)

    active = null
    vi.advanceTimersByTime(2000)
    watcher.stop()

    expect(updates()).toHaveLength(2)
    expect(updates()[1].todoFiles).toEqual([])
  })
})
