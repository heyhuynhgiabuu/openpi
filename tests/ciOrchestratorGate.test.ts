import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const ciWorkflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
const spec = readFileSync(resolve(root, 'tests/e2e/orchestratorAndSurfaces.spec.ts'), 'utf8')
const runnerPath = resolve(root, 'scripts/assertOrchestratorE2eRan.mjs')
const runner = readFileSync(runnerPath, 'utf8')

function orchestratorGateStep(): string {
  const start = ciWorkflow.indexOf('- name: Orchestrator & surfaces e2e (Linux)')
  if (start < 0) throw new Error('Orchestrator & surfaces e2e step is missing from ci.yml')
  const next = ciWorkflow.indexOf('\n      - ', start)
  return ciWorkflow.slice(start, next < 0 ? undefined : next)
}

describe('orchestrator & surfaces gate e2e CI wiring', () => {
  it('runs orchestratorAndSurfaces.spec.ts on ubuntu-latest with witness verification', () => {
    const body = orchestratorGateStep()
    const runBody = body.slice(body.indexOf('run: |'))
    const runScalar = runBody.slice(runBody.indexOf('|') + 1, runBody.indexOf('env:'))
    const commands = runScalar
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    expect(commands).toEqual([
      'rm -f orchestrator-surfaces-gate.json',
      'PLAYWRIGHT_JSON_OUTPUT_FILE=orchestrator-surfaces-gate.json \\',
      'xvfb-run --auto-servernum npx playwright test \\',
      'tests/e2e/orchestratorAndSurfaces.spec.ts --reporter=json',
      'node scripts/assertOrchestratorE2eRan.mjs orchestrator-surfaces-gate.json',
    ])
    expect(body).toContain("if: matrix.os == 'ubuntu-latest'")
    expect(body).toContain("ELECTRON_DISABLE_SANDBOX: '1'")
    expect(body).toContain("OPENPI_E2E_DURABLE: '1'")
    expect(body).not.toMatch(/^\s*(NODE_OPTIONS|BASH_ENV|PLAYWRIGHT_JSON_OUTPUT_DIR)\s*:/m)
    expect(body).not.toMatch(/^\s*shell\s*:/m)
    expect(body).not.toContain('--pass-with-no-tests')
  })

  it('pins the skip guard, witness placement, and runner script constants', () => {
    expect(spec).toContain(
      [
        '  test.skip(',
        "    process.env.OPENPI_E2E_DURABLE !== '1',",
        "    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron orchestrator + surfaces)'",
        '  )',
      ].join('\n')
    )
    const retirePatterns = spec.match(/test\.(skip|fixme)\(|describe\.skip\(/g) ?? []
    expect(retirePatterns).toHaveLength(1)
    expect(spec).toContain("const GATE_WITNESS_TYPE = 'gate-body-completed'")
    expect(spec).toContain("const GATE_WITNESS = 'orchestrator-surfaces-e2e'")
    const witnessCalls = spec.match(/test\.info\(\)\.annotations\.push\(/g) ?? []
    expect(witnessCalls).toHaveLength(1)
    expect(spec).toContain(
      [
        '    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })',
        '  } finally {',
        '    await app?.close()',
      ].join('\n')
    )
    expect(runner).toContain("const WITNESS_TYPE = 'gate-body-completed'")
    expect(runner).toContain("const WITNESS = 'orchestrator-surfaces-e2e'")
    expect(runner).toContain("const GATE_FILE = 'orchestratorAndSurfaces.spec.ts'")
    expect(runner).toContain(
      "'verifies Orchestrator exit_plan_mode handoff, Settings MCP/Subagents, Fork v2, and Side Question UI'"
    )
  })

  it('executes assertOrchestratorE2eRan.mjs and rejects skipped, missing-witness, wrong-file, and malformed reports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpi-orch-gate-'))
    const gateTitle =
      'verifies Orchestrator exit_plan_mode handoff, Settings MCP/Subagents, Fork v2, and Side Question UI'
    const runChecker = (name: string, payload: string) => {
      const reportPath = join(dir, name)
      writeFileSync(reportPath, payload, 'utf8')
      return spawnSync(process.execPath, [runnerPath, reportPath], { encoding: 'utf8' })
    }
    try {
      const valid = runChecker(
        'pass.json',
        JSON.stringify({
          stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
          suites: [
            {
              file: 'tests/e2e/orchestratorAndSurfaces.spec.ts',
              specs: [
                {
                  title: gateTitle,
                  tests: [
                    {
                      results: [
                        {
                          annotations: [
                            {
                              type: 'gate-body-completed',
                              description: 'orchestrator-surfaces-e2e',
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        })
      )
      expect(valid.status).toBe(0)

      const skipped = runChecker(
        'skipped.json',
        JSON.stringify({
          stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 },
          suites: [],
        })
      )
      expect(skipped.status).toBe(1)

      const missingWitness = runChecker(
        'no-witness.json',
        JSON.stringify({
          stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
          suites: [
            {
              file: 'tests/e2e/orchestratorAndSurfaces.spec.ts',
              specs: [{ title: gateTitle, tests: [{ results: [{ annotations: [] }] }] }],
            },
          ],
        })
      )
      expect(missingWitness.status).toBe(1)

      const wrongFile = runChecker(
        'wrong-file.json',
        JSON.stringify({
          stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
          suites: [
            {
              file: 'tests/e2e/other.spec.ts',
              specs: [
                {
                  title: gateTitle,
                  tests: [
                    {
                      results: [
                        {
                          annotations: [
                            {
                              type: 'gate-body-completed',
                              description: 'orchestrator-surfaces-e2e',
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        })
      )
      expect(wrongFile.status).toBe(1)

      const malformed = runChecker('malformed.json', '{not valid json')
      expect(malformed.status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
