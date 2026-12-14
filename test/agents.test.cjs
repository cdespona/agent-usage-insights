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
