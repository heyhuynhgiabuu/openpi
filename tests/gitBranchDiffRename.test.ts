import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitBranchDiff } from '../electron/git/gitScopedDiffs'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

const BODY = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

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
})
