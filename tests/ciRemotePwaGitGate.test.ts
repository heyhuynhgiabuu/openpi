import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const ciWorkflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
const spec = readFileSync(resolve(root, 'tests/e2e/remotePwaAndGitReview.spec.ts'), 'utf8')
const runnerPath = resolve(root, 'scripts/assertRemotePwaGitE2eRan.mjs')
const runner = readFileSync(runnerPath, 'utf8')

const PWA_TITLE =
  'verifies Mobile PWA pairing, SSE ask_question, controlEnabled 403 guard, remote prompt, and revocation'
const GIT_REVIEW_TITLE =
  'verifies Git/Review Since-Last-Seen, explicit-path commit, and live ResizeHandle ARIA bounds'

function stepSlice(name: string): string {
  const start = ciWorkflow.indexOf(`- name: ${name}`)
  if (start < 0) throw new Error(`${name} step is missing from ci.yml`)
  const next = ciWorkflow.indexOf('\n      - ', start)
  return ciWorkflow.slice(start, next < 0 ? undefined : next)
}

function makeReport(params: {
  file?: string
  nestedOverrideFile?: string
  includePwa?: boolean
  includePwaWitness?: boolean
  pwaStatus?: string | null
  duplicatePwaFail?: boolean
  includeGitReview?: boolean
  includeGitReviewWitness?: boolean
  gitReviewStatus?: string | null
  stats?: { expected: number; skipped: number; unexpected: number; flaky: number }
}) {
  const file = params.file ?? 'tests/e2e/remotePwaAndGitReview.spec.ts'
  const specs = []
  if (params.includePwa !== false) {
    const tests = []
    if (params.duplicatePwaFail) {
      tests.push({ status: 'unexpected', results: [{ status: 'failed', annotations: [] }] })
    }
    const result: Record<string, unknown> = {
      annotations:
        params.includePwaWitness === false
          ? []
          : [{ type: 'gate-body-completed', description: 'remote-pwa-e2e' }],
    }
    if (params.pwaStatus !== null) result.status = params.pwaStatus ?? 'passed'
    tests.push({ status: 'expected', results: [result] })
    const pwaSpec: { title: string; file?: string; tests: typeof tests } = {
      title: PWA_TITLE,
      tests,
    }
    if (params.nestedOverrideFile) pwaSpec.file = params.nestedOverrideFile
    specs.push(pwaSpec)
  }
  if (params.includeGitReview !== false) {
    const result: Record<string, unknown> = {
      annotations:
        params.includeGitReviewWitness === false
          ? []
          : [{ type: 'gate-body-completed', description: 'git-review-resize-e2e' }],
    }
    if (params.gitReviewStatus !== null) result.status = params.gitReviewStatus ?? 'passed'
    specs.push({ title: GIT_REVIEW_TITLE, tests: [{ status: 'expected', results: [result] }] })
  }
  return JSON.stringify({
    stats: params.stats ?? { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [{ file, specs }],
  })
}

describe('remote PWA & Git/Review gate e2e CI wiring', () => {
  it('runs remotePwaAndGitReview.spec.ts on ubuntu-latest with witness and artifact upload', () => {
    const body = stepSlice('Remote PWA & Git review e2e (Linux)')
    const upload = stepSlice('Upload Playwright traces on failure')
    const lines = body.split('\n').map((line) => line.trim())
    expect(lines).toContain("if: matrix.os == 'ubuntu-latest'")
    expect(body).toContain('rm -f remote-pwa-git-gate.json')
    expect(body).toContain('PLAYWRIGHT_JSON_OUTPUT_FILE=remote-pwa-git-gate.json \\')
    expect(body).toContain('tests/e2e/remotePwaAndGitReview.spec.ts --reporter=json')
    expect(body).toContain('node scripts/assertRemotePwaGitE2eRan.mjs remote-pwa-git-gate.json')
    expect(body).toContain("ELECTRON_DISABLE_SANDBOX: '1'")
    expect(body).toContain("OPENPI_E2E_DURABLE: '1'")
    expect(body).not.toMatch(/^\s*(NODE_OPTIONS|BASH_ENV|PLAYWRIGHT_JSON_OUTPUT_DIR)\s*:/m)
    expect(body).not.toMatch(/^\s*(shell|continue-on-error)\s*:/m)
    expect(body).not.toContain('--pass-with-no-tests')
    expect(body).not.toContain('2>/dev/null')
    expect(upload).toContain('remote-pwa-git-gate.json')
  })

  it('pins skip guards, witness placements, hooks ban, and matching titles', () => {
    const skipGuard = [
      '  test.skip(',
      "    process.env.OPENPI_E2E_DURABLE !== '1',",
      "    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron Mobile PWA + Git/Review E2E)'",
      '  )',
    ].join('\n')
    expect(spec.split(skipGuard)).toHaveLength(3)
    expect(spec.match(/test\.(skip|fixme)\(|describe\.skip\(/g) ?? []).toHaveLength(2)
    expect(spec).not.toMatch(/\bannotation\s*:/)
    expect(spec).not.toMatch(/\b(beforeEach|afterEach|beforeAll|afterAll)\s*\(/)
    expect(spec).toContain("const GATE_WITNESS_TYPE = 'gate-body-completed'")
    expect(spec).toContain("const PWA_WITNESS = 'remote-pwa-e2e'")
    expect(spec).toContain("const GIT_REVIEW_WITNESS = 'git-review-resize-e2e'")
    expect(spec.match(/annotations/g) ?? []).toHaveLength(2)
    expect(spec.match(/test\.info\(\)\.annotations\.push\(/g) ?? []).toHaveLength(2)
    expect(spec).toContain(
      [
        '    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: PWA_WITNESS })',
        '  } finally {',
        '    try {',
        '      await pwaPage?.close()',
      ].join('\n')
    )
    expect(spec).toContain(
      [
        '    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GIT_REVIEW_WITNESS })',
        '  } finally {',
        '    await app?.close()',
      ].join('\n')
    )
    expect(spec).toContain(PWA_TITLE)
    expect(spec).toContain(GIT_REVIEW_TITLE)
    expect(runner).toContain("const WITNESS_TYPE = 'gate-body-completed'")
    expect(runner).toContain("const PWA_WITNESS = 'remote-pwa-e2e'")
    expect(runner).toContain("const GIT_REVIEW_WITNESS = 'git-review-resize-e2e'")
    expect(runner).toContain("const GATE_FILE = 'remotePwaAndGitReview.spec.ts'")
    expect(runner).toContain(PWA_TITLE)
    expect(runner).toContain(GIT_REVIEW_TITLE)
  })

  it('executes assertRemotePwaGitE2eRan.mjs and rejects bypasses and invalid reports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpi-pwa-git-gate-'))
    const runChecker = (name: string, payload: string) => {
      const reportPath = join(dir, name)
      writeFileSync(reportPath, payload, 'utf8')
      return spawnSync(process.execPath, [runnerPath, reportPath], { encoding: 'utf8' })
    }
    try {
      expect(runChecker('pass.json', makeReport({})).status).toBe(0)
      expect(
        runChecker(
          'skipped.json',
          makeReport({ stats: { expected: 1, skipped: 1, unexpected: 0, flaky: 0 } })
        ).status
      ).toBe(1)
      expect(
        runChecker(
          'flaky.json',
          makeReport({ stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 1 } })
        ).status
      ).toBe(1)
      expect(
        runChecker(
          'unexpected.json',
          makeReport({ stats: { expected: 2, skipped: 0, unexpected: 1, flaky: 0 } })
        ).status
      ).toBe(1)
      expect(
        runChecker(
          'expected1.json',
          makeReport({ stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 } })
        ).status
      ).toBe(1)
      expect(
        runChecker('no-pwa-witness.json', makeReport({ includePwaWitness: false })).status
      ).toBe(1)
      expect(
        runChecker('no-git-review-witness.json', makeReport({ includeGitReviewWitness: false }))
          .status
      ).toBe(1)
      expect(runChecker('no-git-review.json', makeReport({ includeGitReview: false })).status).toBe(
        1
      )
      expect(runChecker('pwa-failed.json', makeReport({ pwaStatus: 'failed' })).status).toBe(1)
      expect(runChecker('pwa-no-status.json', makeReport({ pwaStatus: null })).status).toBe(1)
      expect(
        runChecker('git-review-failed.json', makeReport({ gitReviewStatus: 'failed' })).status
      ).toBe(1)
      expect(
        runChecker('git-review-no-status.json', makeReport({ gitReviewStatus: null })).status
      ).toBe(1)
      expect(runChecker('dup-fail.json', makeReport({ duplicatePwaFail: true })).status).toBe(1)
      expect(
        runChecker('wrong-file.json', makeReport({ file: 'tests/e2e/other.spec.ts' })).status
      ).toBe(1)
      expect(
        runChecker(
          'suffix-file.json',
          makeReport({ file: 'tests/e2e/fake-remotePwaAndGitReview.spec.ts' })
        ).status
      ).toBe(1)
      expect(
        runChecker(
          'nested-override.json',
          makeReport({
            file: 'tests/e2e/remotePwaAndGitReview.spec.ts',
            nestedOverrideFile: 'tests/e2e/other.spec.ts',
          })
        ).status
      ).toBe(1)
      expect(runChecker('malformed.json', '{not valid json').status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
