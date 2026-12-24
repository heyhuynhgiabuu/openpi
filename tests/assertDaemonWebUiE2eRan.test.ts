import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const dirs: string[] = []
const scriptPath = path.resolve(import.meta.dirname, '..', 'scripts', 'assertDaemonWebUiE2eRan.mjs')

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

const validReport = {
  stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
  suites: [
    {
      specs: [
        {
          title: 'pairs full src/ Web UI against openpi-daemon in Chromium',
          ok: true,
          tests: [{ results: [{ status: 'passed' }] }],
        },
        {
          title: 'exercises v0.13 surfaces against coca-daemon in Chromium',
          ok: true,
          tests: [{ results: [{ status: 'passed' }] }],
        },
      ],
    },
  ],
}

describe('assertDaemonWebUiE2eRan', () => {
  it('passes for a valid green report', () => {
    const res = runChecker(JSON.stringify(validReport))
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('passed (expected=2)')

    const cocaReport = {
      ...validReport,
      suites: [
        {
          specs: [
            {
              title: 'pairs full src/ Web UI against coca-daemon in Chromium',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
            {
              title: 'exercises v0.13 surfaces against coca-daemon in Chromium',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
          ],
        },
      ],
    }
    const cocaRes = runChecker(JSON.stringify(cocaReport))
    expect(cocaRes.status).toBe(0)
    expect(cocaRes.stdout).toContain('passed (expected=2)')
  })

  it('rejects a report missing the v0.13 surfaces spec or daemonWebUi spec', () => {
    const missingV013 = {
      stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
      suites: [
        {
          specs: [
            {
              title: 'pairs full src/ Web UI against coca-daemon in Chromium',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
          ],
        },
      ],
    }
    expect(runChecker(JSON.stringify(missingV013)).status).toBe(1)

    const missingDaemonWebUi = {
      stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
      suites: [
        {
          specs: [
            {
              title: 'exercises v0.13 surfaces against coca-daemon in Chromium',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
            {
              title: 'unrelated passing spec',
              ok: true,
              tests: [{ results: [{ status: 'passed' }] }],
            },
          ],
        },
      ],
    }
    expect(runChecker(JSON.stringify(missingDaemonWebUi)).status).toBe(1)
  })

  it('rejects malformed JSON, string/non-int counts, missing spec, skipped, unexpected, or non-passed results', () => {
    expect(runChecker('{not-json').status).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: '1', skipped: 0, unexpected: 0, flaky: 0 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: 1.5, skipped: 0, unexpected: 0, flaky: 0 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: 1, skipped: 1, unexpected: 0, flaky: 0 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: 1, skipped: 0, unexpected: 1, flaky: 0 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(JSON.stringify({ stats: validReport.stats, suites: [{ specs: 'bad' }] })).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          stats: validReport.stats,
          suites: [
            { specs: [{ title: 'other', ok: true, tests: [{ results: [{ status: 'passed' }] }] }] },
          ],
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          stats: validReport.stats,
          suites: [
            {
              specs: [
                {
                  title: 'pairs against openpi-daemon in Chromium',
                  ok: true,
                  tests: [{ results: [{ status: 'skipped' }] }],
                },
              ],
            },
          ],
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          ...validReport,
          stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 1 },
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          stats: validReport.stats,
          suites: [
            {
              suites: [
                {
                  specs: [
                    {
                      title: 'pairs against openpi-daemon in Chromium',
                      ok: false,
                      tests: [{ results: [{ status: 'passed' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          stats: validReport.stats,
          suites: [
            {
              specs: [
                {
                  title: 'pairs against openpi-daemon in Chromium',
                  ok: true,
                  tests: [{ results: [{ status: 'passed' }] }, { results: [] }],
                },
              ],
            },
          ],
        })
      ).status
    ).toBe(1)
    expect(
      runChecker(
        JSON.stringify({
          stats: validReport.stats,
          suites: [
            {
              specs: [
                {
                  title: 'first openpi-daemon in Chromium',
                  ok: true,
                  tests: [{ results: [{ status: 'passed' }] }],
                },
                {
                  title: 'second openpi-daemon in Chromium',
                  ok: false,
                  tests: [{ results: [{ status: 'failed' }] }],
                },
              ],
            },
          ],
        })
      ).status
    ).toBe(1)
  })
})
