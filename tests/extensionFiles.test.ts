import { mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectExtensionFiles } from '../electron/services/extensionFiles'
import {
  createCustomizationFixture,
  type CustomizationFixture,
} from './helpers/customizationFixture'

let fixture: CustomizationFixture

beforeEach(() => {
  fixture = createCustomizationFixture()
})

afterEach(() => {
  fixture.cleanup()
})

describe('extension manifest, root-index, and boundary rules', () => {
  it('prefers a root-level index.ts or index.js over sibling helper files', () => {
    const withTs = path.join(fixture.root, 'root-ts')
    fixture.write('root-ts/index.ts')
    fixture.write('root-ts/helper.ts')
    fixture.write('root-ts/index.js')
    expect(collectExtensionFiles(withTs)).toEqual([path.join(withTs, 'index.ts')])

    const withJs = path.join(fixture.root, 'root-js')
    fixture.write('root-js/index.js')
    fixture.write('root-js/helper.js')
    expect(collectExtensionFiles(withJs)).toEqual([path.join(withJs, 'index.js')])
  })

  it('reads package.json pi.extensions as authoritative for configured dirs and subdirs', () => {
    const pkgDir = path.join(fixture.root, 'ext', 'my-pkg')
    fixture.write('ext/my-pkg/index.ts')
    fixture.write('ext/my-pkg/src/main.mts')
    fixture.write('ext/my-pkg/sub/entry.js')
    fixture.write(
      'ext/my-pkg/package.json',
      JSON.stringify({ pi: { extensions: ['src/main.mts', 'sub'] } })
    )
    expect(collectExtensionFiles(pkgDir)).toEqual([
      path.join(pkgDir, 'src', 'main.mts'),
      path.join(pkgDir, 'sub', 'entry.js'),
    ])
    expect(collectExtensionFiles(path.join(fixture.root, 'ext'))).toEqual([
      path.join(pkgDir, 'src', 'main.mts'),
      path.join(pkgDir, 'sub', 'entry.js'),
    ])

    const emptyPkg = path.join(fixture.root, 'empty-pkg')
    fixture.write('empty-pkg/index.ts')
    fixture.write('empty-pkg/package.json', JSON.stringify({ pi: { extensions: [] } }))
    expect(collectExtensionFiles(emptyPkg)).toEqual([])

    const invalidPkg = path.join(fixture.root, 'invalid-pkg')
    fixture.write('invalid-pkg/index.ts')
    fixture.write('invalid-pkg/package.json', '{not valid json')
    expect(collectExtensionFiles(invalidPkg)).toEqual([path.join(invalidPkg, 'index.ts')])
  })

  it('rejects escaping, absolute, symlinked, sibling-prefix, and cyclic manifest entries', () => {
    const pkgDir = path.join(fixture.root, 'pkg')
    const siblingDir = path.join(fixture.root, 'pkg-evil')
    const outsideFile = fixture.write('pkg-evil/a.ts')
    const outsidePkgJson = fixture.write(
      'outside/package.json',
      JSON.stringify({ pi: { extensions: ['escape.ts'] } })
    )
    fixture.write('outside/escape.ts')
    const insideFile = fixture.write('pkg/ok.ts')
    mkdirSync(pkgDir, { recursive: true })
    symlinkSync(outsideFile, path.join(pkgDir, 'linked-outside.ts'))
    fixture.write(
      'pkg/package.json',
      JSON.stringify({
        pi: {
          extensions: [
            '../pkg-evil/a.ts',
            outsideFile,
            'linked-outside.ts',
            '.',
            'ok.ts',
            '',
            '   ',
            'bad\0.ts',
          ],
        },
      })
    )
    expect(siblingDir.startsWith(pkgDir)).toBe(true)
    expect(collectExtensionFiles(pkgDir)).toEqual([insideFile])

    const symlinkPkgDir = path.join(fixture.root, 'symlink-pkg')
    fixture.write('symlink-pkg/index.ts')
    symlinkSync(outsidePkgJson, path.join(symlinkPkgDir, 'package.json'))
    expect(collectExtensionFiles(symlinkPkgDir)).toEqual([path.join(symlinkPkgDir, 'index.ts')])

    // Manifest-declared subdir whose root index.ts symlinks outside package root must return [].
    const escapeIndexPkg = path.join(fixture.root, 'escape-index-pkg')
    const outsideEvil = fixture.write('outside/evil.ts')
    fixture.write('escape-index-pkg/sub/other.ts')
    fixture.write('escape-index-pkg/package.json', JSON.stringify({ pi: { extensions: ['sub'] } }))
    symlinkSync(outsideEvil, path.join(escapeIndexPkg, 'sub', 'index.ts'))
    expect(collectExtensionFiles(escapeIndexPkg)).toEqual([])

    // Subdirectory manifest symlink cycle must not emit duplicate entries.
    const cycleExt = path.join(fixture.root, 'cycle-ext')
    const cycleOk = fixture.write('cycle-ext/a/ok.ts')
    fixture.write(
      'cycle-ext/a/package.json',
      JSON.stringify({ pi: { extensions: ['ok.ts', 'loop'] } })
    )
    symlinkSync(path.join(cycleExt, 'a'), path.join(cycleExt, 'a', 'loop'))
    expect(collectExtensionFiles(cycleExt)).toEqual([cycleOk])

    // Sibling symlink alias to the same package directory must emit entries only once.
    const aliasExt = path.join(fixture.root, 'alias-ext')
    const aliasEntry = fixture.write('alias-ext/pkg-real/main.ts')
    fixture.write(
      'alias-ext/pkg-real/package.json',
      JSON.stringify({ pi: { extensions: ['main.ts'] } })
    )
    symlinkSync(path.join(aliasExt, 'pkg-real'), path.join(aliasExt, 'pkg-alias'))
    const aliasResults = collectExtensionFiles(aliasExt)
    expect(aliasResults).toHaveLength(1)
    expect(realpathSync(aliasResults[0] ?? '')).toBe(realpathSync(aliasEntry))
  })

  it('enforces exact 1 MiB package.json cap and depth 8 recursion boundary', () => {
    const prefix = '{"pi":{"extensions":["index.ts"]},"pad":"'
    const suffix = '"}'

    const bigPkg = path.join(fixture.root, 'big-pkg')
    fixture.write('big-pkg/index.ts')
    fixture.write(
      'big-pkg/package.json',
      `${prefix}${'x'.repeat(1_048_577 - prefix.length - suffix.length)}${suffix}`
    )
    expect(collectExtensionFiles(bigPkg)).toEqual([])

    const exactPkg = path.join(fixture.root, 'exact-pkg')
    const exactEntry = fixture.write('exact-pkg/index.ts')
    fixture.write(
      'exact-pkg/package.json',
      `${prefix}${'x'.repeat(1_048_576 - prefix.length - suffix.length)}${suffix}`
    )
    expect(collectExtensionFiles(exactPkg)).toEqual([exactEntry])

    // Depth 8 still resolves; depth 9 is stopped.
    let relOk = 'depth-ok'
    for (let depth = 0; depth < 8; depth += 1) {
      fixture.write(`${relOk}/package.json`, JSON.stringify({ pi: { extensions: ['next'] } }))
      relOk = `${relOk}/next`
    }
    const okLeaf = fixture.write(`${relOk}/leaf.ts`)
    expect(collectExtensionFiles(path.join(fixture.root, 'depth-ok'))).toEqual([okLeaf])

    let relDeep = 'depth-too-deep'
    for (let depth = 0; depth <= 8; depth += 1) {
      fixture.write(`${relDeep}/package.json`, JSON.stringify({ pi: { extensions: ['next'] } }))
      relDeep = `${relDeep}/next`
    }
    fixture.write(`${relDeep}/leaf.ts`)
    expect(collectExtensionFiles(path.join(fixture.root, 'depth-too-deep'))).toEqual([])
  })
})
