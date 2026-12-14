'use strict';
// Black-box harness: runs the CLI as a child process against synthetic fixtures,
// with ccusage and the review agent replaced by deterministic mock executables.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'copilot-usage-report.cjs');
const FIXTURES = path.join(ROOT, 'test', 'golden', 'fixtures');
const EXPECTED = path.join(ROOT, 'test', 'golden', 'expected');
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const TIMEZONE = 'Europe/Madrid';
// Fixed modification times keep the newest-first session ordering stable.
const MTIMES = {
  'copilot-home/session-state/alpha/events.jsonl': '2026-12-03T10:05:00Z',
  'copilot-home/session-state/beta/events.jsonl': '2026-12-05T11:06:00Z',
  'copilot-home/session-state/gamma/events.jsonl': '2026-12-04T09:02:00Z',
  'copilot-home/session-state/delta/events.jsonl': '2026-11-20T09:02:00Z',
  'claude-home/projects/-workspace-billing-service/c0ffee00-0000-4000-8000-000000000001.jsonl': '2026-12-07T10:00:05Z',
  'codex-home/sessions/2026/12/08/rollout-2026-12-08T09-00-00-01a2b3c4-0000-7000-8000-000000000001.jsonl': '2026-12-09T11:00:35Z',
  'codex-home/sessions/2026/12/09/rollout-2026-12-09T15-30-00-01a2b3c4-0000-7000-8000-000000000002.jsonl': '2026-12-09T15:30:15Z',
};
const HOMES = { COPILOT_HOME: 'copilot-home', CLAUDE_CONFIG_DIR: 'claude-home', CODEX_HOME: 'codex-home' };

const MOCK_NPX = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const args = process.argv.slice(2);
const [, pkg, agent, command] = args;
const homes = { copilot: 'COPILOT_HOME', claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };
if (pkg !== 'ccusage@20.1.3' || !homes[agent]) { console.error('unexpected ccusage invocation: ' + args.join(' ')); process.exit(3); }
const root = process.env[homes[agent]];
const walk = (directory, prefix = '') => fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry =>
  entry.isDirectory() ? walk(path.join(directory, entry.name), prefix + entry.name + '/') : [prefix + entry.name]);
// Everything ccusage would read: the staged snapshot files, with hashes and line counts.
const staged = walk(root).map(file => {
  const content = fs.readFileSync(path.join(root, file));
  return { file, sha256: crypto.createHash('sha256').update(content).digest('hex'), lines: content.toString().split('\\n').filter(Boolean).length };
});
fs.appendFileSync(process.env.GOLDEN_STAGED_LOG, JSON.stringify({ agent, command, staged }) + '\\n');
console.error('mock ccusage: ' + args.join(' ') + ' (telemetry disabled: ' + (process.env.CCUSAGE_TELEMETRY_DISABLED === '1') + ')');
console.error('mock ccusage staged: ' + staged.map(item => item.file + ' (' + item.lines + ' lines)').join(', '));
process.stdout.write(fs.readFileSync(path.join(process.env.GOLDEN_CCUSAGE_DIR, agent, command + '.json')));
`;

const MOCK_COPILOT = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--output-format --available-tools --no-custom-instructions --disable-builtin-mcps --usage-output-file --sync-session --max-ai-credits');
  process.exit(0);
}
fs.writeFileSync('mock-review-arguments.json', JSON.stringify(args, null, 2) + '\\n');
fs.writeFileSync(args[args.indexOf('--usage-output-file') + 1], JSON.stringify({ aiCredits: 0.25, model: 'mock-model' }) + '\\n');
const reply = JSON.stringify({
  summary: 'Mock review: the billing refactor dominates cost.',
  limits: 'Mock review over sampled synthetic excerpts.',
  findings: [{ title: 'Late layering feedback', evidence: 'alpha asked to move responsibilities.', improvement: 'Agree on layers first.', sessions: ['alpha'] }],
  nextStep: 'Pilot a layering checklist.',
});
// Real models sometimes emit literal line breaks and tabs inside JSON strings.
const raw = 'dominates cost.' + String.fromCharCode(10) + String.fromCharCode(9) + 'Second line.';
const cited = reply.replace('"alpha"', JSON.stringify(process.env.GOLDEN_REVIEW_SESSION || 'alpha'));
const content = process.env.GOLDEN_REVIEW_MODE === 'raw-control-characters' ? cited.replace('dominates cost.', raw) : cited;
// Like the real CLI, text output is hard-wrapped at 100 columns even when piped,
// which splits words and session IDs; JSONL output is not wrapped.
if (args[args.indexOf('--output-format') + 1] !== 'json') {
  console.log(content.match(/.{1,100}/g).join(String.fromCharCode(10)));
  process.exit(0);
}
for (const event of [
  { type: 'assistant.turn_start', data: {} },
  { type: 'assistant.message_delta', data: { messageId: 'm1', deltaContent: content.slice(0, 20) } },
  { type: 'assistant.message', data: { messageId: 'm1', content, toolRequests: [] } },
  { type: 'assistant.turn_end', data: {} },
  { type: 'result', exitCode: 0, usage: { totalApiDurationMs: 1200 } },
]) console.log(JSON.stringify(event));
`;

const REVIEW_JSON = JSON.stringify({
  summary: 'Mock review: the billing refactor dominates cost.',
  limits: 'Mock review over sampled synthetic excerpts.',
  findings: [{ title: 'Late layering feedback', evidence: 'alpha asked to move responsibilities.', improvement: 'Agree on layers first.', sessions: ['alpha'] }],
  nextStep: 'Pilot a layering checklist.',
});

// Shared start of the Claude Code and Codex mocks: answer --help, then record how they were run.
const MOCK_REVIEW_PRELUDE = (flags) => `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log(${JSON.stringify(flags)}); process.exit(0); }
const prompt = args.find(arg => arg.startsWith('Analyze the following'));
fs.writeFileSync(process.env.GOLDEN_REVIEW_LOG, JSON.stringify({
  args: args.map(arg => arg === prompt ? '<prompt>' : arg), promptHeader: prompt.split('\\n')[0],
  cwdIsEmpty: fs.readdirSync(process.cwd()).length === 0,
}, null, 2) + '\\n');
const reviewJson = ${JSON.stringify(REVIEW_JSON)}.replace('"alpha"', JSON.stringify(process.env.GOLDEN_REVIEW_SESSION || 'alpha'));
`;

const MOCK_CLAUDE = MOCK_REVIEW_PRELUDE('--print --tools --output-format --strict-mcp-config --mcp-config --disable-slash-commands --no-session-persistence --max-budget-usd') + `
if (process.env.GOLDEN_REVIEW_MODE === 'error') { console.log(JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true })); process.exit(0); }
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reviewJson, total_cost_usd: 0.031, num_turns: 1, duration_ms: 4200,
  usage: { input_tokens: 9000, output_tokens: 400 }, modelUsage: { 'claude-sonnet-mock': { costUSD: 0.031 } } }));
`;

const MOCK_CODEX = MOCK_REVIEW_PRELUDE('--sandbox --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules --output-last-message --json --cd') + `
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], reviewJson);
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'mock' }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 8000, cached_input_tokens: 0, output_tokens: 350 } }));
`;

function writeExecutable(directory, name, code) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, name), code, { mode: 0o755 });
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

// Relative paths of every file below directory (no recursive readdir: Node 18.0 lacks it).
function walk(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(path.join(directory, entry.name), relative) : [relative];
  });
}

function copyFixtureHome(name, target, replacements) {
  const source = path.join(FIXTURES, name);
  for (const file of walk(source)) {
    const from = path.join(source, file), to = path.join(target, file);
    let text = fs.readFileSync(from, 'utf8');
    for (const [token, value] of Object.entries(replacements)) text = text.split(token).join(value);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  }
  for (const [file, time] of Object.entries(MTIMES)) {
    if (file.startsWith(`${name}/`)) fs.utimesSync(path.join(target, file.slice(name.length + 1)), new Date(time), new Date(time));
  }
}

// One sandbox per test: fixture homes for every agent, two Git repositories, mock binaries.
// `without` lists agent home variables whose logs are absent on this simulated machine.
function createSandbox({ without = [] } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'golden-')));
  const repo = path.join(tmp, 'workspace', 'billing-service');
  const outside = path.join(tmp, 'workspace', 'other-service');
  for (const directory of [repo, outside]) {
    fs.mkdirSync(path.join(directory, 'packages', 'api'), { recursive: true });
    git(['init', '-q', directory]);
  }
  const homes = {};
  for (const [variable, name] of Object.entries(HOMES)) {
    homes[variable] = path.join(tmp, name);
    if (!without.includes(variable)) copyFixtureHome(name, homes[variable], { __REPO__: repo, __OUTSIDE__: outside });
  }
  const home = homes.COPILOT_HOME;
  const bin = path.join(tmp, 'bin');
  writeExecutable(bin, 'npx', MOCK_NPX);
  writeExecutable(bin, 'copilot', MOCK_COPILOT);
  writeExecutable(bin, 'claude', MOCK_CLAUDE);
  writeExecutable(bin, 'codex', MOCK_CODEX);
  const stagedLog = path.join(tmp, 'staged.jsonl');
  const reviewLog = path.join(tmp, 'review.json');
  const run = (args, { cwd = tmp, env = {} } = {}) => {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd, encoding: 'utf8', input: '',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: tmp, TZ: TIMEZONE, LANG: 'C',
        ...homes, GOLDEN_CCUSAGE_DIR: path.join(FIXTURES, 'ccusage'), GOLDEN_STAGED_LOG: stagedLog, GOLDEN_REVIEW_LOG: reviewLog, ...env,
      },
    });
    if (result.error) throw result.error;
    return result;
  };
  const stagedRuns = () => fs.existsSync(stagedLog) ? fs.readFileSync(stagedLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const reviewRun = () => fs.existsSync(reviewLog) ? fs.readFileSync(reviewLog, 'utf8') : null;
  return { tmp, repo, home, run, stagedRuns, reviewRun, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// Replace values that legitimately vary between machines and runs.
function normalize(text, sandbox) {
  return text
    .split(sandbox.tmp).join('/__TMP__')
    .replace(/[^"\s]*\/usage-review-[A-Za-z0-9]{6}/g, '/__REVIEW_WORKDIR__')
    .replace(/("generatedAt": )"[^"]+"/g, '$1"__GENERATED_AT__"')
    .replace(/("nodeVersion": )"[^"]+"/g, '$1"__NODE_VERSION__"')
    .replace(/("sha256": )"[0-9a-f]{64}"/g, '$1"__SHA256__"');
}

function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return walk(directory).sort();
}

// Capture stdout, stderr, exit code and every output file as one golden snapshot.
function capture(result, output, sandbox) {
  const review = sandbox.reviewRun();
  const files = {
    ...(review === null ? {} : { '_review-cli.json': normalize(review, sandbox) }),
    '_exit-code.txt': `${result.status}\n`,
    '_stdout.txt': normalize(result.stdout, sandbox),
    '_stderr.txt': normalize(result.stderr, sandbox),
  };
  for (const file of listFiles(output)) files[`output/${file}`] = normalize(fs.readFileSync(path.join(output, file), 'utf8'), sandbox);
  return files;
}

function compareGolden(name, actual) {
  const directory = path.join(EXPECTED, name);
  // Snapshots must not depend on where the repository is checked out.
  for (const [file, content] of Object.entries(actual)) assert(!content.includes(ROOT), `${name}/${file} contains the checkout path ${ROOT}; pass sandbox paths instead.`);
  if (UPDATE) {
    fs.rmSync(directory, { recursive: true, force: true });
    for (const [file, content] of Object.entries(actual)) {
      fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      fs.writeFileSync(path.join(directory, file), content);
    }
    return;
  }
  const hint = `Run "UPDATE_GOLDEN=1 node --test test/golden.test.cjs" if the change to ${name} is intended, and review the diff.`;
  assert(fs.existsSync(directory), `Missing golden snapshot ${name}. ${hint}`);
  assert.deepEqual(Object.keys(actual).sort(), listFiles(directory), `Golden file list changed for ${name}. ${hint}`);
  for (const [file, content] of Object.entries(actual)) {
    assert.equal(content, fs.readFileSync(path.join(directory, file), 'utf8'), `Golden mismatch in ${name}/${file}. ${hint}`);
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

module.exports = { FIXTURES, EXPECTED, createSandbox, capture, compareGolden, sha256File };
