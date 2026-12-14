# Agent guidance

## Project layout

- `copilot-usage-report.cjs` is the Node CLI, agent-neutral session analysis,
  import, and optional AI review orchestration.
- `agents/` holds one adapter per supported agent (`agents/index.cjs` documents
  the interface). An adapter finds and snapshots its sessions, stages them for
  ccusage, and maps raw events onto neutral records (messages, tools, skills,
  skill catalog, auto selections, usage receipts). The analysis reads only
  those records, so a new agent should not need changes to it.
- `lib/common.cjs` holds agent-independent helpers (dates, repository
  matching, JSONL snapshots, JSON output).
- `lib/reviewers.cjs` defines how each agent CLI is invoked for `--ai-review`
  with its tools and persistence switched off as far as that CLI allows.
- `render-copilot-usage.cjs` renders the self-contained HTML report.
- `copilot-usage-report.test.cjs` contains Node's built-in unit tests and
  synthetic fixtures. `README.md` documents the supported commands and limitations.
- `test/agents.test.cjs` checks the adapter contract for every registered agent.
- `test/golden.test.cjs` runs the CLI as a black box against the synthetic
  logs in `test/golden/fixtures/<agent>-home` (ccusage and the review CLIs replaced by
  mocks from `test/support/golden-harness.cjs`) and compares stdout, stderr,
  exit code and every output file with `test/golden/expected`. The mock serves
  `test/golden/fixtures/ccusage/<agent>/<command>.json`; for Claude Code and
  Codex these were produced by running the real pinned ccusage over the same
  fixture logs, so regenerate them that way if the fixture logs change.
- `test/report-html.browser.test.cjs` opens the golden `report.html` files in
  Playwright's Chromium; it is skipped when Playwright is not installed.

## Development and validation

Use Node.js 18+, Git, and npm/npx. No dependency installation is required for
the unit, adapter and golden tests: run `npm test` and, for CLI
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
