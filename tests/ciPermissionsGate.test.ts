import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const ciWorkflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
const spec = readFileSync(resolve(root, 'tests/e2e/permissionsAndRestart.spec.ts'), 'utf8')
const runner = readFileSync(resolve(root, 'scripts/assertPermissionsRestartGateRan.mjs'), 'utf8')

function permissionsGateStep(): string {
  const start = ciWorkflow.indexOf('- name: Permissions & restart gate e2e (Linux)')
  if (start < 0) throw new Error('Permissions & restart gate e2e step is missing from ci.yml')
  const next = ciWorkflow.indexOf('\n      - ', start)
  return ciWorkflow.slice(start, next < 0 ? undefined : next)
}

describe('permissions & restart gate e2e CI wiring', () => {
  it('runs permissionsAndRestart.spec.ts on ubuntu-latest with witness verification', () => {
    const body = permissionsGateStep()
    const runBody = body.slice(body.indexOf('run: |'))
    const runScalar = runBody.slice(runBody.indexOf('|') + 1, runBody.indexOf('env:'))
    const commands = runScalar
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    expect(commands).toEqual([
      'rm -f permissions-restart-gate.json',
      'PLAYWRIGHT_JSON_OUTPUT_FILE=permissions-restart-gate.json \\',
      'xvfb-run --auto-servernum npx playwright test \\',
      'tests/e2e/permissionsAndRestart.spec.ts --reporter=json',
      'node scripts/assertPermissionsRestartGateRan.mjs permissions-restart-gate.json',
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
        "    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron permissions + restart gate)'",
        '  )',
      ].join('\n')
    )
    const retirePatterns = spec.match(/test\.(skip|fixme)\(|describe\.skip\(/g) ?? []
    expect(retirePatterns).toHaveLength(1)
    expect(spec).toContain("const GATE_WITNESS_TYPE = 'gate-body-completed'")
    expect(spec).toContain("const GATE_WITNESS = 'permissions-restart-e2e'")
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
    expect(runner).toContain("const WITNESS = 'permissions-restart-e2e'")
    expect(runner).toContain("const GATE_FILE = 'permissionsAndRestart.spec.ts'")
    const gateTitle =
      "'verifies permissions UI, durable parkAtGate across real restart, and shell surfaces'"
    expect(spec).toContain(`test(${gateTitle},`)
    expect(runner).toContain(gateTitle)
  })
})
