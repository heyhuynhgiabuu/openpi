import { describe, expect, it } from 'vitest'
import {
  isWithinRemoteRoot,
  remoteRelative,
  resolveWithinRemoteRoot,
} from '../electron/git/remotePath'
import { buildWorkspaceStatusMap } from '../electron/git/remoteGitParse'
import type { GitChangedFile } from '../src/lib/ipc'

describe('remotePath POSIX containment', () => {
  it('contains children and rejects escapes and siblings', () => {
    expect(isWithinRemoteRoot('/srv/app', '/srv/app/src/a.ts')).toBe(true)
    expect(isWithinRemoteRoot('/srv/app', '/srv/app')).toBe(true)
    expect(isWithinRemoteRoot('/srv/app', '/srv/app2/x')).toBe(false)
    expect(isWithinRemoteRoot('/srv/app', '/srv')).toBe(false)
    expect(isWithinRemoteRoot('/srv/app/', '/srv/app/a')).toBe(true)
  })

  it('treats / as containing every absolute path', () => {
    expect(isWithinRemoteRoot('/', '/etc/passwd')).toBe(true)
    expect(isWithinRemoteRoot('/', 'relative')).toBe(false)
  })

  it('keeps a POSIX root with a leading double slash on POSIX semantics', () => {
    expect(isWithinRemoteRoot('//srv/app', '/srv/app/a.ts')).toBe(true)
    expect(resolveWithinRemoteRoot('//srv/app', 'a.ts')).toBe('/srv/app/a.ts')
    expect(isWithinRemoteRoot('C:\\proj', '//proj/a.ts')).toBe(false)
  })

  it('resolveWithinRemoteRoot normalizes and rejects traversal and NUL', () => {
    expect(resolveWithinRemoteRoot('/srv/app', 'src/a.ts')).toBe('/srv/app/src/a.ts')
    expect(resolveWithinRemoteRoot('/srv/app', '../../etc/passwd')).toBeNull()
    expect(resolveWithinRemoteRoot('/srv/app', 'a\0b')).toBeNull()
    expect(resolveWithinRemoteRoot('/', 'etc/passwd')).toBe('/etc/passwd')
  })
})

describe('remotePath Windows containment', () => {
  const root = 'C:\\Users\\me\\proj'

  it('contains children across separator and drive-letter case variants', () => {
    expect(isWithinRemoteRoot(root, 'C:\\Users\\me\\proj\\a.md')).toBe(true)
    expect(isWithinRemoteRoot(root, 'c:\\Users\\me\\proj\\a.md')).toBe(true)
    expect(isWithinRemoteRoot(root, 'C:/Users/me/proj/a.md')).toBe(true)
    expect(isWithinRemoteRoot(root, root)).toBe(true)
  })

  it('rejects siblings, parents, other drives, and POSIX targets', () => {
    expect(isWithinRemoteRoot(root, 'C:\\Users\\me\\proj2\\a.md')).toBe(false)
    expect(isWithinRemoteRoot(root, 'C:\\Users\\me\\a.md')).toBe(false)
    expect(isWithinRemoteRoot(root, 'D:\\Users\\me\\proj\\a.md')).toBe(false)
    expect(isWithinRemoteRoot(root, '/Users/me/proj/a.md')).toBe(false)
    expect(isWithinRemoteRoot(root, 'C:\\Users\\me\\PROJ\\a.md')).toBe(false)
    expect(isWithinRemoteRoot('C:\\w\\projk', 'C:\\w\\proj\u212A\\s')).toBe(false)
  })

  it('handles drive roots and UNC roots', () => {
    expect(isWithinRemoteRoot('C:\\', 'C:\\x')).toBe(true)
    expect(isWithinRemoteRoot('C:\\', 'D:\\x')).toBe(false)
    expect(isWithinRemoteRoot('\\\\server\\share\\proj', '\\\\server\\share\\proj\\a.md')).toBe(
      true
    )
    expect(isWithinRemoteRoot('\\\\server\\share\\proj', '\\\\server\\share\\proj2')).toBe(false)
  })

  it('resolveWithinRemoteRoot rejects escapes and absolute retargeting', () => {
    expect(resolveWithinRemoteRoot(root, 'src\\a.md')).toBe('C:\\Users\\me\\proj\\src\\a.md')
    expect(resolveWithinRemoteRoot(root, 'src/a.md')).toBe('C:\\Users\\me\\proj\\src\\a.md')
    expect(resolveWithinRemoteRoot(root, '..\\..\\x')).toBeNull()
    expect(resolveWithinRemoteRoot(root, 'D:\\x')).toBeNull()
    expect(resolveWithinRemoteRoot(root, 'D:x')).toBeNull()
    expect(resolveWithinRemoteRoot(root, '\\\\server\\share\\x')).toBeNull()
    expect(resolveWithinRemoteRoot(root, 'a\0b')).toBeNull()
  })

  it('remoteRelative returns forward-slash paths inside the root', () => {
    expect(remoteRelative(root, root)).toBe('')
    expect(remoteRelative(root, 'C:\\Users\\me\\proj\\sub\\a.md')).toBe('sub/a.md')
    expect(remoteRelative('C:\\', 'C:\\x\\y')).toBe('x/y')
    expect(remoteRelative(root, 'D:\\x')).toBeNull()
    expect(remoteRelative('/srv/app', '/srv/app')).toBe('')
    expect(remoteRelative('/srv/app', '/srv/app/sub/a.md')).toBe('sub/a.md')
    expect(remoteRelative('/srv/app', '/srv/app2/a.md')).toBeNull()
  })
})

describe('buildWorkspaceStatusMap with Windows paths', () => {
  const files: GitChangedFile[] = [
    { path: 'sub/a.ts', status: 'M', staged: false, added: 1, removed: 0 },
    { path: 'other.ts', status: 'M', staged: false, added: 1, removed: 0 },
  ]

  it('strips the repo-relative workspace prefix for a Windows repo subdir', () => {
    const map = buildWorkspaceStatusMap(files, 'C:\\repo', 'C:\\repo\\sub')
    expect(map.get('a.ts')).toBe('M')
    expect(map.size).toBe(1)
  })

  it('matches a Windows subdir prefix whose letter case git kept differently', () => {
    const stale: GitChangedFile[] = [
      { path: 'Sub/a.ts', status: 'M', staged: false, added: 1, removed: 0 },
    ]
    expect(buildWorkspaceStatusMap(stale, 'C:\\repo', 'C:\\repo\\sub').get('a.ts')).toBe('M')
    expect(buildWorkspaceStatusMap(stale, '/repo', '/repo/sub').size).toBe(0)
  })

  it('keeps full paths when workspace is the repo root', () => {
    const map = buildWorkspaceStatusMap(files, 'C:\\repo', 'c:/repo')
    expect(map.get('sub/a.ts')).toBe('M')
    expect(map.size).toBe(2)
  })

  it('returns an empty map when the workspace is outside the repo', () => {
    const map = buildWorkspaceStatusMap(files, 'C:\\repo', 'D:\\elsewhere')
    expect(map.size).toBe(0)
  })
})
