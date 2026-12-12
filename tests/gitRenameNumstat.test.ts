import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitStatus } from '../electron/git/gitDiffStatus'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

/**
 * A rename's line counts belong to its destination, the path the panel shows. Git reports the
 * pair as one numstat entry named `old => new` (or `src/{a.ts => b.ts}`), which used to miss
 * the lookup and read 0/0. Bodies below are long enough for git's rename detection.
 */
const BODY = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

// NTFS forbids '>' in file names, so no Windows checkout can hold a ' => ' name.
const NTFS = process.platform === 'win32'

describe('getGitStatus line counts for renames', () => {
  let repo: TestRepo

  beforeEach(async () => {
    repo = await createTestRepo({
      'old.txt': BODY,
      'src/a.ts': BODY,
      'docs/intro.md': BODY,
    })
  })

  afterEach(() => {
    repo?.cleanup()
  })

  it('reads a pure rename as no line changes', async () => {
    await repo.git.mv('old.txt', 'new.txt')

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'new.txt')
    if (!renamed) throw new Error(`missing new.txt in ${JSON.stringify(status.files)}`)

    expect(renamed.status).toBe('R')
    expect(renamed.added).toBe(0)
    expect(renamed.removed).toBe(0)
  })

  it('counts the edits of a staged rename against its new path', async () => {
    await repo.git.mv('old.txt', 'new.txt')
    repo.write('new.txt', `${BODY}extra\n`)
    await repo.stage()

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'new.txt')
    if (!renamed) throw new Error(`missing new.txt in ${JSON.stringify(status.files)}`)

    expect(renamed.added).toBe(1)
    expect(renamed.removed).toBe(0)
  })

  it('counts a same-directory rename, which git abbreviates as a brace pair', async () => {
    await repo.git.mv('src/a.ts', 'src/b.ts')
    repo.write('src/b.ts', `${BODY}more\n`)
    await repo.stage()

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'src/b.ts')
    if (!renamed) throw new Error(`missing src/b.ts in ${JSON.stringify(status.files)}`)

    expect(renamed.added).toBe(1)
    expect(renamed.removed).toBe(0)
  })

  it('counts a rename into another folder', async () => {
    fs.mkdirSync(`${repo.cwd}/guides`, { recursive: true })
    await repo.git.mv('docs/intro.md', 'guides/intro.md')
    repo.write('guides/intro.md', `${BODY}added\n`)
    await repo.stage()

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'guides/intro.md')
    if (!renamed) throw new Error(`missing guides/intro.md in ${JSON.stringify(status.files)}`)

    expect(renamed.added).toBe(1)
    expect(renamed.removed).toBe(0)
  })

  it.skipIf(NTFS)(
    'keeps a non-renamed file whose name itself contains " => " at full counts',
    async () => {
      repo.write('mod => me.txt', BODY)
      await repo.stage()
      await repo.commit('add hostile name')
      repo.write('mod => me.txt', `${BODY}extra\n`)

      const status = await getGitStatus(repo.cwd)
      const file = status.files.find((f) => f.path === 'mod => me.txt')
      if (!file) throw new Error(`missing mod => me.txt in ${JSON.stringify(status.files)}`)

      expect(file.added).toBe(1)
      expect(file.removed).toBe(0)
    }
  )

  it('keys a rename whose both names contain braces by its destination', async () => {
    repo.write('br{ace}.txt', BODY)
    await repo.stage()
    await repo.commit('add brace file')
    await repo.git.mv('br{ace}.txt', 'br{ace2}.txt')

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'br{ace2}.txt')
    if (!renamed) throw new Error(`missing br{ace2}.txt in ${JSON.stringify(status.files)}`)

    expect(renamed.status).toBe('R')
    expect(renamed.added).toBe(0)
    expect(renamed.removed).toBe(0)
  })

  it.skipIf(NTFS)('keys a rename whose both names contain " => " by its destination', async () => {
    repo.write('x => y.txt', BODY)
    await repo.stage()
    await repo.commit('add arrow file')
    await repo.git.mv('x => y.txt', 'z => w.txt')

    const status = await getGitStatus(repo.cwd)
    const renamed = status.files.find((file) => file.path === 'z => w.txt')
    if (!renamed) throw new Error(`missing z => w.txt in ${JSON.stringify(status.files)}`)

    expect(renamed.status).toBe('R')
    expect(renamed.added).toBe(0)
    expect(renamed.removed).toBe(0)
  })
})
