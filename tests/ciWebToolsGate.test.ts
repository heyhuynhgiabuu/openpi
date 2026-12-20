import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const ciWorkflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
const spec = readFileSync(resolve(root, 'tests/e2e/webTools.spec.ts'), 'utf8')
const runnerPath = resolve(root, 'scripts/assertWebToolsE2eRan.mjs')
const runner = readFileSync(runnerPath, 'utf8')
const keyringPreload = readFileSync(
  resolve(root, 'tests/e2e/helpers/enableLinuxKeyring.cjs'),
  'utf8'
)

const ELECTRON_TITLE =
  'verifies HTTPS_PROXY TLS web_fetch, Electron 45 async safeStorage web_search, live reload, restart persistence, and 302 refusal'
const PROXY_TITLE =
  'verifies TLS rejectUnauthorized, coalesced post-CONNECT bytes, and trickling CONNECT wall-clock deadline'

function stepSlice(name: string): string {
  const start = ciWorkflow.indexOf(`- name: ${name}`)
  if (start < 0) throw new Error(`${name} step is missing from ci.yml`)
  const next = ciWorkflow.indexOf('\n      - ', start)
  return ciWorkflow.slice(start, next < 0 ? undefined : next)
}

function makeReport(params: {
  file?: string
  nestedOverrideFile?: string
  includeElectron?: boolean
  includeWitness?: boolean
  electronStatus?: string | null
  duplicateElectronFail?: boolean
  includeProxy?: boolean
  includeProxyWitness?: boolean
  proxyStatus?: string | null
  stats?: { expected: number; skipped: number; unexpected: number; flaky: number }
}) {
  const file = params.file ?? 'tests/e2e/webTools.spec.ts'
  const specs = []
  if (params.includeElectron !== false) {
    const tests = []
    if (params.duplicateElectronFail) {
      tests.push({ status: 'unexpected', results: [{ status: 'failed', annotations: [] }] })
    }
    const result: Record<string, unknown> = {
      annotations:
        params.includeWitness === false
          ? []
          : [{ type: 'gate-body-completed', description: 'web-tools-e2e' }],
    }
    if (params.electronStatus !== null) result.status = params.electronStatus ?? 'passed'
    tests.push({ status: 'expected', results: [result] })
    const electronSpec: { title: string; file?: string; tests: typeof tests } = {
      title: ELECTRON_TITLE,
      tests,
    }
    if (params.nestedOverrideFile) electronSpec.file = params.nestedOverrideFile
    specs.push(electronSpec)
  }
  if (params.includeProxy !== false) {
    const result: Record<string, unknown> = {
      annotations:
        params.includeProxyWitness === false
          ? []
          : [{ type: 'gate-body-completed', description: 'web-tools-proxy-e2e' }],
    }
    if (params.proxyStatus !== null) result.status = params.proxyStatus ?? 'passed'
    specs.push({ title: PROXY_TITLE, tests: [{ status: 'expected', results: [result] }] })
  }
  return JSON.stringify({
    stats: params.stats ?? { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [{ file, specs }],
  })
}

describe('web tools gate e2e CI wiring', () => {
  it('runs webTools.spec.ts on ubuntu-latest with gnome-keyring, witness, and artifact upload', () => {
    const body = stepSlice('Web tools e2e (Linux)')
    const upload = stepSlice('Upload Playwright traces on failure')
    const lines = body.split('\n').map((line) => line.trim())
    expect(lines).toContain("if: matrix.os == 'ubuntu-latest'")
    expect(body).toContain('rm -f web-tools-gate.json')
    expect(body).toContain('PLAYWRIGHT_JSON_OUTPUT_FILE=web-tools-gate.json \\')
    expect(body).toContain('tests/e2e/webTools.spec.ts --reporter=json')
    expect(body).toContain('node scripts/assertWebToolsE2eRan.mjs web-tools-gate.json')
    expect(body).toContain("ELECTRON_DISABLE_SANDBOX: '1'")
    expect(body).toContain("OPENPI_E2E_DURABLE: '1'")
    expect(body).toContain("OPENPI_E2E_KEYRING: 'gnome'")
    expect(body).not.toMatch(/^\s*(NODE_OPTIONS|BASH_ENV|PLAYWRIGHT_JSON_OUTPUT_DIR)\s*:/m)
    expect(body).not.toMatch(/^\s*(shell|continue-on-error)\s*:/m)
    expect(body).not.toContain('--pass-with-no-tests')
    expect(body).not.toContain('2>/dev/null')
    expect(upload).toContain('web-tools-gate.json')
    expect(ciWorkflow).toContain('Install GNOME Keyring (Linux web tools e2e)')
  })

  it('pins the skip guard, witness placements, hooks ban, and matching titles', () => {
    expect(spec).toContain(
      [
        '  test.skip(',
        "    process.env.OPENPI_E2E_DURABLE !== '1',",
        "    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron web tools + safeStorage)'",
        '  )',
      ].join('\n')
    )
    expect(spec.match(/test\.(skip|fixme)\(|describe\.skip\(/g) ?? []).toHaveLength(1)
    expect(spec).not.toMatch(/\bannotation\s*:/)
    expect(spec).not.toMatch(/\b(beforeEach|afterEach|beforeAll|afterAll)\s*\(/)
    expect(spec).toContain("const GATE_WITNESS_TYPE = 'gate-body-completed'")
    expect(spec).toContain("const GATE_WITNESS = 'web-tools-e2e'")
    expect(spec).toContain("const PROXY_WITNESS = 'web-tools-proxy-e2e'")
    expect(spec.match(/annotations/g) ?? []).toHaveLength(2)
    expect(spec.match(/test\.info\(\)\.annotations\.push\(/g) ?? []).toHaveLength(2)
    expect(spec).toContain(
      [
        '    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })',
        '  } finally {',
        '    try {',
        '      await app?.close()',
      ].join('\n')
    )
    expect(spec).toContain(
      [
        '    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: PROXY_WITNESS })',
        '  } finally {',
        '    await proxy?.close()',
      ].join('\n')
    )
    expect(spec).toContain(ELECTRON_TITLE)
    expect(spec).toContain(PROXY_TITLE)
    expect(spec).toContain('helpers/enableLinuxKeyring.cjs')
    expect(keyringPreload).toContain("appendSwitch('password-store', 'gnome-libsecret')")
    expect(runner).toContain("const WITNESS_TYPE = 'gate-body-completed'")
    expect(runner).toContain("const WITNESS = 'web-tools-e2e'")
    expect(runner).toContain("const PROXY_WITNESS = 'web-tools-proxy-e2e'")
    expect(runner).toContain("const GATE_FILE = 'webTools.spec.ts'")
    expect(runner).toContain(ELECTRON_TITLE)
    expect(runner).toContain(PROXY_TITLE)
  })

  it('executes assertWebToolsE2eRan.mjs and rejects bypasses and invalid reports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpi-web-gate-'))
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
      expect(runChecker('no-witness.json', makeReport({ includeWitness: false })).status).toBe(1)
      expect(
        runChecker('no-proxy-witness.json', makeReport({ includeProxyWitness: false })).status
      ).toBe(1)
      expect(runChecker('no-proxy.json', makeReport({ includeProxy: false })).status).toBe(1)
      expect(
        runChecker('electron-failed.json', makeReport({ electronStatus: 'failed' })).status
      ).toBe(1)
      expect(
        runChecker('electron-no-status.json', makeReport({ electronStatus: null })).status
      ).toBe(1)
      expect(runChecker('proxy-failed.json', makeReport({ proxyStatus: 'failed' })).status).toBe(1)
      expect(runChecker('proxy-no-status.json', makeReport({ proxyStatus: null })).status).toBe(1)
      expect(runChecker('dup-fail.json', makeReport({ duplicateElectronFail: true })).status).toBe(
        1
      )
      expect(
        runChecker('wrong-file.json', makeReport({ file: 'tests/e2e/other.spec.ts' })).status
      ).toBe(1)
      expect(
        runChecker('suffix-file.json', makeReport({ file: 'tests/e2e/fake-webTools.spec.ts' }))
          .status
      ).toBe(1)
      expect(
        runChecker(
          'nested-override.json',
          makeReport({
            file: 'tests/e2e/webTools.spec.ts',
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
