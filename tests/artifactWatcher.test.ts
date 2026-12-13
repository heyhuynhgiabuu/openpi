import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSafeArtifactName } from '../electron/services/artifactDocuments'
import { startArtifactWatcher } from '../electron/services/artifactWatcher'
import {
  type ArtifactUpdate,
  artifactDocumentSchema,
  artifactUpdateSchema,
  IPC,
} from '../src/lib/ipc'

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

function writeArtifact(cwd: string, rel: string, content: string) {
  const filePath = path.join(cwd, '.pi', 'artifacts', rel)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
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

  it('emits plan and walkthrough documents with title and status', () => {
    const cwd = makeWorkspace()
    writeArtifact(
      cwd,
      'plans/demo.md',
      '---\nopenpi: plan\nstatus: awaiting_review\n---\n# Plan: demo\nbody\n'
    )
    writeArtifact(cwd, 'walkthroughs/demo.md', '---\nopenpi: walkthrough\n---\n# WT: demo\nbody\n')
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    expect(updates()).toHaveLength(1)
    const docs = updates()[0].documents
    expect(docs).toHaveLength(2)
    expect(docs).toContainEqual(
      expect.objectContaining({
        kind: 'plan',
        relPath: '.pi/artifacts/plans/demo.md',
        title: 'Plan: demo',
        status: 'awaiting_review',
      })
    )
    expect(docs).toContainEqual(
      expect.objectContaining({
        kind: 'walkthrough',
        relPath: '.pi/artifacts/walkthroughs/demo.md',
        title: 'WT: demo',
        status: null,
      })
    )
  })

  it('sorts documents newest first and falls back to the filename slug for the title', () => {
    const cwd = makeWorkspace()
    writeArtifact(cwd, 'plans/old.md', '---\nopenpi: plan\n---\nbody\n')
    vi.advanceTimersByTime(10)
    writeArtifact(cwd, 'plans/new.md', '---\nopenpi: plan\n---\n# New\nbody\n')
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    const docs = updates()[0].documents
    expect(docs[0].relPath).toBe('.pi/artifacts/plans/new.md')
    expect(docs[1]).toEqual(expect.objectContaining({ title: 'old' }))
  })

  it('ignores markdown without an openpi frontmatter marker', () => {
    const cwd = makeWorkspace()
    writeArtifact(cwd, 'plans/notes.md', '---\nstatus: awaiting_review\n---\n# Notes\n')
    writeArtifact(cwd, 'plans/other.md', '---\nopenpi: other\n---\n# Other\n')
    writeArtifact(cwd, 'plain.md', '# No frontmatter\n')
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    expect(updates()).toHaveLength(1)
    expect(updates()[0].documents).toEqual([])
  })

  it('re-emits when a document changes or is deleted', () => {
    const cwd = makeWorkspace()
    writeArtifact(cwd, 'plans/demo.md', '---\nopenpi: plan\nstatus: awaiting_review\n---\n# P\n')
    const { watcher, updates } = watch(() => cwd)

    writeArtifact(cwd, 'plans/demo.md', '---\nopenpi: plan\nstatus: approved\n---\n# P\n')
    vi.advanceTimersByTime(2000)
    expect(updates().at(-1)?.documents[0].status).toBe('approved')

    fs.rmSync(path.join(cwd, '.pi', 'artifacts', 'plans', 'demo.md'))
    vi.advanceTimersByTime(2000)
    watcher.stop()
    expect(updates().at(-1)?.documents).toEqual([])
  })

  it('caps document candidates at 50 files', () => {
    const cwd = makeWorkspace()
    for (let i = 0; i < 60; i += 1) {
      writeArtifact(
        cwd,
        'plans/p' + String(i).padStart(2, '0') + '.md',
        '---\nopenpi: plan\n---\n# P' + i + '\n'
      )
    }
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    expect(updates()[0].documents.length).toBe(50)
  })

  it('ignores markdown deeper than one subfolder level', () => {
    const cwd = makeWorkspace()
    writeArtifact(cwd, 'plans/deep/x.md', '---\nopenpi: plan\n---\n# Deep\n')
    const { watcher, updates } = watch(() => cwd)
    watcher.stop()

    expect(updates()[0].documents).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'skips documents whose filename contains unsafe characters',
    () => {
      const cwd = makeWorkspace()
      writeArtifact(cwd, 'plans/evil\nname.md', '---\nopenpi: plan\n---\n# Evil\n')
      writeArtifact(cwd, 'plans/tick`md.md', '---\nopenpi: plan\n---\n# Tick\n')
      writeArtifact(cwd, 'plans/tag<.md', '---\nopenpi: plan\n---\n# Tag\n')
      writeArtifact(cwd, 'plans/ok.md', '---\nopenpi: plan\n---\n# Ok\n')
      const { watcher, updates } = watch(() => cwd)
      watcher.stop()

      const docs = updates()[0].documents
      expect(docs).toHaveLength(1)
      expect(docs[0].relPath).toBe('.pi/artifacts/plans/ok.md')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'skips documents inside a directory whose name is unsafe',
    () => {
      const cwd = makeWorkspace()
      writeArtifact(cwd, 'bad\tdir/demo.md', '---\nopenpi: plan\n---\n# P\n')
      const { watcher, updates } = watch(() => cwd)
      watcher.stop()

      expect(updates()[0].documents).toEqual([])
    }
  )

  it('rejects artifact entry names that are unsafe for prompts', () => {
    expect(isSafeArtifactName('demo.md')).toBe(true)
    expect(isSafeArtifactName('plans')).toBe(true)
    expect(isSafeArtifactName('plan\nname.md')).toBe(false)
    expect(isSafeArtifactName('`code`.md')).toBe(false)
    expect(isSafeArtifactName('<script>.md')).toBe(false)
    expect(isSafeArtifactName('plan>evil.md')).toBe(false)
    expect(isSafeArtifactName('a\u007fb.md')).toBe(false)
  })

  it('clears documents when the workspace changes', () => {
    const a = makeWorkspace()
    writeArtifact(a, 'plans/demo.md', '---\nopenpi: plan\n---\n# P\n')
    const b = makeWorkspace()
    let active = a
    const { watcher, updates } = watch(() => active)

    active = b
    vi.advanceTimersByTime(2000)
    watcher.stop()

    expect(updates().at(-1)?.documents).toEqual([])
  })
})

describe('artifactDocumentSchema', () => {
  it('rejects a relPath with control, backtick, or angle-bracket characters', () => {
    const base = { kind: 'plan', title: 'T', status: null, mtimeMs: 1 }
    for (const relPath of ['a\nb.md', 'a`b.md', 'a<b.md', 'a>b.md', 'a\u001fb.md']) {
      expect(artifactDocumentSchema.safeParse({ ...base, relPath }).success).toBe(false)
    }
    expect(
      artifactDocumentSchema.safeParse({ ...base, relPath: '.pi/artifacts/plans/ok.md' }).success
    ).toBe(true)
  })

  it('normalizes control characters in titles to spaces', () => {
    const parsed = artifactDocumentSchema.parse({
      kind: 'plan',
      relPath: '.pi/artifacts/plans/ok.md',
      title: 'Plan\u0001two',
      status: null,
      mtimeMs: 1,
    })
    expect(parsed.title).toBe('Plan two')
  })
})
