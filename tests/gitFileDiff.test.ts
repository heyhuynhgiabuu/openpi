import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitCommitDiff, getGitFileDiff, getGitStatus } from '../electron/git/gitDiffStatus'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

/** One conflict setup: what each side committed, and an optional hand-resolved worktree. */
interface ConflictCase {
  name: string
  base: string
  ours: string
  theirs: string
  worktree?: string
}

const FILE = 'src/app.ts'
const THREE_LINES = ['line 1', 'original line 2', 'line 3', ''].join('\n')

describe('getGitFileDiff for untracked and deleted files (integration)', () => {
  let repo: TestRepo

  beforeEach(async () => {
    repo = await createTestRepo({ [FILE]: THREE_LINES })
  })

  afterEach(() => {
    repo?.cleanup()
  })

  it('returns the whole file as an addition for an untracked file', async () => {
    repo.write('src/new.ts', 'one\ntwo\n')

    for (const scope of ['unstaged', 'auto'] as const) {
      const diff = await getGitFileDiff(repo.cwd, 'src/new.ts', { scope })

      expect(diff.rawPatch).toBe('')
      expect(diff.oldContent).toBe('')
      expect(diff.newContent).toBe('one\ntwo\n')
      expect(diff.totalAdded).toBe(2)
      expect(diff.totalRemoved).toBe(0)
      expect(diff.isNew).toBe(true)
      expect(diff.isDeleted).toBe(false)
    }
  })

  it('previews the start of an oversized untracked file and reports its size separately', async () => {
    const line = `${'x'.repeat(99)}\n`
    const big = line.repeat(6_000) // 600 KB, over the 500 KB preview cap
    repo.write('src/big.txt', big)

    const diff = await getGitFileDiff(repo.cwd, 'src/big.txt', { scope: 'unstaged' })

    expect(diff.isNew).toBe(true)
    expect(diff.truncatedFromBytes).toBe(big.length)
    // The preview is the file's own leading lines: no note is mixed into the content.
    expect(diff.newContent?.length).toBeGreaterThan(0)
    expect(big.startsWith(diff.newContent ?? '-')).toBe(true)
    expect(diff.newContent).not.toMatch(/truncated/)
    expect(diff.totalAdded).toBe((diff.newContent ?? '').split('\n').length - 1)
  })

  it('reports no truncation for a small untracked file', async () => {
    repo.write('src/small.ts', 'one\n')
    const diff = await getGitFileDiff(repo.cwd, 'src/small.ts', { scope: 'unstaged' })
    expect(diff.truncatedFromBytes).toBeUndefined()
  })

  it('counts an untracked empty file as new with no lines', async () => {
    repo.write('src/empty.ts', '')

    const diff = await getGitFileDiff(repo.cwd, 'src/empty.ts', { scope: 'unstaged' })

    expect(diff.isNew).toBe(true)
    expect(diff.totalAdded).toBe(0)
  })

  it('returns an empty diff for a path that does not exist', async () => {
    const diff = await getGitFileDiff(repo.cwd, 'src/missing.ts', { scope: 'unstaged' })

    expect(diff.rawPatch).toBe('')
    expect(diff.isNew).toBe(false)
    expect(diff.isDeleted).toBe(false)
    expect(diff.totalAdded).toBe(0)
  })

  it('reports an unstaged deletion with its removed lines', async () => {
    fs.rmSync(path.join(repo.cwd, FILE))

    const diff = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })

    expect(diff.rawPatch).toContain('-original line 2')
    expect(diff.totalRemoved).toBe(3)
    expect(diff.totalAdded).toBe(0)
    expect(diff.isDeleted).toBe(true)
    expect(diff.newContent).toBe('')
  })

  it('counts a removed markdown rule through the real patch', async () => {
    repo.write('README.md', 'title\n\n---\n\nafter\n')
    await repo.stage()
    await repo.commit('add readme')
    repo.write('README.md', 'title\n\nafter\n')

    const diff = await getGitFileDiff(repo.cwd, 'README.md', { scope: 'unstaged' })

    expect(diff.rawPatch).toContain('----')
    expect(diff.totalRemoved).toBe(2)
  })

  it('counts a removed line whose content is the header prefix', async () => {
    repo.write('notes.txt', 'title\n-- \nafter\n')
    await repo.stage()
    await repo.commit('add notes')
    repo.write('notes.txt', 'title\nafter\n')

    const diff = await getGitFileDiff(repo.cwd, 'notes.txt', { scope: 'unstaged' })

    // The removed line is `-- `, so its patch line is `--- `.
    expect(diff.rawPatch).toContain('\n--- \n')
    expect(diff.totalRemoved).toBe(1)
    expect(diff.totalAdded).toBe(0)
  })

  it('matches git own line counts for each conflict case', async () => {
    const conflicts: ConflictCase[] = [
      {
        name: 'symmetric',
        base: ['line 1', 'original', 'line 3', ''].join('\n'),
        ours: ['line 1', 'MAIN', 'line 3', ''].join('\n'),
        theirs: ['line 1', 'OTHER', 'line 3', ''].join('\n'),
      },
      {
        name: 'ours adds several lines',
        base: ['line 1', 'original', 'line 3', ''].join('\n'),
        ours: ['line 1', 'MAIN', 'added a', 'added b', 'added c', 'line 3', ''].join('\n'),
        theirs: ['line 1', 'OTHER', 'line 3', ''].join('\n'),
      },
      {
        name: 'theirs deletes the line we changed',
        base: ['line 1', 'original', 'line 3', ''].join('\n'),
        ours: ['line 1', 'MAIN', 'line 3', ''].join('\n'),
        theirs: ['line 1', 'line 3', ''].join('\n'),
      },
      {
        // The conflict markers stay, but the theirs-only line is gone, which is
        // the only shape that puts a `-` in the second column. Counting the last
        // column would report 5/2 where git reports 3/0.
        name: 'theirs-only line dropped from the worktree',
        base: ['l1', 'l2', 'l3', 'l4', ''].join('\n'),
        ours: ['l1', 'O2', 'l3', 'l4', ''].join('\n'),
        theirs: ['l1', 'T2', 'l3', 'l4', ''].join('\n'),
        worktree: 'l1\n<<<<<<< HEAD\nO2\n=======\n>>>>>>> other\nl3\nl4\n',
      },
    ]

    for (const conflict of conflicts) {
      const repo = await createTestRepo({ [FILE]: conflict.base })
      try {
        await repo.git.checkoutLocalBranch('other')
        repo.write(FILE, conflict.theirs)
        await repo.stage()
        await repo.commit('theirs')

        await repo.git.checkout('main')
        repo.write(FILE, conflict.ours)
        await repo.stage()
        await repo.commit('ours')

        await repo.git.merge(['other']).catch(() => undefined)
        if (conflict.worktree) repo.write(FILE, conflict.worktree)

        const diff = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })
        // Git's own count for the same path is the oracle: the combined diff's
        // first column is stage 2, which is what `git diff HEAD` compares.
        const numstat = await repo.git.raw(['diff', 'HEAD', '--numstat', '--', FILE])
        const [added, removed] = numstat.trim().split(/\s+/)

        expect(diff.rawPatch).toContain('@@@')
        expect({
          conflict: conflict.name,
          added: diff.totalAdded,
          removed: diff.totalRemoved,
        }).toEqual({
          conflict: conflict.name,
          added: Number(added),
          removed: Number(removed),
        })
      } finally {
        repo.cleanup()
      }
    }
    // Four repositories with branch, commit and merge work each; the Windows
    // runner needs more than the 5s default.
  }, 60_000)

  it('returns no counts for a binary change', async () => {
    const binary = Buffer.from([0, 1, 2, 3, 255, 254])
    fs.writeFileSync(path.join(repo.cwd, 'blob.bin'), binary)
    await repo.stage()
    await repo.commit('add binary')
    fs.writeFileSync(path.join(repo.cwd, 'blob.bin'), Buffer.from([0, 9, 9, 255, 254]))

    const diff = await getGitFileDiff(repo.cwd, 'blob.bin', { scope: 'unstaged' })

    expect(diff.rawPatch).toContain('Binary files')
    expect(diff.totalAdded).toBe(0)
    expect(diff.totalRemoved).toBe(0)
  })

  it('reports accurate counts with git color.ui=always across commit, file, and status readers', async () => {
    await repo.git.addConfig('color.ui', 'always')
    repo.write(FILE, `${THREE_LINES}added line\n`)
    await repo.stage()
    await repo.commit('add line')
    const hash = (await repo.git.revparse(['HEAD'])).trim()

    repo.write(FILE, `${THREE_LINES}added line\nworking line\n`)

    const commitDiff = await getGitCommitDiff(repo.cwd, hash, FILE)
    const fileDiff = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })
    const status = await getGitStatus(repo.cwd)

    expect(commitDiff.totalAdded).toBe(1)
    expect(commitDiff.totalRemoved).toBe(0)
    expect(commitDiff.isNew).toBe(false)
    expect(commitDiff.isDeleted).toBe(false)
    expect(fileDiff.totalAdded).toBe(1)
    expect(fileDiff.totalRemoved).toBe(0)
    expect(status.files.find((f) => f.path === FILE)).toMatchObject({ added: 1, removed: 0 })
  }, 60_000)

  it('derives isNew and isDeleted from patch headers for staged, edited, and multi-file commit diffs', async () => {
    repo.write('src/staged-new.ts', 'export const created = true\n')
    repo.write('src/dir/one.ts', 'one\n')
    repo.write('src/dir/two.ts', 'two\n')
    await repo.stage()

    const stagedNew = await getGitFileDiff(repo.cwd, 'src/staged-new.ts', { scope: 'staged' })
    expect(stagedNew.isNew).toBe(true)
    expect(stagedNew.isDeleted).toBe(false)

    await repo.commit('add files')
    const addCommit = (await repo.git.revparse(['HEAD'])).trim()

    // Whole-commit and directory commit diffs cover multiple files, so lifecycle stays false/false.
    const wholeCommit = await getGitCommitDiff(repo.cwd, addCommit)
    const dirCommit = await getGitCommitDiff(repo.cwd, addCommit, 'src/dir')
    const singleCommit = await getGitCommitDiff(repo.cwd, addCommit, 'src/staged-new.ts')
    expect(wholeCommit.isNew).toBe(false)
    expect(dirCommit.isNew).toBe(false)
    expect(singleCommit.isNew).toBe(true)

    // Add-only edit on an existing file is not new; remove-only edit is not deleted.
    repo.write(FILE, `${THREE_LINES}extra\n`)
    const addOnly = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })
    expect(addOnly.isNew).toBe(false)
    expect(addOnly.isDeleted).toBe(false)

    repo.write(FILE, 'line 1\n')
    const removeOnly = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })
    expect(removeOnly.isNew).toBe(false)
    expect(removeOnly.isDeleted).toBe(false)
  }, 60_000)

  it('matches getGitFileDiff counts in getGitStatus for an unmerged conflicted path', async () => {
    await repo.git.checkoutLocalBranch('other')
    repo.write(FILE, 'line 1\nTHEIRS\nline 3\n')
    await repo.stage()
    await repo.commit('theirs')

    await repo.git.checkout('main')
    repo.write(FILE, 'line 1\nOURS\nline 3\n')
    await repo.stage()
    await repo.commit('ours')

    await repo.git.merge(['other']).catch(() => undefined)

    const diff = await getGitFileDiff(repo.cwd, FILE, { scope: 'unstaged' })
    const status = await getGitStatus(repo.cwd)
    const row = status.files.find((f) => f.path === FILE)

    expect(row?.status).toBe('U')
    expect({ added: row?.added, removed: row?.removed }).toEqual({
      added: diff.totalAdded,
      removed: diff.totalRemoved,
    })
  }, 60_000)
})
