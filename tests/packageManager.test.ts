import { describe, expect, it } from 'vitest'
import { buildInstallArgs, installCommand } from '../electron/pi/packageManager'

describe('installCommand', () => {
  it('returns a single shell command string on Windows, where managers are .cmd shims', () => {
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
      const args = buildInstallArgs(manager, '1.9.0')
      expect(installCommand(manager, args, 'win32')).toEqual({
        file: [manager, ...args].join(' '),
        args: [],
        shell: true,
      })
    }
  })

  it('never combines shell: true with a non-empty args array', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const cmd = installCommand('npm', buildInstallArgs('npm', '1.9.0'), platform)
      if (cmd.shell) expect(cmd.args).toEqual([])
    }
  })

  it('passes args through unshelled on other platforms', () => {
    const args = buildInstallArgs('npm', '1.9.0')
    expect(installCommand('npm', args, 'darwin')).toEqual({
      file: 'npm',
      args,
      shell: false,
    })
    expect(installCommand('pnpm', ['a & b'], 'linux')).toEqual({
      file: 'pnpm',
      args: ['a & b'],
      shell: false,
    })
  })

  it('refuses a token cmd.exe would interpret', () => {
    for (const arg of ['a=b', 'pkg@1 & calc', 'x|y', '%PATH%', 'a"b', 'a b', '^x', '!x!']) {
      expect(() => installCommand('npm', ['install', arg], 'win32')).toThrow(/Refusing to pass/)
    }
  })
})
