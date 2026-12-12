import { describe, expect, it } from 'vitest'
import { numstatDestination, numstatPaths } from '../electron/git/numstatPath'

describe('numstatDestination', () => {
  it('leaves an ordinary path alone', () => {
    expect(numstatDestination('src/app.ts')).toBe('src/app.ts')
    expect(numstatDestination('a => b.ts')).toBe('b.ts')
  })

  it('reads the destination of a plain rename', () => {
    expect(numstatDestination('old.txt => new.txt')).toBe('new.txt')
    expect(numstatDestination('src/old.ts => lib/new.ts')).toBe('lib/new.ts')
  })

  it('rebuilds a brace-factored rename', () => {
    expect(numstatDestination('src/{a.ts => b.ts}')).toBe('src/b.ts')
    expect(numstatDestination('src/{old => new}/file.ts')).toBe('src/new/file.ts')
    expect(numstatDestination('{docs => guides}/intro.md')).toBe('guides/intro.md')
  })

  it('keeps a name that merely contains "=>"', () => {
    expect(numstatDestination('src/weird => name.ts')).toBe('name.ts')
    expect(numstatDestination('src/arrow=>inside.ts')).toBe('src/arrow=>inside.ts')
  })
})

describe('numstatPaths', () => {
  it('reports no source for an ordinary path', () => {
    expect(numstatPaths('src/app.ts')).toEqual({ to: 'src/app.ts' })
  })

  it('reports both sides of a rename', () => {
    expect(numstatPaths('old.txt => new.txt')).toEqual({ from: 'old.txt', to: 'new.txt' })
    expect(numstatPaths('src/a.ts => lib/b.ts')).toEqual({ from: 'src/a.ts', to: 'lib/b.ts' })
  })

  it('rebuilds both sides of a brace pair', () => {
    expect(numstatPaths('src/{a.ts => b.ts}')).toEqual({ from: 'src/a.ts', to: 'src/b.ts' })
    expect(numstatPaths('src/{old => new}/f.ts')).toEqual({
      from: 'src/old/f.ts',
      to: 'src/new/f.ts',
    })
  })
})
