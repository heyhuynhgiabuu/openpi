import type { SandboxStatus } from '../../src/lib/permissionTypes'
import {
  probeLinuxSandbox,
  resetLinuxSandboxProbeForTests,
  warmLinuxSandbox,
  type ProbeLinuxSandboxOptions,
} from './linuxSandboxProbe'
import {
  probeMacosSandbox,
  resetMacosSandboxProbeForTests,
  warmMacosSandbox,
  type ProbeMacosSandboxOptions,
} from './macosSandboxProbe'

export interface ProbeLocalSandboxOptions {
  platform?: NodeJS.Platform
  networkEgress?: boolean
  force?: boolean
  sandboxExecPath?: string
  bwrapPath?: string
  macosProbe?: (options?: ProbeMacosSandboxOptions) => SandboxStatus
  linuxProbe?: (options?: ProbeLinuxSandboxOptions) => SandboxStatus
}

export function probeLocalSandbox(options: ProbeLocalSandboxOptions = {}): SandboxStatus {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const runMacos = options.macosProbe ?? probeMacosSandbox
    return runMacos({
      platform: options.platform,
      sandboxExecPath: options.sandboxExecPath,
      networkEgress: options.networkEgress,
      force: options.force,
    })
  }
  if (platform === 'linux') {
    // Phase 2C egress proxy is macOS-only; Linux bwrap always reports filesystem scope only.
    const runLinux = options.linuxProbe ?? probeLinuxSandbox
    return runLinux({
      platform: options.platform,
      bwrapPath: options.bwrapPath,
      force: options.force,
    })
  }
  return {
    active: false,
    backend: 'none',
    scope: 'none',
    reason: 'OS filesystem sandbox is supported on macOS (Seatbelt) and Linux (bubblewrap).',
  }
}

export function warmLocalSandbox(onWarn?: (message: string) => void): SandboxStatus {
  if (process.platform === 'darwin') return warmMacosSandbox(onWarn)
  if (process.platform === 'linux') return warmLinuxSandbox(onWarn)
  return probeLocalSandbox()
}

export function resetLocalSandboxProbesForTests(): void {
  resetMacosSandboxProbeForTests()
  resetLinuxSandboxProbeForTests()
}
