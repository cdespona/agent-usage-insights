# Agent Usage Insights

A local reporting toolkit for coding-agent usage: **GitHub Copilot CLI**,
**Claude Code** and **Codex**. The Node CLI produces a self-contained HTML
report and structured measurements from selected local sessions of one agent,
or of all of them combined.

## Requirements and setup

Install Node.js 18 or newer, Git, and npm/npx. Clone this repository and keep
`copilot-usage-report.cjs` and `render-copilot-usage.cjs` together. There is no
installation step. For new reports, npx runs the pinned `ccusage@20.1.3` and
may download the package and model-pricing data.

## Generate a report

```sh
node copilot-usage-report.cjs "$HOME/code/my-project" 20260101 20260131
node copilot-usage-report.cjs "$HOME/code/my-project" 20260101 20260131 --agent claude
node copilot-usage-report.cjs "$HOME/code/my-project" 20260101 20260131 --agent all
```

Dates are inclusive, in the local timezone, and use `YYYYMMDD`. `--agent`
names whose logs to analyze: `copilot` (the default), `claude`, `codex`, or
`all`, which combines every agent with matching sessions into one report (an
agent with no logs on the machine is skipped with a note). It cannot be
combined with `--from`, which reuses the agents of the saved selection. Choose matching
sessions from the interactive picker, or add `--all` to select all matches
(required for noninteractive runs). The CLI matches session paths within the
repository and existing linked worktrees via Git's common directory. A deleted
worktree may not be identifiable unless a saved selection is reused. Set
`COPILOT_HOME`, `CLAUDE_CONFIG_DIR` or `CODEX_HOME` if logs are not under
`~/.copilot`, `~/.claude` or `~/.codex`.

| Agent | Logs read | Costs | Notes |
| --- | --- | --- | --- |
| Copilot | `session-state/<id>/events.jsonl` | Recorded credits, plus ccusage estimates | Tool, skill, catalog, auto-mode and credit-component data |
| Claude Code | `projects/<project>/<session>.jsonl` and its `subagents/` | ccusage token-price estimates | Subagent usage counts toward its parent session but not as model switches; skill body sizes are unknown |
| Codex | `sessions/YYYY/MM/DD/rollout-*.jsonl` | ccusage token-price estimates | A multi-model session's cost is reported as `unknown`; skill use is counted only when a command read a `SKILL.md` |

ccusage runs with `CCUSAGE_TELEMETRY_DISABLED=1`, so it sends no usage ping.

The CLI snapshots complete selected logs, including pre-window cumulative
baselines, and filters measurements by date. It does not modify source logs.
Temporary snapshots are removed after the run.

```sh
node copilot-usage-report.cjs --from "$HOME/reports/copilot-usage-example"
```

`--from` reuses a previous report's saved selection and usage JSON while reading
the selected local transcripts again. Missing transcripts produce warnings; the
old report can predate the current snapshots. It cannot be combined with
repository/date arguments or `--all`.

## Authored insights

Without supplied or AI-authored insights, findings are keyword-based review
signals, not a semantic analysis or proof of rework. To embed authored prose:

```sh
node copilot-usage-report.cjs --from "$HOME/reports/copilot-usage-example" --insights insights.json
```

The JSON must contain nonempty `summary`, `limits`, and `nextStep` strings and a
`findings` array. Each finding has string fields `title`, `evidence`, and
`improvement`, plus a `sessions` array of exact session IDs from `sessions.json`.
An empty findings array is valid. References are checked against the report;
measurements are regenerated rather than imported from the insights file.
The generated `review-request.txt` also describes this schema.

## Optional AI review

```sh
node copilot-usage-report.cjs --from "$HOME/reports/copilot-usage-example" --ai-review
# Optional review-only controls:
node copilot-usage-report.cjs --from "$HOME/reports/copilot-usage-example" --ai-review --review-agent claude --review-model sonnet --max-review-credits 0.5
```

`--review-agent copilot|claude|codex` picks the CLI that writes the review. By
default it is the analyzed agent, or Copilot for a combined report. The chosen
CLI must be installed, authenticated and new enough to support the flags below.
It uses that CLI's account and default model unless `--review-model` is given.
`--max-review-credits` takes a positive limit in that CLI's unit: Copilot AI
credits, or USD for Claude Code (`--max-budget-usd`). Codex has no spending
limit, so the option is rejected for it. These options require `--ai-review`,
which cannot be combined with `--insights`.

| Review agent | How it is restricted |
| --- | --- |
| Copilot | No available tools; read, write, shell, memory and URL tools denied; no custom instructions or built-in MCPs; session not synced |
| Claude Code | No built-in tools (`--tools ""`), no MCP servers, no slash commands or skills, session not persisted; runs in an empty temporary directory |
| Codex | Codex cannot disable its tools: it runs with a read-only sandbox in an empty temporary directory, without your `config.toml` (so without its MCP servers) or execpolicy rules, and is not persisted |

The review sends up to 60 KB of sampled dialogue excerpts and measurements to
the chosen agent's service, incurs AI credits, and may expose sensitive names or content to that
external service. It does not send full tool outputs, system prompts, or skill
bodies. The CLI validates returned JSON and session references. Review usage
is saved in `ai-review-usage.json` when the CLI reports it. Failures stop the
run without retries or a prose fallback. Real model inference has not been
validated for this toolkit; integration tests use mock CLIs.

## Outputs and privacy

By default, a new `copilot-usage-*` directory is created in the current directory;
`--output NEW_FOLDER` selects a different destination, which must not exist.
Open `report.html` locally: it has no external scripts or network requests.
The folder includes `sessions.json`, `daily.json`, `selected-sessions.json`,
`filters.json`, `analysis.json`, `provenance.json`, and `review-request.txt`.
Provenance records snapshot hashes and warnings. Optional prose adds
`insights.json` and `review-signals.json`; AI review also retains
`review-evidence.json`, `review-response.txt`, and review usage in
`ai-review-usage.json` when available. Review usage is separate from historical
session totals; missing review usage is warned about, not treated as zero.
Partial output is retained on failure and is not presented as a completed report.

Reports, paths, session names, and excerpts can contain sensitive information.
Review them before sharing and do not commit them. The default generated
directory is ignored by Git; custom output paths need separate protection.
Snapshots are local, but npx/pricing downloads and the optional AI review use
external services.

## Interpretation limits

Costs are recorded usage values or ccusage token-price estimates, not invoices
or necessarily extra charges. Tool completion records do not prove a command
succeeded, and overlapping tool durations or human waits are not engineering
hours. Model-switch boundary costs are not causal switch penalties. Advertised
but unused skills do not imply their full bodies were loaded; skill sizes are
characters rather than tokens, and exact per-skill or per-tool dollar
attribution is unavailable. Embedded subagent receipts can contribute costs
without their transcripts; unselected subagent transcripts and OTel exports are
excluded. Treat findings and authored prose as leads, not independently
verified outcomes.

## Development

```sh
npm test                      # unit tests and golden (black-box) tests, no install needed
npm run test:golden:update    # rewrite golden snapshots after an intended output change
npm install && npx playwright install chromium
npm run test:browser          # renders the golden report.html files in Chromium
node copilot-usage-report.cjs --help
```

The golden tests run the CLI end to end on synthetic session logs with ccusage
and the Copilot CLI replaced by deterministic mocks, then compare stdout,
stderr, exit code and every output file with `test/golden/expected`. Machine
specific values (temporary paths, timestamps, Node version, snapshot hashes) are
normalized; snapshot hashes are checked separately against what ccusage
received. The tests do not require real session logs or a paid review.
