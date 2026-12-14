const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { analyze, calendar, parseArgs, snapshot, repositoryMatcher, validateReports, authoredInsights, reviewEvidence, parseReviewResponse, runAiReview, main } = require('./copilot-usage-report.cjs');
const { render } = require('./render-copilot-usage.cjs');

const filters = { repo: '/repo', since: '20261201', until: '20261211', timezone: 'Europe/Madrid' };
const event = (type, data, timestamp = '2026-12-02T12:00:00Z', id = type) => ({ type, data, timestamp, id });
const receipt = (model, sequence, nano = 1000000000) => event('session.usage_record', {
  usage: {
    model, accounting: { sourceSessionId: 's', sequence }, inputTokens: 100,
    ...(nano === null ? {} : { copilotUsage: { totalNanoAiu: nano } }),
  },
}, `2026-12-02T12:00:0${sequence}Z`, `usage-${sequence}`);
const report = { sessions: [{ sessionId: 's', totalCost: 0.02, totalTokens: 200 }], totals: { totalCost: 0.02 } };

test('arguments validate calendar dates, date order and import-mode conflicts', () => {
  assert.throws(() => parseArgs(['/repo', '20260230', '20261211']), /calendar/);
  assert.throws(() => parseArgs(['/repo', '20261212', '20261211']), /SINCE/);
  assert.throws(() => parseArgs(['--from', '/reports', '--all']), /cannot/);
  assert.throws(() => parseArgs(['--output']), /Missing/);
  assert.equal(parseArgs(['/repo', '20261201', '20261211', '--all']).all, true);
});

test('date boundaries follow report timezone rather than UTC', () => {
  const day = calendar(filters.timezone);
  assert.equal(day('2026-11-30T23:00:00Z'), '20261201');
  assert.equal(day('2026-12-11T23:00:00Z'), '20261212');
});

test('receipts deduplicate across snapshots and distinguish missing credits from zero', () => {
  const a = receipt('a', 1);
  const b = receipt('b', 2, null);
  const result = analyze([{ id: 's', events: [a, b] }, { id: 'copy', events: [a] }], report, filters, []);
  assert.equal(result.telemetry.metrics.records, 2);
  assert.equal(result.telemetry.metrics.creditRecords, 1);
  assert.equal(result.telemetry.metrics.recordedCost, 0.01);
  assert.equal(result.telemetry.switches.length, 1);
  assert.equal(result.telemetry.switches[0].cost, null);
});

test('pre-window model changes are not misclassified as in-window switches', () => {
  const before = receipt('a', 1);
  before.timestamp = '2026-11-30T12:00:00Z';
  const result = analyze([{ id: 's', events: [before, receipt('b', 2)] }], report, filters, []);
  assert.equal(result.telemetry.metrics.switchCount, 0);
});

test('embedded subagent credits are retained without inventing parent model switches', () => {
  const child = receipt('other-model', 1);
  child.data.usage.accounting.sourceSessionId = 'child';
  child.id = 'child-usage';
  const result = analyze([{ id: 's', events: [receipt('a', 1), child, receipt('a', 2)] }], report, filters, []);
  assert.equal(result.telemetry.metrics.records, 3);
  assert.equal(result.telemetry.metrics.recordedCost, 0.03);
  assert.equal(result.telemetry.metrics.switchCount, 0);
});

test('tool failures join starts by ID and overlapping durations are not treated as wall time', () => {
  const start = event('tool.execution_start', { toolCallId: 't', toolName: 'view' });
  const end = event('tool.execution_complete', { toolCallId: 't', success: false }, '2026-12-02T12:00:02Z');
  const result = analyze([{ id: 's', events: [start, end] }], report, filters, []);
  assert.equal(result.telemetry.tools[0].calls, 1);
  assert.equal(result.telemetry.tools[0].failed, 1);
  assert.equal(result.telemetry.tools[0].durationMs, 2000);
});

test('catalog detection includes pre-window metadata and missing skill body size stays unknown', () => {
  const catalog = event('system.message', { content: '<available_skills><skill><name>unused</name><description>x</description></skill></available_skills>' }, '2026-11-30T12:00:00Z');
  const invoked = event('skill.invoked_ref', { name: 'loaded' });
  const result = analyze([{ id: 's', events: [catalog, invoked] }], report, filters, []);
  assert.deepEqual(result.telemetry.skills.unused, ['unused']);
  assert.equal(result.telemetry.skills.loaded[0].bodyCharacters, null);
});

test('snapshots preserve cumulative baseline lines and explicitly warn about partial final writes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-snapshot-test-'));
  try {
    const file = path.join(tmp, 'events.jsonl');
    const baseline = JSON.stringify(event('session.shutdown', {}, '2026-11-30T12:00:00Z'));
    fs.writeFileSync(file, baseline + '\n{"type":');
    const warnings = [];
    const captured = snapshot(file, warnings);
    assert.equal(captured.events.length, 1);
    assert.equal(captured.content, baseline + '\n');
    assert.equal(warnings.length, 1);
    fs.writeFileSync(file, '{broken}\n' + baseline + '\n');
    assert.throws(() => snapshot(file, []), /line 1/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('different-path linked Git worktrees match; sibling repositories do not', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-worktree-test-'));
  const git = args => {
    const result = spawnSync('git', args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  try {
    const repo = path.join(tmp, 'repo'), worktree = path.join(tmp, 'elsewhere'), other = path.join(tmp, 'repo-other');
    fs.mkdirSync(repo); fs.mkdirSync(other);
    git(['init', '-q', repo]);
    git(['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'Fixture\n\nCo-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>']);
    git(['-C', repo, 'worktree', 'add', '-qb', 'fixture', worktree]);
    const matches = repositoryMatcher(repo);
    assert.equal(matches([worktree]), true);
    assert.equal(matches([other]), false);
    assert.equal(matches([path.join(repo, 'src')]), true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('report validation rejects inconsistent totals and insight references must match selection', () => {
  assert.throws(() => validateReports(report, { daily: [], totals: { totalCost: 1 } }), /disagree/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-insights-test-'));
  try {
    const file = path.join(tmp, 'insights.json');
    fs.writeFileSync(file, JSON.stringify({ summary: 'x', limits: 'x', nextStep: 'x', findings: [{ title: 'x', evidence: 'x', improvement: 'x', sessions: ['other'] }] }));
    assert.throws(() => authoredInsights(file, new Set(['s'])), /absent/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('renderer escapes embedded data instead of executing session text', () => {
  const html = render({ sessions: report, daily: { daily: [] }, selected: [{ id: 's', name: '</script><script>attack()</script>' }], filters, analysis: null });
  assert(!html.includes('</script><script>attack()'));
  assert(html.includes('\\u003c/script>'));
});

test('AI review options require explicit opt-in and cannot mix with imported prose', () => {
  assert.throws(() => parseArgs(['--from', '/reports', '--ai-review', '--insights', '/x.json']), /mutually/);
  assert.throws(() => parseArgs(['--from', '/reports', '--review-model', 'x']), /require/);
  assert.throws(() => parseArgs(['--from', '/reports', '--ai-review', '--max-review-credits', '0']), /positive/);
  assert.equal(parseArgs(['--from', '/reports', '--ai-review', '--max-review-credits', '2']).aiReview, true);
});

test('review evidence is bounded and omits fenced code and CLI @-attachment expansion', () => {
  const messages = Array.from({ length: 30 }, (_, i) => event('user.message', { content: `@/private/data ${'x'.repeat(2000)}\n\`\`\`secret\nPRIVATE_CODE\n\`\`\`` }, '2026-12-02T12:00:00Z', `u-${i}`));
  const selected = [{ id: 's', name: 'test', events: messages }];
  const analysis = analyze(selected, report, filters, []);
  const review = reviewEvidence(selected, { sessions: report }, filters, analysis);
  assert(Buffer.byteLength(review.serialized) <= 60000);
  assert(!review.serialized.includes('PRIVATE_CODE'));
  assert(!review.serialized.includes('@/private'));
  assert(review.evidence.sampling.omittedMessageRecords > 0);
});

test('AI prose with literal line breaks or tabs inside strings is accepted, structure stays strict', () => {
  const reply = '{"summary":"First line\nsecond\tline","limits":"Quoted \\"x\\" and \\\\ kept","findings":[],"nextStep":"n"}';
  const parsed = parseReviewResponse(reply, new Set());
  assert.equal(parsed.summary, 'First line\nsecond\tline');
  assert.equal(parsed.limits, 'Quoted "x" and \\ kept');
  assert.throws(() => parseReviewResponse('{"summary":"a",\n"limits":"b" "findings":[]}', new Set()), SyntaxError);
});

test('session IDs split by line wrapping are rejoined; other references still fail', () => {
  const id = '8b246e52-3ade-407a-a949-bc6a486467e4';
  const reply = JSON.stringify({ summary: 's', limits: 'l', nextStep: 'n', findings: [{ title: 't', evidence: 'e', improvement: 'i', sessions: ['8b' + '\n' + id.slice(2)] }] });
  assert.deepEqual(parseReviewResponse(reply, new Set([id])).findings[0].sessions, [id]);
  assert.throws(() => parseReviewResponse(reply.replace('8b', '9c'), new Set([id])), /absent/);
});

test('Copilot review text comes from the last assistant message in its JSONL output', () => {
  const { lastCopilotMessage } = require('./lib/reviewers.cjs');
  const events = [
    { type: 'assistant.message_delta', data: { messageId: 'a', deltaContent: 'partial' } },
    { type: 'assistant.message', data: { messageId: 'a', content: 'first' } },
    { type: 'tool.execution_start', data: {} },
    { type: 'assistant.message', data: { messageId: 'b', content: [{ text: '{"summary":' }, '"x"}'] } },
    { type: 'assistant.message', data: { messageId: 'c', content: '' } },
    { type: 'result', exitCode: 0 },
  ];
  assert.equal(lastCopilotMessage(events.map(event => JSON.stringify(event)).join('\n') + '\nnot json\n'), '{"summary":"x"}');
  assert.throws(() => lastCopilotMessage('{"summary":"plain text output"}\n'), /no assistant message/);
});

test('AI prose parsing is strict and checks cited sessions', () => {
  const insights = { summary: 'summary', limits: 'limits', nextStep: 'next', findings: [] };
  assert.equal(parseReviewResponse('```json\n' + JSON.stringify(insights) + '\n```', new Set(['s'])).summary, 'summary');
  assert.throws(() => parseReviewResponse('Here is the analysis: ' + JSON.stringify(insights), new Set()), SyntaxError);
  assert.throws(() => parseReviewResponse(JSON.stringify({ ...insights, findings: [{ title: 'x', evidence: 'x', improvement: 'x', sessions: ['unknown'] }] }), new Set(['s'])), /absent/);
});

function mockCopilot(tmp, mode = 'valid') {
  const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
  const code = `#!/usr/bin/env node
const fs=require('fs');
const args=process.argv.slice(2);
if(args.includes('--help')){
 console.log('--output-format --available-tools --no-custom-instructions --disable-builtin-mcps --usage-output-file --sync-session --max-ai-credits');process.exit(0);
}
fs.appendFileSync('review-attempts.txt','call\\n');
fs.writeFileSync('review-arguments.json',JSON.stringify(args));
if(${JSON.stringify(mode)}==='failure'){console.error('quota exhausted');process.exit(2);}
if(${JSON.stringify(mode)}==='invalid'){console.log('not JSON');process.exit(0);}
fs.writeFileSync(args[args.indexOf('--usage-output-file')+1],JSON.stringify({aiCredits:0.1}));
const reply=JSON.stringify({summary:'Model-authored review',limits:'Sampled evidence only',nextStep:'Review one slice',findings:[{title:'Test focus',evidence:'One session',improvement:'Clarify scope',sessions:['s']}]});
console.log(JSON.stringify({type:'assistant.message',data:{messageId:'m1',content:reply}}));
console.log(JSON.stringify({type:'result',exitCode:0}));
`;
  fs.writeFileSync(path.join(bin, 'copilot'), code, { mode: 0o700 });
  return bin;
}

test('automated review uses disabled tools and records valid prose and separate review usage', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-ai-test-'));
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = mockCopilot(tmp) + path.delimiter + originalPath;
    const selected = [{ id: 's', name: 'test', events: [receipt('a', 1)] }];
    const result = runAiReview({ 'review-model': 'chosen', 'max-review-credits': '2' }, selected, { sessions: report }, filters, analyze(selected, report, filters, []), tmp, []);
    assert.equal(result.insights.summary, 'Model-authored review');
    assert.equal(result.provenance.usageOutput.aiCredits, 0.1);
    const args = JSON.parse(fs.readFileSync(path.join(tmp, 'review-arguments.json')));
    assert.equal(args[args.indexOf('--available-tools') + 1], '--no-ask-user');
    assert(args.includes('--deny-tool') && args.includes('shell') && args.includes('write'));
    assert.equal(args[args.indexOf('--model') + 1], 'chosen');
    assert.equal(fs.readFileSync(path.join(tmp, 'review-attempts.txt'), 'utf8'), 'call\n');
  } finally { process.env.PATH = originalPath; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('failed or invalid AI responses stop without retry or prose fallback', () => {
  for (const mode of ['failure', 'invalid']) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-ai-failure-test-'));
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = mockCopilot(tmp, mode) + path.delimiter + originalPath;
      const selected = [{ id: 's', name: 'test', events: [] }];
      assert.throws(() => runAiReview({}, selected, { sessions: report }, filters, analyze(selected, report, filters, []), tmp, []));
      assert.equal(fs.readFileSync(path.join(tmp, 'review-attempts.txt'), 'utf8'), 'call\n');
      assert(!fs.existsSync(path.join(tmp, 'insights.json')));
    } finally { process.env.PATH = originalPath; fs.rmSync(tmp, { recursive: true, force: true }); }
  }
});

test('complete import-to-AI-to-HTML pipeline preserves measurements and provenance', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-ai-pipeline-test-'));
  const originalPath = process.env.PATH, originalHome = process.env.COPILOT_HOME;
  try {
    process.env.PATH = mockCopilot(tmp) + path.delimiter + originalPath;
    const home = path.join(tmp, 'home'), input = path.join(tmp, 'input'), output = path.join(tmp, 'output');
    fs.mkdirSync(input); fs.mkdirSync(path.join(home, 'session-state', 's'), { recursive: true });
    fs.writeFileSync(path.join(home, 'session-state', 's', 'events.jsonl'), JSON.stringify(receipt('a', 1)) + '\n');
    process.env.COPILOT_HOME = home;
    const row = { ...report.sessions[0], firstActivity: '2026-12-02T12:00:00Z', lastActivity: '2026-12-02T12:00:00Z', modelsUsed: ['a'], modelBreakdowns: [] };
    for (const [name, data] of [
      ['filters.json', filters], ['sessions.json', { ...report, sessions: [row] }],
      ['daily.json', { daily: [], totals: report.totals }], ['selected-sessions.json', [{ id: 's', name: 'test', cwd: '/repo' }]],
    ]) fs.writeFileSync(path.join(input, name), JSON.stringify(data));
    await main(['--from', input, '--ai-review', '--output', output]);
    const analysis = JSON.parse(fs.readFileSync(path.join(output, 'analysis.json')));
    const provenance = JSON.parse(fs.readFileSync(path.join(output, 'provenance.json')));
    assert.equal(analysis.summary, 'Model-authored review');
    assert.equal(analysis.telemetry.metrics.reportCost, 0.02);
    assert.equal(provenance.status, 'complete');
    assert.equal(provenance.aiReview.usageOutput.aiCredits, 0.1);
    assert(fs.readFileSync(path.join(output, 'report.html'), 'utf8').includes('Model-authored review'));
  } finally {
    process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.COPILOT_HOME; else process.env.COPILOT_HOME = originalHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
