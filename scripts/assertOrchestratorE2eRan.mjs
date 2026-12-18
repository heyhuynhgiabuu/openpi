#!/usr/bin/env node
/**
 * Fail unless `tests/e2e/orchestratorAndSurfaces.spec.ts` actually ran one test, skipped none,
 * and emitted its completion witness annotation as its final act.
 */
import { readFileSync } from 'node:fs'
import { z } from 'zod'

/** @param {string} reason */
function fail(reason) {
  process.stderr.write(`::error::orchestrator/surfaces gate did not run: ${reason}\n`)
  process.exit(1)
}

const WITNESS_TYPE = 'gate-body-completed'
const WITNESS = 'orchestrator-surfaces-e2e'
const GATE_FILE = 'orchestratorAndSurfaces.spec.ts'
const GATE_TITLE =
  'verifies Orchestrator exit_plan_mode handoff, Settings MCP/Subagents, Fork v2, and Side Question UI'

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

const resultSchema = z.object({ annotations: z.array(annotationSchema).optional() }).passthrough()
const testSchema = z
  .object({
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

/** @param {z.infer<typeof annotationSchema>[] | undefined} annotations */
function hasWitness(annotations) {
  return Boolean(annotations?.some((a) => a.type === WITNESS_TYPE && a.description === WITNESS))
}

/**
 * @param {z.infer<typeof suiteSchema>[]} suites
 * @param {string[]} files
 * @returns {boolean}
 */
function holdsWitness(suites, files) {
  for (const suite of suites) {
    const nextFiles = suite.file ? [...files, suite.file] : files
    for (const spec of suite.specs ?? []) {
      const specFiles = spec.file ? [...nextFiles, spec.file] : nextFiles
      if (spec.title === GATE_TITLE && specFiles.some((f) => f.endsWith(GATE_FILE))) {
        for (const t of spec.tests ?? []) {
          const results = t.results ?? []
          if (results.length === 0) continue
          const last = results[results.length - 1]
          return (
            hasWitness(last?.annotations) || (results.length === 1 && hasWitness(t.annotations))
          )
        }
      }
    }
    const nested = suite.suites ? z.array(suiteSchema).parse(suite.suites) : []
    if (holdsWitness(nested, nextFiles)) return true
  }
  return false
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
if (stats.expected !== 1) fail(`expected 1 passed test, got ${stats.expected}`)
if (!holdsWitness(suites, [])) fail(`missing completion witness (${WITNESS_TYPE}: ${WITNESS})`)

process.stdout.write('orchestrator/surfaces gate: exactly one test ran, none skipped\n')
