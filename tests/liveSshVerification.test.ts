import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { gzipSync } from 'node:zlib'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { enrichTree } from '../electron/git/gitFileTree'
import {
  getRemoteGitBranch,
  getRemoteGitBranchBase,
  getRemoteGitFileDiff,
  getRemoteGitFileStatusMap,
  getRemoteGitStatus,
  type RemoteEnvProvider,
} from '../electron/git/remoteGit'
import { getRemoteWorkspaceFileTree, readRemoteWorkspaceFile } from '../electron/ipc/remoteFiles'
import {
  acceptHostKey,
  createMultiExecutionEnvManager,
  detectPlatform,
  HostKeyUnknownError,
  type MultiExecutionEnvManager,
  scanHostKey,
  type SshConnectOptions,
} from '../electron/pi/durable/remoteEnvManager'
import { createPiEnvDaemonResolver } from '../electron/services/piEnvDaemonResolver'

const LIVE_SSH = process.env.OPENPI_LIVE_SSH === '1'

async function waitForOutput(
  getBuf: () => string,
  pattern: RegExp,
  timeoutMs = 15_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const buf = getBuf()
    if (pattern.test(buf)) return buf
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${pattern}; output so far:\n${getBuf()}`)
}

describe.skipIf(!LIVE_SSH)('Phase 9.1–9.3 Live SSH E2E (Docker Linux sshd)', () => {
  let tmpDir = ''
  let containerId = ''
  let sshPort = 0
  let keyPath = ''
  let knownHostsPath = ''
  let manager: MultiExecutionEnvManager | null = null
  const hostKeyAlias = 'openpi-live-ssh-test'

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-live-ssh-'))
    keyPath = path.join(tmpDir, 'id_ed25519')
    knownHostsPath = path.join(tmpDir, 'known_hosts')
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath, '-q'])
    const pubKey = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim()

    const bootScript = [
      'set -eu',
      'apk add --no-cache openssh-server git bash >/dev/null',
      'ssh-keygen -A >/dev/null',
      'adduser -D -s /bin/bash openpi',
      'passwd -u openpi >/dev/null 2>&1 || true',
      'mkdir -p /home/openpi/.ssh /home/openpi/workspace/packages/app',
      `printf '%s\\n' '${pubKey}' > /home/openpi/.ssh/authorized_keys`,
      'chmod 700 /home/openpi/.ssh && chmod 600 /home/openpi/.ssh/authorized_keys',
      'cd /home/openpi/workspace',
      'git init -b main >/dev/null',
      'git config user.name "OpenPi Live" && git config user.email "live@openpi.dev"',
      'printf "export const v = 1\\n" > packages/app/main.ts',
      'printf "export const s = 1\\n" > staged.ts',
      'git add packages/app/main.ts staged.ts && git commit -m "init" >/dev/null',
      'git checkout -b feat/live-ssh >/dev/null 2>&1',
      'printf "export const b = 1\\n" > branch.ts',
      'git add branch.ts && git commit -m "branch change" >/dev/null',
      'printf "export const v = 2\\nexport const w = 3\\n" > packages/app/main.ts',
      'printf "export const s = 2\\n" > staged.ts && git add staged.ts',
      'printf "hello\\nworld\\n" > untracked.txt',
      'chown -R openpi:openpi /home/openpi',
      'sed -i "s/^#PasswordAuthentication.*/PasswordAuthentication no/" /etc/ssh/sshd_config',
      'exec /usr/sbin/sshd -D -e',
    ].join('; ')

    containerId = execFileSync(
      'docker',
      ['run', '-d', '--rm', '-p', '127.0.0.1:0:22', 'node:26-alpine', 'sh', '-c', bootScript],
      { encoding: 'utf8' }
    ).trim()

    const portMapping = execFileSync('docker', ['port', containerId, '22/tcp'], {
      encoding: 'utf8',
    }).trim()
    sshPort = Number.parseInt(portMapping.split(':').pop() ?? '0', 10)
    expect(sshPort).toBeGreaterThan(0)

    const sshTarget = (): SshConnectOptions => ({
      host: '127.0.0.1',
      port: sshPort,
      user: 'openpi',
      identityFile: keyPath,
      knownHostsFile: knownHostsPath,
      hostKeyAlias,
    })

    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      try {
        await scanHostKey(sshTarget())
        break
      } catch {
        await new Promise((r) => setTimeout(r, 500))
      }
    }
  }, 90_000)

  afterAll(async () => {
    if (manager) await manager.close().catch(() => undefined)
    if (containerId) {
      try {
        execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' })
      } catch {
        // Container may already be removed.
      }
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  }, 30_000)

  it('verifies TOFU, gzipped pi-env daemon boot, PTY terminal, FileTree badges, preview, and remote Git over real SSH', async () => {
    // Prepare real gzipped daemon archives for both arm64 and x64 to test the packaged-build seam.
    const resourcesDir = path.join(tmpDir, 'resources')
    const archiveDir = path.join(resourcesDir, 'pi-env-daemons')
    fs.mkdirSync(archiveDir, { recursive: true })
    for (const arch of ['arm64', 'x64'] as const) {
      const rawBin = path.resolve(
        process.cwd(),
        `node_modules/@earendil-works/pi-env/bin/pi-env-linux-${arch}/pi-env`
      )
      fs.writeFileSync(
        path.join(archiveDir, `pi-env-linux-${arch}.gz`),
        gzipSync(fs.readFileSync(rawBin))
      )
    }
    const resolveDaemon = createPiEnvDaemonResolver({
      resourcesPath: resourcesDir,
      cacheDir: path.join(tmpDir, 'daemon-cache'),
      appVersion: '0.7.0-live-test',
    })

    const sshTarget: SshConnectOptions = {
      host: '127.0.0.1',
      port: sshPort,
      user: 'openpi',
      identityFile: keyPath,
      knownHostsFile: knownHostsPath,
      hostKeyAlias,
    }

    manager = createMultiExecutionEnvManager({
      defaultCwd: process.cwd(),
      resolveSshTarget: async (targetId) => (targetId === 'live-box' ? sshTarget : null),
      // Force the .gz decompression path by passing a non-existent defaultPackagedPath.
      resolveRemoteBinary: (remote) => resolveDaemon(remote, path.join(tmpDir, 'missing-bin')),
    })

    // 1. Fail-closed TOFU: unknown host must reject before acceptHostKey.
    await expect(detectPlatform(sshTarget)).rejects.toBeInstanceOf(HostKeyUnknownError)

    // 2. Scan and accept host key into isolated known_hosts.
    const scanned = await scanHostKey(sshTarget)
    expect(scanned.lines.length).toBeGreaterThan(0)
    expect(scanned.fingerprints.length).toBeGreaterThan(0)
    await acceptHostKey(sshTarget, scanned.lines)

    // 3. Boot real Linux pi-env daemon from gzipped archive and run commands.
    const env = await manager.envForRemote('live-box', '/home/openpi/workspace')
    let unameOut = ''
    const unameRes = await env.exec(
      ['uname', '-sm'],
      {
        cwd: '/home/openpi/workspace',
        onOutput: (text, _ctx, info) => {
          if (info.stream === 'stdout') unameOut += text
        },
      },
      BACKGROUND_CONTEXT
    )
    expect(unameRes.ok && unameRes.value.exitCode === 0).toBe(true)
    expect(unameOut.trim()).toMatch(/^Linux\s+(aarch64|x86_64)$/)

    // 4. Phase 9.2 interactive SSH RemoteTerminal (output, resize, clean exit).
    let termOut = ''
    const term = await manager.openRemoteTerminal('live-box', {
      cwd: '/home/openpi/workspace',
      cols: 80,
      rows: 24,
      onData: (chunk) => {
        termOut += chunk
      },
    })
    term.write('echo OPENPI_LIVE_PTY_OK\n')
    await waitForOutput(() => termOut, /OPENPI_LIVE_PTY_OK/)
    term.resize(120, 40)
    term.write('stty size\n')
    await waitForOutput(() => termOut, /40 120/)
    term.write('exit 0\n')
    expect(await term.exited).toBe(0)

    // 5. Phase 9.2 + 9.3 read-only file preview, FileTree with subfolder Git badges, & remote Git.
    const hostShim: RemoteEnvProvider = {
      getRemoteExecutionEnv: (targetId: string, remoteCwd: string) =>
        manager ? manager.envForRemote(targetId, remoteCwd) : Promise.reject(new Error('closed')),
    }

    const subKey = 'ssh://live-box//home/openpi/workspace/packages/app'
    const preview = await readRemoteWorkspaceFile(hostShim, subKey, 'main.ts')
    expect(preview?.content).toBe('export const v = 2\nexport const w = 3\n')
    expect(await readRemoteWorkspaceFile(hostShim, subKey, '../../../etc/passwd')).toBeNull()

    const rawTree = await getRemoteWorkspaceFileTree(hostShim, subKey)
    expect(rawTree).not.toBeNull()
    const statusMap = await getRemoteGitFileStatusMap(hostShim, subKey)
    expect(statusMap?.get('main.ts')).toBe('M')
    const enriched = rawTree && statusMap ? enrichTree(rawTree, statusMap) : null
    expect(enriched?.children.find((c) => c.name === 'main.ts')?.changeType).toBe('M')

    expect(await getRemoteGitBranch(hostShim, subKey)).toBe('feat/live-ssh')
    expect(await getRemoteGitBranchBase(hostShim, subKey)).toBe('main')
    const status = await getRemoteGitStatus(hostShim, subKey)
    expect(status?.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual([
      '?:untracked.txt',
      'M:packages/app/main.ts',
      'M:staged.ts',
    ])

    const unstaged = await getRemoteGitFileDiff(hostShim, subKey, 'packages/app/main.ts', {
      scope: 'unstaged',
    })
    expect(unstaged.oldContent).toBe('export const v = 1\n')
    expect(unstaged.newContent).toBe('export const v = 2\nexport const w = 3\n')

    const staged = await getRemoteGitFileDiff(hostShim, subKey, 'staged.ts', { scope: 'staged' })
    expect(staged.oldContent).toBe('export const s = 1\n')
    expect(staged.newContent).toBe('export const s = 2\n')

    const branchDiff = await getRemoteGitFileDiff(hostShim, subKey, 'branch.ts', {
      scope: 'branch',
      baseBranch: 'main',
    })
    expect(branchDiff.rawPatch).toContain('+export const b = 1')

    const untracked = await getRemoteGitFileDiff(hostShim, subKey, 'untracked.txt', {
      scope: 'auto',
    })
    expect(untracked.isNew).toBe(true)
    expect(untracked.totalAdded).toBe(2)

    const injected = await getRemoteGitFileDiff(hostShim, subKey, 'branch.ts', {
      scope: 'branch',
      baseBranch: '--output=/tmp/openpi-pwn',
    })
    expect(injected.rawPatch).toBe('')
    const pwnCheck = await env.fileInfo('/tmp/openpi-pwn', BACKGROUND_CONTEXT)
    expect(pwnCheck.ok).toBe(false)
  }, 60_000)
})
