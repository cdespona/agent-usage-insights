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
const MTIMES = { alpha: '2026-12-03T10:05:00Z', beta: '2026-12-05T11:06:00Z', gamma: '2026-12-04T09:02:00Z', delta: '2026-11-20T09:02:00Z' };

const MOCK_NPX = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const args = process.argv.slice(2);
const [, pkg, agent, command] = args;
const root = path.join(process.env.COPILOT_HOME, 'session-state');
const staged = fs.readdirSync(root).sort().map(id => {
  const content = fs.readFileSync(path.join(root, id, 'events.jsonl'));
  return { id, sha256: crypto.createHash('sha256').update(content).digest('hex'), lines: content.toString().split('\\n').filter(Boolean).length };
});
fs.appendFileSync(process.env.GOLDEN_STAGED_LOG, JSON.stringify({ command, staged }) + '\\n');
console.error('mock ccusage: ' + args.join(' '));
console.error('mock ccusage staged: ' + staged.map(item => item.id + ' (' + item.lines + ' lines)').join(', '));
if (pkg !== 'ccusage@20.1.3' || agent !== 'copilot') { console.error('unexpected ccusage invocation'); process.exit(3); }
process.stdout.write(fs.readFileSync(path.join(process.env.GOLDEN_CCUSAGE_DIR, command + '.json')));
`;

const MOCK_COPILOT = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--available-tools --no-custom-instructions --disable-builtin-mcps --usage-output-file --sync-session --max-ai-credits');
  process.exit(0);
}
fs.writeFileSync('mock-review-arguments.json', JSON.stringify(args, null, 2) + '\\n');
fs.writeFileSync(args[args.indexOf('--usage-output-file') + 1], JSON.stringify({ aiCredits: 0.25, model: 'mock-model' }) + '\\n');
console.log(JSON.stringify({
  summary: 'Mock review: the billing refactor dominates cost.',
  limits: 'Mock review over sampled synthetic excerpts.',
  findings: [{ title: 'Late layering feedback', evidence: 'alpha asked to move responsibilities.', improvement: 'Agree on layers first.', sessions: ['alpha'] }],
  nextStep: 'Pilot a layering checklist.',
}));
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

function copyFixtureHome(target, replacements) {
  const source = path.join(FIXTURES, 'copilot-home');
  for (const file of walk(source)) {
    const from = path.join(source, file), to = path.join(target, file);
    let text = fs.readFileSync(from, 'utf8');
    for (const [token, value] of Object.entries(replacements)) text = text.split(token).join(value);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  }
  for (const [id, time] of Object.entries(MTIMES)) {
    const file = path.join(target, 'session-state', id, 'events.jsonl');
    fs.utimesSync(file, new Date(time), new Date(time));
  }
}

// One sandbox per test: fixture home, two Git repositories, mock binaries.
function createSandbox() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'golden-')));
  const repo = path.join(tmp, 'workspace', 'billing-service');
  const outside = path.join(tmp, 'workspace', 'other-service');
  for (const directory of [repo, outside]) {
    fs.mkdirSync(path.join(directory, 'packages', 'api'), { recursive: true });
    git(['init', '-q', directory]);
  }
  const home = path.join(tmp, 'copilot-home');
  copyFixtureHome(home, { __REPO__: repo, __OUTSIDE__: outside });
  const bin = path.join(tmp, 'bin');
  writeExecutable(bin, 'npx', MOCK_NPX);
  writeExecutable(bin, 'copilot', MOCK_COPILOT);
  const stagedLog = path.join(tmp, 'staged.jsonl');
  const run = (args, { cwd = tmp } = {}) => {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd, encoding: 'utf8', input: '',
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: tmp, TZ: TIMEZONE, LANG: 'C',
        COPILOT_HOME: home, GOLDEN_CCUSAGE_DIR: path.join(FIXTURES, 'ccusage-copilot'), GOLDEN_STAGED_LOG: stagedLog,
      },
    });
    if (result.error) throw result.error;
    return result;
  };
  const stagedRuns = () => fs.existsSync(stagedLog) ? fs.readFileSync(stagedLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { tmp, repo, home, run, stagedRuns, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// Replace values that legitimately vary between machines and runs.
function normalize(text, sandbox) {
  return text
    .split(sandbox.tmp).join('/__TMP__')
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
  const files = {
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
