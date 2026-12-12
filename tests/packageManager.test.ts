import { describe, expect, it } from 'vitest'
import { buildInstallArgs, installSpawnOptions } from '../electron/pi/packageManager'

describe('installSpawnOptions', () => {
  it('runs through a shell on Windows, where npm, pnpm and yarn are .cmd shims', () => {
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
      expect(installSpawnOptions(buildInstallArgs(manager, '1.9.0'), 'win32')).toEqual({
        shell: true,
      })
    }
  })

  it('never uses a shell elsewhere', () => {
    expect(installSpawnOptions(buildInstallArgs('npm', '1.9.0'), 'darwin')).toEqual({
      shell: false,
    })
    expect(installSpawnOptions(['a & b'], 'linux')).toEqual({ shell: false })
  })

  it('refuses an argument cmd.exe would interpret', () => {
    for (const arg of ['pkg@1 & calc', 'x|y', '%PATH%', 'a"b', 'a b', '^x', '!x!']) {
      expect(() => installSpawnOptions(['install', arg], 'win32')).toThrow(/Refusing to pass/)
    }
  })
})
