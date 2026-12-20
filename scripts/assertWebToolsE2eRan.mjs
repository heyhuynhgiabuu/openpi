#!/usr/bin/env node
/**
 * Fail unless `tests/e2e/webTools.spec.ts` actually ran both tests once each, skipped none,
 * passed both, and emitted completion witness annotations as each test's final act.
 */
import { readFileSync } from 'node:fs'
import { z } from 'zod'

/** @param {string} reason */
function fail(reason) {
  process.stderr.write(`::error::web tools gate did not run: ${reason}\n`)
  process.exit(1)
}

const WITNESS_TYPE = 'gate-body-completed'
const WITNESS = 'web-tools-e2e'
const PROXY_WITNESS = 'web-tools-proxy-e2e'
const GATE_FILE = 'webTools.spec.ts'
const ELECTRON_TITLE =
  'verifies HTTPS_PROXY TLS web_fetch, Electron 45 async safeStorage web_search, live reload, restart persistence, and 302 refusal'
const PROXY_TITLE =
  'verifies TLS rejectUnauthorized, coalesced post-CONNECT bytes, and trickling CONNECT wall-clock deadline'

const statsSchema = z
  .object({
    expected: z.number().finite(),
    skipped: z.number().finite(),
    unexpected: z.number().finite(),
    flaky: z.number().finite(),
  })
  .passthrough()

const annotationSchema = z
  .object({
    type: z.string(),
    description: z.string().optional(),
  })
  .passthrough()

const resultSchema = z
  .object({
    status: z.string().optional(),
    annotations: z.array(annotationSchema).optional(),
  })
  .passthrough()

const testSchema = z
  .object({
    status: z.string().optional(),
    annotations: z.array(annotationSchema).optional(),
    results: z.array(resultSchema).optional(),
  })
  .passthrough()

const specSchema = z
  .object({
    title: z.string().optional(),
    file: z.string().optional(),
    tests: z.array(testSchema).optional(),
  })
  .passthrough()

/** @type {z.ZodType<{ file?: string; specs?: z.infer<typeof specSchema>[]; suites?: unknown[] }>} */
const suiteSchema = z.lazy(() =>
  z
    .object({
      file: z.string().optional(),
      specs: z.array(specSchema).optional(),
      suites: z.array(suiteSchema).optional(),
    })
    .passthrough()
)

const reportSchema = z
  .object({
    stats: statsSchema,
    suites: z.array(suiteSchema).optional(),
  })
  .passthrough()

/**
 * @param {z.infer<typeof annotationSchema>[] | undefined} annotations
 * @param {string} expectedWitness
 */
function hasWitness(annotations, expectedWitness) {
  return Boolean(
    annotations?.some((a) => a.type === WITNESS_TYPE && a.description === expectedWitness)
  )
}

/** @param {string} filePath */
function isGateFile(filePath) {
  return (
    filePath === GATE_FILE ||
    filePath.endsWith(`/${GATE_FILE}`) ||
    filePath.endsWith(`\\${GATE_FILE}`)
  )
}

/**
 * @param {z.infer<typeof suiteSchema>[]} suites
 * @param {string} parentFile
 * @returns {{ electronRuns: number; electronWitnesses: number; proxyRuns: number; proxyWitnesses: number }}
 */
function inspectSuites(suites, parentFile) {
  let electronRuns = 0
  let electronWitnesses = 0
  let proxyRuns = 0
  let proxyWitnesses = 0
  for (const suite of suites) {
    const suiteFile = suite.file ?? parentFile
    for (const spec of suite.specs ?? []) {
      const specFile = spec.file ?? suiteFile
      if (!isGateFile(specFile)) continue
      for (const t of spec.tests ?? []) {
        const results = t.results ?? []
        if (results.length === 0) continue
        const last = results[results.length - 1]
        const passed =
          last?.status === 'passed' && (t.status === undefined || t.status === 'expected')
        if (spec.title === ELECTRON_TITLE) {
          electronRuns += 1
          if (!passed) fail('Electron web tools test did not pass')
          if (
            hasWitness(last?.annotations, WITNESS) ||
            (results.length === 1 && hasWitness(t.annotations, WITNESS))
          ) {
            electronWitnesses += 1
          }
        }
        if (spec.title === PROXY_TITLE) {
          proxyRuns += 1
          if (!passed) fail('proxy transport test did not pass')
          if (
            hasWitness(last?.annotations, PROXY_WITNESS) ||
            (results.length === 1 && hasWitness(t.annotations, PROXY_WITNESS))
          ) {
            proxyWitnesses += 1
          }
        }
      }
    }
    const nested = suite.suites ? z.array(suiteSchema).parse(suite.suites) : []
    const child = inspectSuites(nested, suiteFile)
    electronRuns += child.electronRuns
    electronWitnesses += child.electronWitnesses
    proxyRuns += child.proxyRuns
    proxyWitnesses += child.proxyWitnesses
  }
  return { electronRuns, electronWitnesses, proxyRuns, proxyWitnesses }
}

const reportPath = process.argv[2]
if (!reportPath) fail('no report path given')

let raw
try {
  raw = readFileSync(reportPath, 'utf8')
} catch {
  fail(`no report at ${reportPath} (did Playwright run?)`)
}

let parsed
try {
  parsed = JSON.parse(raw)
} catch {
  fail(`${reportPath} is not valid JSON`)
}

const report = reportSchema.safeParse(parsed)
if (!report.success) fail(`invalid Playwright JSON report: ${report.error.message}`)

const { stats, suites = [] } = report.data
if (stats.skipped !== 0) fail(`${stats.skipped} test(s) skipped`)
if (stats.unexpected !== 0) fail(`${stats.unexpected} test(s) failed unexpectedly`)
if (stats.flaky !== 0) fail(`${stats.flaky} test(s) were flaky`)
if (stats.expected !== 2) fail(`expected 2 passed tests, got ${stats.expected}`)

const outcome = inspectSuites(suites, '')
if (outcome.electronRuns !== 1) fail(`expected 1 Electron test run, got ${outcome.electronRuns}`)
if (outcome.electronWitnesses !== 1) {
  fail(`missing completion witness (${WITNESS_TYPE}: ${WITNESS}) on Electron test`)
}
if (outcome.proxyRuns !== 1) fail(`expected 1 proxy transport test run, got ${outcome.proxyRuns}`)
if (outcome.proxyWitnesses !== 1) {
  fail(`missing completion witness (${WITNESS_TYPE}: ${PROXY_WITNESS}) on proxy transport test`)
}

process.stdout.write('web tools gate: both tests ran and passed, none skipped\n')
