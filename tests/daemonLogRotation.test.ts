import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBackup } from '../daemon/backupCore'
import { parseLinuxFdInfoFlags, parseLsofFdFlags } from '../daemon/logFdCheck'
import { attachLogRotationObserver } from '../daemon/logObserver'
import {
  copyTruncateLogIfOversized,
  isStdioAttachedToLogFile,
  rotateLogIfStopped,
} from '../daemon/logRotation'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []

function makeDir(prefix = 'openpi-logrot-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/logRotation', () => {
  it.skipIf(process.platform === 'win32')(
    'rotates stopped logs (.1..3, 0600), drops .4, skips small files, and refuses symlinks',
    () => {
      const dir = makeDir()
      const logPath = path.join(dir, 'daemon.log')
      fs.writeFileSync(logPath, 'small\n', { mode: 0o600 })
      expect(rotateLogIfStopped(logPath, { maxBytes: 100 })).toBe(false)

      fs.writeFileSync(`${logPath}.1`, 'b1', { mode: 0o600 })
      fs.writeFileSync(`${logPath}.2`, 'b2', { mode: 0o600 })
      fs.writeFileSync(`${logPath}.3`, 'b3', { mode: 0o600 })
      fs.writeFileSync(logPath, 'x'.repeat(120), { mode: 0o600 })

      expect(rotateLogIfStopped(logPath, { maxBytes: 100, maxBackups: 3 })).toBe(true)
      expect(fs.readFileSync(logPath, 'utf8')).toBe('')
      expect(fs.statSync(logPath).mode & 0o777).toBe(0o600)
      expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe('x'.repeat(120))
      expect(fs.statSync(`${logPath}.1`).mode & 0o777).toBe(0o600)
      expect(fs.readFileSync(`${logPath}.2`, 'utf8')).toBe('b1')
      expect(fs.readFileSync(`${logPath}.3`, 'utf8')).toBe('b2')

      // Refuse symlink log file.
      const outside = path.join(makeDir('openpi-logrot-out-'), 'target.log')
      fs.writeFileSync(outside, 'y'.repeat(200))
      const symLog = path.join(dir, 'sym.log')
      fs.symlinkSync(outside, symLog)
      expect(() => rotateLogIfStopped(symLog, { maxBytes: 100 })).toThrow(/symlink/)

      // Refuse symlink backup slot.
      fs.writeFileSync(logPath, 'z'.repeat(150), { mode: 0o600 })
      fs.unlinkSync(`${logPath}.2`)
      fs.symlinkSync(outside, `${logPath}.2`)
      expect(() => rotateLogIfStopped(logPath, { maxBytes: 100, maxBackups: 3 })).toThrow(/symlink/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'copy-truncates live O_APPEND fd without leaving a sparse NUL hole',
    async () => {
      const dir = makeDir()
      const logPath = path.join(dir, 'daemon.log')
      const appendFd = fs.openSync(
        logPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND,
        0o600
      )
      try {
        // Exceed 64 KiB COPY_CHUNK_BYTES so the multi-chunk streaming loop is exercised.
        const payload = 'line-before-rotate\n'.repeat(4000)
        fs.writeSync(appendFd, payload)
        expect(await copyTruncateLogIfOversized(logPath, { maxBytes: 1024, maxBackups: 2 })).toBe(
          true
        )
        expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe(payload)
        expect(fs.statSync(`${logPath}.1`).mode & 0o777).toBe(0o600)
        expect(fs.statSync(logPath).size).toBe(0)

        const after = 'post-truncate-line\n'
        fs.writeSync(appendFd, after)
        const rawAfter = fs.readFileSync(logPath)
        expect(rawAfter.byteLength).toBe(Buffer.byteLength(after))
        expect(rawAfter.toString('utf8')).toBe(after)
      } finally {
        fs.closeSync(appendFd)
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'triggers observer on byte flood and time threshold without timers, restores streams on dispose, and ignores unattached fds',
    async () => {
      const dir = makeDir()
      const logPath = path.join(dir, 'daemon.log')
      fs.writeFileSync(logPath, 'a'.repeat(500), { mode: 0o600 })

      // Non-matching stdio fd returns a no-op observer.
      expect(isStdioAttachedToLogFile(logPath)).toBe(false)
      const noopStdout = {
        write: (() => true) as typeof process.stdout.write,
      }
      const noopOrig = noopStdout.write
      const noopObs = attachLogRotationObserver(logPath, { stdout: noopStdout })
      expect(noopStdout.write).toBe(noopOrig)
      noopObs.dispose()

      let fakeNow = 1_000
      const outBuf: string[] = []
      const fakeStdout = {
        write: ((chunk: string | Uint8Array) => {
          outBuf.push(String(chunk))
          return true
        }) as typeof process.stdout.write,
      }
      const fakeStderr = {
        write: (() => true) as typeof process.stdout.write,
      }
      const origOut = fakeStdout.write
      const origErr = fakeStderr.write
      const timersBefore = process
        .getActiveResourcesInfo()
        .filter((kind) => kind === 'Timeout').length

      const obs = attachLogRotationObserver(logPath, {
        skipFdCheck: true,
        maxBytes: 200,
        maxBackups: 2,
        checkByteInterval: 100,
        checkTimeIntervalMs: 60_000,
        stdout: fakeStdout,
        stderr: fakeStderr,
        now: () => fakeNow,
      })
      expect(process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length).toBe(
        timersBefore
      )

      // Byte flood triggers rotation.
      fakeStdout.write('b'.repeat(120))
      await obs.waitForIdle()
      expect(fs.statSync(logPath).size).toBe(0)
      expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe('a'.repeat(500))
      expect(outBuf).toEqual(['b'.repeat(120)])

      // Time threshold triggers rotation even with a tiny write.
      fs.writeFileSync(logPath, 'c'.repeat(260), { mode: 0o600 })
      fakeNow += 61_000
      fakeStderr.write('x')
      await obs.waitForIdle()
      expect(fs.statSync(logPath).size).toBe(0)
      expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe('c'.repeat(260))

      obs.dispose()
      expect(fakeStdout.write).toBe(origOut)
      expect(fakeStderr.write).toBe(origErr)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves in-flight O_APPEND writes during async copy-truncate without losing lines or NUL padding',
    async () => {
      const dir = makeDir()
      const logPath = path.join(dir, 'daemon.log')
      const appendFd = fs.openSync(
        logPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND,
        0o600
      )
      try {
        const payload = 'line-before-rotate\n'.repeat(8000)
        expect(Buffer.byteLength(payload)).toBeGreaterThan(128 * 1024)
        fs.writeSync(appendFd, payload)
        const inFlight = 'in-flight-line-1\nin-flight-line-2\n'
        const postRotate = 'post-rotate-line-3\n'
        let injected = false
        const realOpen = fsPromises.open.bind(fsPromises)
        vi.spyOn(fsPromises, 'open').mockImplementationOnce(async (...args) => {
          const handle = await realOpen(...args)
          const origRead = handle.read.bind(handle)
          // SAFETY: wrap `handle.read` to inject a deterministic O_APPEND write after chunk 1.
          handle.read = (async (buffer, offset, length, position) => {
            const res = await origRead(buffer, offset, length, position)
            if (!injected) {
              injected = true
              fs.writeSync(appendFd, inFlight)
            }
            return res
          }) as typeof handle.read
          return handle
        })

        expect(await copyTruncateLogIfOversized(logPath, { maxBytes: 1024, maxBackups: 2 })).toBe(
          true
        )
        expect(injected).toBe(true)
        expect(fs.readFileSync(`${logPath}.1`, 'utf8')).toBe(payload)
        fs.writeSync(appendFd, postRotate)
        const rawAfter = fs.readFileSync(logPath)
        const expected = `${inFlight}${postRotate}`
        expect(rawAfter.byteLength).toBe(Buffer.byteLength(expected))
        expect(rawAfter.includes(0)).toBe(false)
        expect(rawAfter.toString('utf8')).toBe(expected)
      } finally {
        fs.closeSync(appendFd)
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'requires O_APPEND on every stdio fd matching the log file',
    () => {
      const dir = makeDir()
      const logPath = path.join(dir, 'daemon.log')
      const otherPath = path.join(dir, 'other.log')
      const appendFd = fs.openSync(
        logPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND,
        0o600
      )
      const truncFd = fs.openSync(
        logPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC,
        0o600
      )
      const otherTruncFd = fs.openSync(
        otherPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC,
        0o600
      )
      try {
        expect(isStdioAttachedToLogFile(logPath, [appendFd])).toBe(true)
        expect(isStdioAttachedToLogFile(logPath, [truncFd])).toBe(false)
        expect(isStdioAttachedToLogFile(logPath, [appendFd, truncFd])).toBe(false)
        expect(isStdioAttachedToLogFile(logPath, [appendFd, otherTruncFd])).toBe(true)
      } finally {
        fs.closeSync(appendFd)
        fs.closeSync(truncFd)
        fs.closeSync(otherTruncFd)
      }
    }
  )

  it('parses Linux fdinfo and macOS lsof flag outputs strictly', () => {
    expect(parseLinuxFdInfoFlags('pos:\t0\nflags:\t02102001\nmnt_id:\t42\n')).toBe(0o2102001)
    expect(parseLinuxFdInfoFlags('pos:\t0\nflags:\t0100001\n')).toBe(0o100001)
    expect(parseLinuxFdInfoFlags('pos:\t0\nflags:\tnot-octal\n')).toBeNull()
    expect(parseLinuxFdInfoFlags('pos:\t0\n')).toBeNull()
    const parsed = parseLsofFdFlags('p123\nf1\nG0x1000b;0x2\nf2\nG0x2;0x2\nfx\nG0x8\n')
    expect(parsed.get(1)).toBe(0x1000b)
    expect(parsed.get(2)).toBe(0x2)
    expect(parsed.size).toBe(2)
  })

  it('excludes daemon.log and rotated backups from openpi backup', async () => {
    const dataDir = makeDir('openpi-bak-data-')
    const destDir = path.join(makeDir('openpi-bak-dest-'), 'snap')
    const db = new DatabaseSync(path.join(dataDir, 'openpi.sqlite'))
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);')
    db.close()
    fs.writeFileSync(path.join(dataDir, 'daemon.log'), 'live log')
    fs.writeFileSync(path.join(dataDir, 'daemon.log.1'), 'old log')
    fs.writeFileSync(path.join(dataDir, 'master.key'), `${randomBytes(32).toString('hex')}\n`, {
      mode: 0o600,
    })

    const result = await createBackup({ dataDir, destDir, version: '0.11.1' })
    const paths = result.manifest.files.map((f) => f.path)
    expect(paths).toContain('openpi.sqlite')
    expect(paths).not.toContain('daemon.log')
    expect(paths).not.toContain('daemon.log.1')
  })
})
