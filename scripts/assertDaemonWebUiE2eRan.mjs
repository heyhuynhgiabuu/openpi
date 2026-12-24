import fs from 'node:fs'
import { z } from 'zod'

const statsSchema = z.object({
  expected: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  unexpected: z.number().int().nonnegative(),
  flaky: z.number().int().nonnegative(),
})

const testResultSchema = z.object({
  status: z.string(),
})

const testEntrySchema = z.object({
  results: z.array(testResultSchema),
})

const specSchema = z.object({
  title: z.string(),
  ok: z.boolean(),
  tests: z.array(testEntrySchema).optional(),
})

const suiteSchema = z.lazy(() =>
  z.object({
    specs: z.array(specSchema).optional(),
    suites: z.array(suiteSchema).optional(),
  })
)

const reportSchema = z.object({
  stats: statsSchema,
  suites: z.array(suiteSchema),
})

const reportPath = process.argv[2]
if (!reportPath) {
  console.error('Usage: node scripts/assertDaemonWebUiE2eRan.mjs <report.json>')
  process.exit(1)
}

let json
try {
  json = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
} catch (err) {
  console.error(`Failed to parse Playwright JSON report ${reportPath}: ${String(err)}`)
  process.exit(1)
}

const parsed = reportSchema.safeParse(json)
if (!parsed.success) {
  console.error(
    `Malformed Playwright JSON report ${reportPath}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`
  )
  process.exit(1)
}

const { expected, skipped, unexpected, flaky } = parsed.data.stats
if (expected < 2 || skipped > 0 || unexpected > 0 || flaky > 0) {
  console.error(
    `Daemon Web UI E2E gate did not pass cleanly: expected=${expected} skipped=${skipped} unexpected=${unexpected} flaky=${flaky}`
  )
  process.exit(1)
}

const allSpecs = []
function walk(suite) {
  for (const spec of suite.specs ?? []) allSpecs.push(spec)
  for (const child of suite.suites ?? []) walk(child)
}
for (const suite of parsed.data.suites) walk(suite)

const requiredMatchers = [
  {
    label: 'daemonWebUi',
    re: /pairs full src\/ Web UI against (?:coca|openpi)-daemon in Chromium/i,
  },
  { label: 'v013Surfaces', re: /v0\.13 surfaces against coca-daemon in Chromium/i },
]
for (const req of requiredMatchers) {
  const targets = allSpecs.filter((spec) => req.re.test(spec.title))
  if (targets.length < 1) {
    console.error(
      `Expected ${req.label} Chromium spec in ${reportPath}, got: ${allSpecs.map((s) => s.title).join(', ')}`
    )
    process.exit(1)
  }
  for (const target of targets) {
    const tests = target.tests ?? []
    const allTestsPassed =
      target.ok &&
      tests.length >= 1 &&
      tests.every((t) => t.results.length >= 1 && t.results.every((r) => r.status === 'passed'))
    if (!allTestsPassed) {
      const statuses = tests.map((t) => t.results.map((r) => r.status))
      console.error(
        `Target spec "${target.title}" did not pass cleanly: ok=${target.ok} statuses=${JSON.stringify(statuses)}`
      )
      process.exit(1)
    }
  }
}
console.log(`Daemon Web UI Chromium E2E gate passed (expected=${expected}).`)
