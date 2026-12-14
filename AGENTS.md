# Agent guidance

## Project layout

- `copilot-usage-report.cjs` is the Node CLI, session analysis, import, and
  optional Copilot review orchestration.
- `render-copilot-usage.cjs` renders the self-contained HTML report.
- `copilot-usage-report.test.cjs` contains Node's built-in unit tests and
  synthetic fixtures. `README.md` documents the supported commands and limitations.
- `test/golden.test.cjs` runs the CLI as a black box against the synthetic
  logs in `test/golden/fixtures` (ccusage and Copilot replaced by mocks from
  `test/support/golden-harness.cjs`) and compares stdout, stderr, exit code and
  every output file with `test/golden/expected`.
- `test/report-html.browser.test.cjs` opens the golden `report.html` files in
  Playwright's Chromium; it is skipped when Playwright is not installed.

## Development and validation

Use Node.js 18+, Git, and npm/npx. No dependency installation is required for
the unit and golden tests: run `npm test` (or
`node --test copilot-usage-report.test.cjs test/golden.test.cjs`) and, for CLI
changes, `node copilot-usage-report.cjs --help`. The browser smoke test needs
`npm install` and `npx playwright install chromium`, then `npm run test:browser`.

Golden snapshots are the contract for existing behavior. A golden failure means
output changed: if the change is intended, run `npm run test:golden:update`,
review the diff under `test/golden/expected`, and explain it in the PR. Never
update snapshots to silence an unexplained difference. New scenarios belong in
`test/golden.test.cjs` with synthetic fixtures only. New report generation invokes pinned
`ccusage@20.1.3` through npx; it may access the network.

Follow the existing CommonJS, built-in Node module, and `node:test` patterns.
Keep changes scoped, add focused synthetic tests for changed behavior, and
update the README when CLI behavior or limitations change.

## Data safety

Never modify source session logs or commit real logs, reports, excerpts,
credentials, or personal session data. Use synthetic fixtures for tests. The
default `copilot-usage-*` output folders are generated private data; custom
output folders require the same care. AI review sends sampled evidence to an
external service and can consume credits: do not run it or ingest real logs for
development validation without explicit authorization. Preserve snapshot
baselines, report provenance, HTML escaping, and explicit error reporting.
