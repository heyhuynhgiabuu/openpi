import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const releaseWorkflow = readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8')

function matrixEntry(name: string): string {
  const marker = `          - name: ${name}`
  const start = releaseWorkflow.indexOf(marker)
  if (start < 0) throw new Error(`Missing release matrix entry: ${name}`)
  const next = releaseWorkflow.indexOf('\n          - name:', start + marker.length)
  return releaseWorkflow.slice(start, next < 0 ? undefined : next)
}

describe('release artifact contract', () => {
  it('validates the tag version and uploads only that version directory', () => {
    expect(releaseWorkflow).toContain('package-lock.json')
    expect(releaseWorkflow).toContain('Tag version $VERSION does not match package metadata')
    expect(releaseWorkflow).toContain(`release/\${{ steps.release_meta.outputs.version }}/`)
    expect(releaseWorkflow).not.toContain('release/**/OpenPi')
    expect(releaseWorkflow).not.toContain('release/**/Coca')
    expect(releaseWorkflow).not.toContain('electron-builder')
    expect(releaseWorkflow).toContain('fail_on_unmatched_files: true')
  })

  it('packages distinct OS-qualified daemon and web tarballs for every target architecture', () => {
    expect(releaseWorkflow).toContain('coca-${VERSION}-${{ matrix.artifactTarget }}.tar.gz')
    expect(releaseWorkflow).toContain('cp -R out/cli out/daemon out/pty-host out/renderer')
    expect(releaseWorkflow).toContain('npm ci --omit=dev --ignore-scripts')
    expect(releaseWorkflow).toContain('node "$STAGE_DIR/out/daemon/index.js" --help')
    const expectedTargets = [
      ['macOS ARM64', 'arm64', 'darwin-arm64'],
      ['macOS Intel', 'x64', 'darwin-x64'],
      ['Windows', 'x64', 'win32-x64'],
      ['Linux', 'x64', 'linux-x86_64'],
    ] as const
    expect(new Set(expectedTargets.map(([, , target]) => target)).size).toBe(expectedTargets.length)
    for (const [name, buildArch, artifactTarget] of expectedTargets) {
      const entry = matrixEntry(name)
      expect(entry).toContain(`\n            arch: ${buildArch}\n`)
      expect(entry).toMatch(new RegExp(`\\n            artifactTarget: ${artifactTarget}(?:\\n|$)`))
    }
  })

  it('never asks for a retired macOS runner image', () => {
    const ciWorkflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
    for (const workflow of [releaseWorkflow, ciWorkflow]) {
      expect(workflow).not.toMatch(/^\s*(os|runs-on):.*\bmacos-14\b/m)
      expect(workflow).not.toMatch(/os: \[[^\]]*\bmacos-14\b/m)
    }

    expect(matrixEntry('macOS ARM64')).toContain('\n            os: macos-15\n')
    expect(matrixEntry('macOS Intel')).toContain('\n            os: macos-15-intel\n')
  })

  it('gates publish on a successful build job', () => {
    const publishJob = releaseWorkflow.slice(releaseWorkflow.indexOf('\n  publish:\n'))
    const order = [
      /^ {4}name: Publish GitHub release$/m,
      /^ {4}needs: build$/m,
      /^ {4}if: /m,
      /^ {4}runs-on: ubuntu-latest$/m,
      /^ {4}steps:$/m,
    ].map((pattern) => {
      const match = publishJob.match(pattern)
      expect(match, `publish job is missing ${String(pattern)}`).not.toBeNull()
      return match?.index ?? -1
    })
    expect(order.every((at) => at > -1)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
})
