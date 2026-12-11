# Agent guidance

## Project layout

- `copilot-usage-report.cjs` is the Node CLI, session analysis, import, and
  optional Copilot review orchestration.
- `render-copilot-usage.cjs` renders the self-contained HTML report.
- `copilot-usage-report.test.cjs` contains Node's built-in tests and synthetic
  fixtures. `README.md` documents the supported commands and limitations.

## Development and validation

Use Node.js 18+, Git, and npm/npx. No dependency installation is required for
the tests. Run `node --test copilot-usage-report.test.cjs` and, for CLI changes,
`node copilot-usage-report.cjs --help`. New report generation invokes pinned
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
