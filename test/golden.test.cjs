'use strict';
// Golden (black-box) tests: each scenario runs the CLI end to end and compares
// stdout, stderr, exit code and the whole output folder with test/golden/expected.
// Regenerate intentionally changed snapshots with UPDATE_GOLDEN=1 and review the diff.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FIXTURES, createSandbox, capture, compareGolden, sha256File } = require('./support/golden-harness.cjs');

const WINDOW = ['20261201', '20261210'];

function scenario(name, body) {
  test(`golden: ${name}`, () => {
    const sandbox = createSandbox();
    try { body(sandbox); } finally { sandbox.cleanup(); }
  });
}

function newReport(sandbox, output) {
  const result = sandbox.run([sandbox.repo, ...WINDOW, '--all', '--output', output]);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

scenario('copilot-new-report', sandbox => {
  const output = path.join(sandbox.tmp, 'report');
  const result = newReport(sandbox, output);
  compareGolden('copilot-new-report', capture(result, output, sandbox));

  // Hashes are normalized in the snapshot; check them against what ccusage actually received.
  const provenance = JSON.parse(fs.readFileSync(path.join(output, 'provenance.json'), 'utf8'));
  for (const run of sandbox.stagedRuns()) {
    assert.deepEqual(run.staged.map(item => item.id), ['alpha', 'beta']);
    for (const staged of run.staged) assert.equal(provenance.snapshots.find(item => item.id === staged.id).sha256, staged.sha256);
  }
  // Snapshotting must never modify the source logs.
  const source = path.join(sandbox.home, 'session-state', 'beta', 'events.jsonl');
  assert.match(fs.readFileSync(source, 'utf8'), /"content":"partial$/);
  assert.notEqual(sha256File(source), provenance.snapshots.find(item => item.id === 'beta').sha256);
});

scenario('explicit --agent copilot matches the default', sandbox => {
  const output = path.join(sandbox.tmp, 'report');
  const result = sandbox.run([sandbox.repo, ...WINDOW, '--agent', 'copilot', '--all', '--output', output]);
  assert.equal(result.status, 0, result.stderr);
  compareGolden('copilot-new-report', capture(result, output, sandbox));
});

scenario('copilot-from-insights', sandbox => {
  const previous = path.join(sandbox.tmp, 'previous');
  newReport(sandbox, previous);
  // Copy the insights into the sandbox: provenance records their absolute path.
  const insights = path.join(sandbox.tmp, 'insights.json');
  fs.copyFileSync(path.join(FIXTURES, 'insights.json'), insights);
  const output = path.join(sandbox.tmp, 'report');
  const result = sandbox.run(['--from', previous, '--insights', insights, '--output', output]);
  assert.equal(result.status, 0, result.stderr);
  compareGolden('copilot-from-insights', capture(result, output, sandbox));
});

scenario('copilot-ai-review', sandbox => {
  const previous = path.join(sandbox.tmp, 'previous');
  newReport(sandbox, previous);
  const output = path.join(sandbox.tmp, 'report');
  const result = sandbox.run(['--from', previous, '--ai-review', '--review-model', 'mock-model', '--max-review-credits', '1', '--output', output]);
  assert.equal(result.status, 0, result.stderr);
  compareGolden('copilot-ai-review', capture(result, output, sandbox));
});

scenario('copilot-no-matching-sessions', sandbox => {
  const output = path.join(sandbox.tmp, 'report');
  const result = sandbox.run([sandbox.repo, '20250101', '20250131', '--all', '--output', output]);
  assert.equal(result.status, 1);
  compareGolden('copilot-no-matching-sessions', capture(result, output, sandbox));
});

scenario('copilot-noninteractive-requires-all', sandbox => {
  const output = path.join(sandbox.tmp, 'report');
  const result = sandbox.run([sandbox.repo, ...WINDOW, '--output', output]);
  assert.equal(result.status, 1);
  compareGolden('copilot-noninteractive-requires-all', capture(result, output, sandbox));
});
