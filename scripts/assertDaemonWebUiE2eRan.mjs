import fs from 'node:fs'

const reportPath = process.argv[2]
if (!reportPath) {
  console.error('Usage: node scripts/assertDaemonWebUiE2eRan.mjs <report.json>')
  process.exit(1)
}
const raw = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
const stats = raw?.stats ?? {}
const expected = Number(stats.expected ?? 0)
const skipped = Number(stats.skipped ?? 0)
const unexpected = Number(stats.unexpected ?? 0)
const flaky = Number(stats.flaky ?? 0)

if (expected < 1 || skipped > 0 || unexpected > 0 || flaky > 0) {
  console.error(
    `Daemon Web UI E2E gate did not pass cleanly: expected=${expected} skipped=${skipped} unexpected=${unexpected} flaky=${flaky}`
  )
  process.exit(1)
}

const allTitles = []
function walk(suite) {
  for (const spec of suite?.specs ?? []) allTitles.push(spec.title ?? '')
  for (const child of suite?.suites ?? []) walk(child)
}
for (const suite of raw?.suites ?? []) walk(suite)
if (!allTitles.some((t) => /openpi-daemon in Chromium/i.test(t))) {
  console.error(`Expected daemonWebUi Chromium spec in ${reportPath}, got: ${allTitles.join(', ')}`)
  process.exit(1)
}
console.log(`Daemon Web UI Chromium E2E gate passed (expected=${expected}).`)
