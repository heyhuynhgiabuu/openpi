#!/usr/bin/env node
/**
 * Fail unless `tests/e2e/remotePwaAndGitReview.spec.ts` actually ran both tests once each,
 * skipped none, passed both, and emitted completion witness annotations as each test's final act.
 */
import { readFileSync } from 'node:fs'
import { z } from 'zod'

/** @param {string} reason */
function fail(reason) {
  process.stderr.write(`::error::remote PWA & Git/Review gate did not run: ${reason}\n`)
  process.exit(1)
}

const WITNESS_TYPE = 'gate-body-completed'
const PWA_WITNESS = 'remote-pwa-e2e'
const GIT_REVIEW_WITNESS = 'git-review-resize-e2e'
const GATE_FILE = 'remotePwaAndGitReview.spec.ts'
const PWA_TITLE =
  'verifies Mobile PWA pairing, SSE ask_question, controlEnabled 403 guard, remote prompt, and revocation'
const GIT_REVIEW_TITLE =
  'verifies Git/Review Since-Last-Seen, explicit-path commit, and live ResizeHandle ARIA bounds'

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
 */
function inspectSuites(suites, parentFile) {
  let pwaRuns = 0
  let pwaWitnesses = 0
  let gitReviewRuns = 0
  let gitReviewWitnesses = 0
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
        if (spec.title === PWA_TITLE) {
          pwaRuns += 1
          if (!passed) fail('Mobile PWA test did not pass')
          if (
            hasWitness(last?.annotations, PWA_WITNESS) ||
            (results.length === 1 && hasWitness(t.annotations, PWA_WITNESS))
          ) {
            pwaWitnesses += 1
          }
        }
        if (spec.title === GIT_REVIEW_TITLE) {
          gitReviewRuns += 1
          if (!passed) fail('Git/Review & ResizeHandle test did not pass')
          if (
            hasWitness(last?.annotations, GIT_REVIEW_WITNESS) ||
            (results.length === 1 && hasWitness(t.annotations, GIT_REVIEW_WITNESS))
          ) {
            gitReviewWitnesses += 1
          }
        }
      }
    }
    const nested = suite.suites ? z.array(suiteSchema).parse(suite.suites) : []
    const child = inspectSuites(nested, suiteFile)
    pwaRuns += child.pwaRuns
    pwaWitnesses += child.pwaWitnesses
    gitReviewRuns += child.gitReviewRuns
    gitReviewWitnesses += child.gitReviewWitnesses
  }
  return { pwaRuns, pwaWitnesses, gitReviewRuns, gitReviewWitnesses }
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
if (outcome.pwaRuns !== 1) fail(`expected 1 Mobile PWA test run, got ${outcome.pwaRuns}`)
if (outcome.pwaWitnesses !== 1) {
  fail(`missing completion witness (${WITNESS_TYPE}: ${PWA_WITNESS}) on Mobile PWA test`)
}
if (outcome.gitReviewRuns !== 1) {
  fail(`expected 1 Git/Review & ResizeHandle test run, got ${outcome.gitReviewRuns}`)
}
if (outcome.gitReviewWitnesses !== 1) {
  fail(
    `missing completion witness (${WITNESS_TYPE}: ${GIT_REVIEW_WITNESS}) on Git/Review & ResizeHandle test`
  )
}

process.stdout.write('remote PWA & Git/Review gate: both tests ran and passed, none skipped\n')
