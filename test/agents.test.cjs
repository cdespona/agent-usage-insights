'use strict';
// Contract tests every agent adapter must satisfy, plus Copilot normalization details.
const test = require('node:test');
const assert = require('node:assert/strict');
const { AGENTS, agent } = require('../agents/index.cjs');
const { parseArgs } = require('../copilot-usage-report.cjs');

test('every registered adapter exposes the full adapter interface', () => {
  for (const [id, adapter] of Object.entries(AGENTS)) {
    assert.equal(adapter.id, id);
    for (const key of ['label', 'ccusageCommand']) assert.equal(typeof adapter[key], 'string', `${id}.${key}`);
    for (const key of ['home', 'discover', 'normalize', 'stage', 'transcripts']) assert.equal(typeof adapter[key], 'function', `${id}.${key}`);
    const records = adapter.normalize({ id: 'empty', events: [] });
    assert.deepEqual(records, { messages: [], tools: [], skills: [], autoSelections: [], catalog: null, usage: [] });
  }
});

test('unknown agents are rejected and --agent cannot override a saved selection', () => {
  assert.throws(() => agent('nope'), /Unsupported agent nope/);
  assert.throws(() => parseArgs(['/repo', '20261201', '20261211', '--agent', 'nope']), /Unsupported agent/);
  assert.throws(() => parseArgs(['--from', '/report', '--agent', 'copilot']), /--from/);
  assert.equal(parseArgs(['/repo', '20261201', '20261211', '--agent', 'copilot']).agent, 'copilot');
});

test('Copilot records keep receipt identity, credits and invalid credit details', () => {
  const usage = (data, id = 'u') => ({ type: 'session.usage_record', id, timestamp: '2026-12-02T12:00:00Z', data: { usage: data } });
  const records = agent('copilot').normalize({ id: 's', events: [
    usage({ model: 'm', accounting: { sourceSessionId: 'child', sequence: 4 }, copilotUsage: { totalNanoAiu: 2e9,
      tokenDetails: [{ tokenType: 'input', tokenCount: 10, costPerBatch: 1e9, batchSize: 10 }, { tokenType: 'bad', tokenCount: 1, costPerBatch: 1, batchSize: 0 }] } }),
    usage({ model: 'm' }, 'plain'),
    usage({}, null),
  ] });
  assert.deepEqual(records.usage.map(row => [row.owner, row.dedupKey, row.model, row.recordedCost]),
    [['child', 'child:4', 'm', 0.02], ['s', 's:plain', 'm', null], ['s', null, null, null]]);
  assert.deepEqual(records.usage[0].components, [{ name: 'input', cost: 0.01 }, { name: 'bad', cost: null }]);
});

test('Copilot records keep only the first skill catalog, even before the window', () => {
  const message = (content, timestamp) => ({ type: 'user.message', timestamp, data: { content } });
  const catalog = names => `<available_skills>${names.map(name => `<skill><name>${name}</name></skill>`).join('')}</available_skills>`;
  const records = agent('copilot').normalize({ id: 's', events: [message(catalog(['a', 'b']), '2026-11-01T00:00:00Z'), message(catalog(['c']), '2026-12-02T00:00:00Z')] });
  assert.deepEqual(records.catalog.names, ['a', 'b']);
  assert.equal(records.messages.length, 2);
});

test('Claude Code records dedupe repeated response lines and skip injected and synthetic entries', () => {
  const line = (type, uuid, message, extra = {}) => ({ type, uuid, timestamp: '2026-12-02T12:00:00Z', message, ...extra });
  const usage = { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 };
  const records = agent('claude').normalize({ id: 's', events: [
    line('user', 'u1', { content: 'Real prompt' }),
    line('user', 'u2', { content: '<command-name>/clear</command-name>' }),
    line('user', 'u3', { content: 'meta' }, { isMeta: true }),
    line('assistant', 'a1', { id: 'm1', model: 'x', content: [{ type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'tdd' } }], usage }, { requestId: 'r1' }),
    line('assistant', 'a2', { id: 'm1', model: 'x', content: [{ type: 'text', text: 'done' }], usage }, { requestId: 'r1' }),
    line('assistant', 'a3', { id: 'm2', model: '<synthetic>', content: [], usage }),
    line('user', 'u4', { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true }] }),
  ], subagents: [{ name: 'agent-x.jsonl', events: [line('assistant', 's1', { id: 'm3', model: 'y', content: [], usage })] }] });
  assert.deepEqual(records.messages.map(message => message.text), ['Real prompt', 'done']);
  assert.deepEqual(records.usage.map(row => [row.dedupKey, row.owner, row.inputTokens]), [['m1:r1', 's', 8], ['m1:r1', 's', 8], ['m3:', 's/subagents/agent-x', 8]]);
  assert.deepEqual(records.tools.map(tool => [tool.phase, tool.success]), [['start', undefined], ['complete', false]]);
  assert.deepEqual(records.skills.map(skill => skill.name), ['tdd']);
});

test('Codex records prefer current items and fall back to legacy rollouts', () => {
  const e = (type, payload, timestamp = '2026-12-02T12:00:00.000Z') => ({ type, timestamp, payload });
  const current = agent('codex').normalize({ id: 'r', events: [
    e('turn_context', { model: 'm1' }),
    e('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'duplicate of the item below' }] }),
    e('event_msg', { type: 'item_completed', started_at_ms: Date.parse('2026-12-02T12:00:00Z'), completed_at_ms: Date.parse('2026-12-02T12:00:03Z'),
      item: { type: 'CommandExecution', id: 'c', command: ['cat', 'skills/tdd/SKILL.md'], exit_code: 2 } }),
    e('event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'hi' }] } }),
    e('token_usage_record', { model: null, response_id: 'x', usage: { input_tokens: 5, cached_input_tokens: 1 } }),
    e('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 1 } } }),
  ] });
  assert.deepEqual(current.messages.map(message => message.text), ['hi']);
  assert.deepEqual(current.tools.map(tool => [tool.phase, tool.name, tool.success, tool.timestamp]),
    [['start', 'exec_command', undefined, '2026-12-02T12:00:00.000Z'], ['complete', undefined, false, '2026-12-02T12:00:03.000Z']]);
  assert.deepEqual(current.skills.map(skill => skill.name), ['tdd']);
  assert.deepEqual(current.usage.map(row => [row.model, row.dedupKey, row.cacheReadTokens]), [['m1', 'r:x', 1]]);
  const legacy = agent('codex').normalize({ id: 'r', events: [
    e('turn_context', { model: 'm2' }),
    e('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] }),
    e('response_item', { type: 'function_call', name: 'shell', call_id: 'k' }),
    e('response_item', { type: 'function_call_output', call_id: 'k', output: '{"metadata":{"exit_code":0}}' }),
    e('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 1 } } }),
    e('event_msg', { type: 'token_count', info: null }),
  ] });
  assert.equal(legacy.messages.length, 0);
  assert.deepEqual(legacy.tools.map(tool => [tool.phase, tool.success]), [['start', undefined], ['complete', true]]);
  assert.deepEqual(legacy.usage.map(row => row.model), ['m2']);
});

test('Codex ccusage reports convert to the common shape without splitting multi-model cost', () => {
  const converted = agent('codex').report({
    sessions: [
      { sessionId: 'a', lastActivity: 't', inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 0, totalTokens: 6, costUSD: 0.5, models: { m: { inputTokens: 1, outputTokens: 2 } } },
      { sessionId: 'b', lastActivity: 't', inputTokens: 1, outputTokens: 1, totalTokens: 2, costUSD: 0.25, models: { m: {}, n: {} } },
    ],
    totals: { costUSD: 0.75, totalTokens: 8 },
  }, 'sessions');
  assert.deepEqual(converted.sessions.map(row => [row.totalCost, row.modelsUsed, row.modelBreakdowns.map(item => [item.modelName, item.cost])]),
    [[0.5, ['m'], [['m', 0.5]]], [0.25, ['m', 'n'], [['unknown', 0.25]]]]);
  assert.equal(converted.totals.totalCost, 0.75);
  assert.deepEqual(agent('codex').report({ daily: [], totals: null }, 'daily').totals.totalCost, 0);
  assert.throws(() => agent('codex').report({}, 'daily'), /Unexpected/);
});

test('explicit selections reject unsafe session identifiers for every agent', () => {
  const filters = { repo: '/repo', since: '20261201', until: '20261210', timezone: 'UTC' };
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-explicit-'));
  try {
    fs.mkdirSync(path.join(root, 'sessions')); fs.mkdirSync(path.join(root, 'projects')); fs.mkdirSync(path.join(root, 'session-state'));
    assert.throws(() => agent('codex').discover(root, filters, [], [{ id: '../escape' }]), /Invalid Codex/);
    assert.throws(() => agent('claude').discover(root, filters, [], [{ id: 'x', project: '../p' }]), /Invalid Claude/);
    assert.throws(() => agent('copilot').discover(root, filters, [], [{ id: '..' }]), /Invalid session/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('review agent options are validated before any work starts', () => {
  const base = ['/repo', '20261201', '20261211'];
  assert.throws(() => parseArgs([...base, '--review-agent', 'claude']), /require --ai-review/);
  assert.throws(() => parseArgs([...base, '--ai-review', '--review-agent', 'gemini']), /Unsupported review agent gemini/);
  assert.throws(() => parseArgs([...base, '--ai-review', '--review-agent', 'codex', '--max-review-credits', '1']), /no spending limit/);
  assert.equal(parseArgs([...base, '--ai-review', '--review-agent', 'claude', '--max-review-credits', '0.5'])['review-agent'], 'claude');
});

test('every review CLI keeps its tools and persistence switched off', () => {
  const { REVIEWERS } = require('../lib/reviewers.cjs');
  const files = { output: '/out', workdir: '/empty', usage: '/out/u.json', lastMessage: '/out/m.txt' };
  const args = id => REVIEWERS[id].args('PROMPT', {}, files);
  assert(args('copilot').includes('--available-tools') && args('copilot').includes('--deny-tool'));
  assert.deepEqual(args('claude').slice(args('claude').indexOf('--tools'), args('claude').indexOf('--tools') + 2), ['--tools', '']);
  assert(args('claude').includes('--no-session-persistence') && args('claude').includes('--strict-mcp-config'));
  assert.deepEqual(args('codex').slice(1, 3), ['--sandbox', 'read-only']);
  assert(['--ephemeral', '--ignore-user-config', '--ignore-rules'].every(flag => args('codex').includes(flag)));
  assert.equal(args('codex')[args('codex').indexOf('--cd') + 1], '/empty');
  assert.throws(() => REVIEWERS.claude.result('{"is_error":true,"subtype":"error_during_execution"}'), /error_during_execution/);
  assert.throws(() => REVIEWERS.claude.result('not json'), /not its JSON/);
});
