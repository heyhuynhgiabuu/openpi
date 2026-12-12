import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitBranchDiff } from '../electron/git/gitScopedDiffs'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

const BODY = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

// NTFS forbids '>' in file names, so no Windows checkout can hold a ' => ' name.
const NTFS = process.platform === 'win32'

/** A branch-scope diff keys files by their destination, and a rename is still one entry. */
describe('getGitBranchDiff for renames', () => {
  let repo: TestRepo

  beforeEach(async () => {
    repo = await createTestRepo({ 'old.txt': BODY })
    await repo.git.checkoutLocalBranch('feature')
  })

  afterEach(() => {
    repo?.cleanup()
  })

  it('keys a renamed file by its new path and shows the real change', async () => {
    await repo.git.mv('old.txt', 'new.txt')
    repo.write('new.txt', `${BODY}extra\n`)
    await repo.stage()
    await repo.commit('rename and edit')

    const diff = await getGitBranchDiff(repo.cwd, 'main')
    if (!diff) throw new Error('expected a branch diff')

    expect(Object.keys(diff)).toEqual(['new.txt'])
    const patch = diff['new.txt']
    if (!patch) throw new Error('missing new.txt entry')
    expect(patch.totalAdded).toBe(1)
    expect(patch.totalRemoved).toBe(0)
    expect(patch.path).toBe('new.txt')
  })

  it.skipIf(NTFS)(
    'keys a non-renamed file whose name contains " => " by its full name',
    async () => {
      await repo.git.checkout('main')
      repo.write('mod => me.txt', BODY)
      await repo.stage()
      await repo.commit('add hostile name')
      await repo.git.branch(['-D', 'feature'])
      await repo.git.checkoutLocalBranch('feature')
      repo.write('mod => me.txt', `${BODY}extra\n`)
      await repo.stage()
      await repo.commit('edit hostile name')

      const diff = await getGitBranchDiff(repo.cwd, 'main')
      if (!diff) throw new Error('expected a branch diff')

      expect(Object.keys(diff)).toEqual(['mod => me.txt'])
      const patch = diff['mod => me.txt']
      if (!patch) throw new Error('missing mod => me.txt entry')
      expect(patch.totalAdded).toBe(1)
      expect(patch.totalRemoved).toBe(0)
    }
  )
})
