import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const dirs: string[] = []
const scriptPath = path.resolve(import.meta.dirname, '..', 'scripts', 'assertDaemonWebUiE2eRan.mjs')

const DAEMON_WEB_UI_TITLE = 'pairs full src/ Web UI against openpi-daemon in Chromium'
const COCA_WEB_UI_TITLE = 'pairs full src/ Web UI against coca-daemon in Chromium'
const V013_SURFACES_TITLE = 'exercises v0.13 surfaces against coca-daemon in Chromium'

interface TestEntry {
  results: Array<{ status: string }>
}

interface SpecEntry {
  title: string
  ok: boolean
  tests: TestEntry[]
}

interface SuiteEntry {
  specs?: SpecEntry[]
  suites?: SuiteEntry[]
}

interface ReportFixture {
  stats: { expected: number | string; skipped: number; unexpected: number; flaky: number }
  suites: SuiteEntry[]
}

function makeReport(overrides?: Partial<ReportFixture>): ReportFixture {
  return {
    stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [
      {
        specs: [
          {
            title: DAEMON_WEB_UI_TITLE,
            ok: true,
            tests: [{ results: [{ status: 'passed' }] }],
          },
          {
            title: V013_SURFACES_TITLE,
            ok: true,
            tests: [{ results: [{ status: 'passed' }] }],
          },
        ],
      },
    ],
    ...overrides,
  }
}

function runChecker(payload: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-e2e-assert-'))
  dirs.push(dir)
  const report = path.join(dir, 'report.json')
  fs.writeFileSync(report, payload, 'utf8')
  return spawnSync(process.execPath, [scriptPath, report], { encoding: 'utf8' })
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('assertDaemonWebUiE2eRan', () => {
  it('passes for valid openpi-daemon and coca-daemon two-spec reports', () => {
    const res = runChecker(JSON.stringify(makeReport()))
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('passed (expected=2)')

    const cocaReport = makeReport()
    const firstSpec = cocaReport.suites[0]?.specs?.[0]
    if (firstSpec) firstSpec.title = COCA_WEB_UI_TITLE
    const cocaRes = runChecker(JSON.stringify(cocaReport))
    expect(cocaRes.status).toBe(0)
    expect(cocaRes.stdout).toContain('passed (expected=2)')
  })

  it('rejects a report missing the v0.13 surfaces spec or daemonWebUi spec', () => {
    const missingV013 = makeReport({
      suites: [
        {
          specs: [
            { title: COCA_WEB_UI_TITLE, ok: true, tests: [{ results: [{ status: 'passed' }] }] },
          ],
        },
      ],
    })
    const v013Res = runChecker(JSON.stringify(missingV013))
    expect(v013Res.status).toBe(1)
    expect(v013Res.stderr).toContain('Expected v013Surfaces')

    const missingDaemonWebUi = makeReport({
      suites: [
        {
          specs: [
            { title: V013_SURFACES_TITLE, ok: true, tests: [{ results: [{ status: 'passed' }] }] },
            {
              title: 'unrelated passing spec',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
          ],
        },
      ],
    })
    const webUiRes = runChecker(JSON.stringify(missingDaemonWebUi))
    expect(webUiRes.status).toBe(1)
    expect(webUiRes.stderr).toContain('Expected daemonWebUi')
  })

  it('rejects malformed JSON and invalid stats counts for their specific reason', () => {
    const malformed = runChecker('{not-json')
    expect(malformed.status).toBe(1)
    expect(malformed.stderr).toContain('Failed to parse')

    const badSchema = runChecker(
      JSON.stringify({ stats: makeReport().stats, suites: [{ specs: 'bad' }] })
    )
    expect(badSchema.status).toBe(1)
    expect(badSchema.stderr).toContain('Malformed Playwright JSON report')

    const strExpected = runChecker(
      JSON.stringify(makeReport({ stats: { expected: '2', skipped: 0, unexpected: 0, flaky: 0 } }))
    )
    expect(strExpected.status).toBe(1)
    expect(strExpected.stderr).toContain('Malformed Playwright JSON report')

    const floatExpected = runChecker(
      JSON.stringify(makeReport({ stats: { expected: 1.5, skipped: 0, unexpected: 0, flaky: 0 } }))
    )
    expect(floatExpected.status).toBe(1)
    expect(floatExpected.stderr).toContain('Malformed Playwright JSON report')

    for (const [stats, expectedErr] of [
      [{ expected: 0, skipped: 0, unexpected: 0, flaky: 0 }, 'expected=0'],
      [{ expected: 1, skipped: 0, unexpected: 0, flaky: 0 }, 'expected=1'],
      [{ expected: 2, skipped: 1, unexpected: 0, flaky: 0 }, 'skipped=1'],
      [{ expected: 2, skipped: 0, unexpected: 1, flaky: 0 }, 'unexpected=1'],
      [{ expected: 2, skipped: 0, unexpected: 0, flaky: 1 }, 'flaky=1'],
    ] as const) {
      const res = runChecker(JSON.stringify(makeReport({ stats })))
      expect(res.status).toBe(1)
      expect(res.stderr).toContain('did not pass cleanly')
      expect(res.stderr).toContain(expectedErr)
    }
  })

  it('rejects non-passed, empty, ok=false, and failed target specs without masking by missing title', () => {
    const skippedTarget = makeReport({
      suites: [
        {
          specs: [
            {
              title: DAEMON_WEB_UI_TITLE,
              ok: true,
              tests: [{ results: [{ status: 'skipped' }] }],
            },
            { title: V013_SURFACES_TITLE, ok: true, tests: [{ results: [{ status: 'passed' }] }] },
          ],
        },
      ],
    })
    const skippedRes = runChecker(JSON.stringify(skippedTarget))
    expect(skippedRes.status).toBe(1)
    expect(skippedRes.stderr).toContain(`Target spec "${DAEMON_WEB_UI_TITLE}" did not pass cleanly`)
    expect(skippedRes.stderr).toContain('skipped')

    const nestedOkFalse = makeReport({
      suites: [
        {
          suites: [
            {
              specs: [
                {
                  title: DAEMON_WEB_UI_TITLE,
                  ok: false,
                  tests: [{ results: [{ status: 'passed' }] }],
                },
                {
                  title: V013_SURFACES_TITLE,
                  ok: true,
                  tests: [{ results: [{ status: 'passed' }] }],
                },
              ],
            },
          ],
        },
      ],
    })
    const okFalseRes = runChecker(JSON.stringify(nestedOkFalse))
    expect(okFalseRes.status).toBe(1)
    expect(okFalseRes.stderr).toContain(`Target spec "${DAEMON_WEB_UI_TITLE}" did not pass cleanly`)
    expect(okFalseRes.stderr).toContain('ok=false')

    const emptyResults = makeReport({
      suites: [
        {
          specs: [
            {
              title: DAEMON_WEB_UI_TITLE,
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }, { results: [] }],
            },
            { title: V013_SURFACES_TITLE, ok: true, tests: [{ results: [{ status: 'passed' }] }] },
          ],
        },
      ],
    })
    const emptyRes = runChecker(JSON.stringify(emptyResults))
    expect(emptyRes.status).toBe(1)
    expect(emptyRes.stderr).toContain(`Target spec "${DAEMON_WEB_UI_TITLE}" did not pass cleanly`)
    expect(emptyRes.stderr).toContain('[]')

    const failedSecond = makeReport({
      suites: [
        {
          specs: [
            { title: DAEMON_WEB_UI_TITLE, ok: true, tests: [{ results: [{ status: 'passed' }] }] },
            {
              title: V013_SURFACES_TITLE,
              ok: false,
              tests: [{ results: [{ status: 'failed' }] }],
            },
          ],
        },
      ],
    })
    const failedRes = runChecker(JSON.stringify(failedSecond))
    expect(failedRes.status).toBe(1)
    expect(failedRes.stderr).toContain(`Target spec "${V013_SURFACES_TITLE}" did not pass cleanly`)
    expect(failedRes.stderr).toContain('failed')
  })
})
