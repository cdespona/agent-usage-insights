'use strict';
// Codex adapter: rollouts live in $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl. The session
// ID is that relative path without ".jsonl", which is also the sessionId ccusage reports.
// Current logs carry token_usage_record and item_completed entries; older CLI logs only have
// event_msg/token_count and response_item function calls, which are used as a fallback.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clean, number, calendar, repositoryMatcher, snapshot } = require('../lib/common.cjs');

const SESSION_ID = /^(?:[A-Za-z0-9_-]+\/)*rollout-[A-Za-z0-9._-]+$/;
const INJECTED = /^\s*(<environment_context>|<user_instructions>|<user_shell_command>|# AGENTS\.md instructions)/;

function home(env = process.env) {
  return path.resolve(env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

const blocksText = content => Array.isArray(content) ?
  content.filter(block => typeof block?.text === 'string').map(block => block.text).join('\n') || null :
  typeof content === 'string' ? content : null;
const iso = ms => number(ms) ? new Date(ms).toISOString() : undefined;

function toolName(item) {
  if (item.type === 'CommandExecution') return 'exec_command';
  if (item.type === 'McpToolCall') return `mcp:${item.server || 'unknown'}/${item.tool || 'unknown'}`;
  if (item.type === 'FileChange') return 'apply_patch';
  if (item.type === 'Extension') return item.kind || 'extension';
  if (item.type === 'FunctionCallOutput') return item.name || 'function';
  return null;
}

function skillRead(command) {
  const text = Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : '';
  const match = text.match(/([^\s/'"]+)\/SKILL\.md\b/);
  return match ? match[1] : null;
}

function catalogFrom(state) {
  const names = [];
  let size = 0, found = false;
  for (const key of ['skills', 'host_skills', 'cloud_skills']) {
    const group = state?.[key];
    if (!group || typeof group.entries !== 'object') continue;
    for (const entry of Object.keys(group.entries)) {
      let location = entry;
      try { const parsed = JSON.parse(entry); if (Array.isArray(parsed)) location = parsed[parsed.length - 1]; } catch { /* plain key */ }
      const name = typeof location === 'string' ? path.basename(path.dirname(location)) : null;
      if (name && name !== '.') { names.push(name); found = true; }
    }
    if (number(group.usage?.characters)) size += group.usage.characters;
  }
  return found ? { names: [...new Set(names)], size } : null;
}

function normalize(session) {
  const records = { messages: [], tools: [], skills: [], autoSelections: [], catalog: null, usage: [] };
  const legacy = { messages: [], tools: [], skills: [], usage: [] };
  let model = null, hasItems = false, hasUsageRecords = false;
  session.events.forEach((event, index) => {
    const payload = event.payload || {};
    const timestamp = event.timestamp;
    if (event.type === 'turn_context' && typeof payload.model === 'string') model = payload.model;
    if (event.type === 'world_state' && !records.catalog) records.catalog = catalogFrom(payload.state);
    if (event.type === 'token_usage_record') {
      hasUsageRecords = true;
      const usage = payload.usage || {};
      records.usage.push({
        id: payload.response_id || `line-${index + 1}`, timestamp,
        model: typeof payload.model === 'string' ? payload.model : model,
        owner: session.id, dedupKey: `${session.id}:${payload.response_id || `line-${index + 1}`}`,
        inputTokens: usage.input_tokens, cacheWriteTokens: usage.cache_write_input_tokens, cacheReadTokens: usage.cached_input_tokens,
        toolTokenCount: undefined, recordedCost: null, components: null,
      });
    }
    if (event.type === 'event_msg' && payload.type === 'token_count') {
      const usage = payload.info?.last_token_usage;
      if (usage && [usage.input_tokens, usage.output_tokens].some(value => number(value) && value > 0)) {
        legacy.usage.push({
          id: `line-${index + 1}`, timestamp, model, owner: session.id, dedupKey: `${session.id}:line-${index + 1}`,
          inputTokens: usage.input_tokens, cacheWriteTokens: usage.cache_write_input_tokens, cacheReadTokens: usage.cached_input_tokens,
          toolTokenCount: undefined, recordedCost: null, components: null,
        });
      }
    }
    if (event.type === 'event_msg' && payload.type === 'item_completed' && payload.item) {
      const item = payload.item;
      if (['UserMessage', 'AgentMessage'].includes(item.type)) {
        hasItems = true;
        const text = blocksText(item.content);
        if (text !== null && !(item.type === 'UserMessage' && INJECTED.test(text))) {
          records.messages.push({ role: item.type === 'UserMessage' ? 'user' : 'assistant', text, timestamp });
        }
      }
      const name = toolName(item);
      if (name) {
        hasItems = true;
        const callId = item.id || `line-${index + 1}`;
        const success = item.status !== 'failed' && (item.exit_code === undefined || item.exit_code === null || item.exit_code === 0) && item.result?.isError !== true;
        records.tools.push({ phase: 'start', callId, name, timestamp: iso(payload.started_at_ms) || timestamp });
        records.tools.push({ phase: 'complete', callId, success, timestamp: iso(payload.completed_at_ms) || timestamp });
        const skill = item.type === 'CommandExecution' && skillRead(item.command);
        if (skill) records.skills.push({ name: skill, length: null, timestamp });
      }
    }
    // Fallback for older rollouts without item_completed entries.
    if (event.type === 'response_item' && payload.type === 'message' && ['user', 'assistant'].includes(payload.role)) {
      const text = blocksText(payload.content);
      if (text !== null && !(payload.role === 'user' && INJECTED.test(text))) legacy.messages.push({ role: payload.role, text, timestamp });
    }
    if (event.type === 'response_item' && ['function_call', 'custom_tool_call', 'local_shell_call'].includes(payload.type)) {
      legacy.tools.push({ phase: 'start', callId: payload.call_id, name: payload.name || payload.type, timestamp });
      const skill = skillRead(payload.arguments || payload.input || payload.action?.command);
      if (skill) legacy.skills.push({ name: skill, length: null, timestamp });
    }
    if (event.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(payload.type)) {
      let exitCode = null;
      if (typeof payload.output === 'string') {
        try { exitCode = JSON.parse(payload.output)?.metadata?.exit_code ?? null; } catch { /* plain text output */ }
      }
      legacy.tools.push({ phase: 'complete', callId: payload.call_id, success: exitCode === null || exitCode === 0, timestamp });
    }
  });
  if (!hasItems) Object.assign(records, { messages: legacy.messages, tools: legacy.tools, skills: legacy.skills });
  if (!hasUsageRecords) records.usage = legacy.usage;
  return records;
}

function rollouts(directory, prefix = '') {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return rollouts(path.join(directory, entry.name), relative);
    return entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name) ? [relative.slice(0, -6)] : [];
  });
}

function discover(root, filters, warnings, explicit) {
  const sessionsRoot = path.join(root, 'sessions');
  if (!fs.existsSync(sessionsRoot)) throw new Error(`No sessions directory at ${sessionsRoot}; set CODEX_HOME if needed.`);
  const date = calendar(filters.timezone);
  const matches = explicit ? null : repositoryMatcher(filters.repo);
  if (explicit && explicit.some(session => typeof session.id !== 'string' || !SESSION_ID.test(session.id))) {
    throw new Error('Invalid Codex session in selection manifest.');
  }
  const ids = explicit ? explicit.map(session => session.id) : rollouts(sessionsRoot).sort();
  const sessions = [];
  for (const id of ids) {
    const file = path.join(sessionsRoot, ...id.split('/')) + '.jsonl';
    if (!fs.existsSync(file)) {
      if (explicit) warnings.push(`No local transcript for selected session ${id}.`);
      continue;
    }
    const captured = snapshot(file, warnings);
    const meta = captured.events.find(event => event.type === 'session_meta')?.payload || {};
    if (!explicit) {
      const times = captured.events.filter(event => event.timestamp).map(event => Date.parse(event.timestamp));
      if (!times.length) { warnings.push(`Skipped ${id}: no timestamps.`); continue; }
      if (times.some(time => !number(time))) throw new Error(`Invalid event timestamp in ${file}.`);
      if (date(Math.max(...times)) < filters.since || date(Math.min(...times)) > filters.until) continue;
      const locations = [meta.cwd, ...captured.events.filter(event => event.type === 'turn_context').map(event => event.payload?.cwd)]
        .filter(location => typeof location === 'string' && location);
      if (!matches([...new Set(locations)])) continue;
    }
    const stored = explicit?.find(session => session.id === id);
    const session = { agent: 'codex', id, cwd: stored?.cwd || clean(meta.cwd || ''), ...captured, modified: fs.statSync(file).mtimeMs };
    session.records = normalize(session);
    session.name = stored?.name || clean(session.records.messages.find(message => message.role === 'user')?.text || path.basename(id));
    sessions.push(session);
  }
  return sessions.sort((a, b) => b.modified - a.modified);
}

function stage(staging, sessions, env) {
  for (const session of sessions) {
    const file = path.join(staging, 'sessions', ...session.id.split('/')) + '.jsonl';
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, session.content, { mode: 0o600 });
  }
  return { ...env, CODEX_HOME: staging };
}

// ccusage reports Codex in its own shape (costUSD, a models map without per-model cost).
// Convert it to the shape used for every other agent. Cost of a multi-model session cannot be
// split by model, so it is reported as "unknown" rather than apportioned.
function report(raw, kind) {
  const key = kind === 'sessions' ? 'sessions' : 'daily';
  if (!raw || !Array.isArray(raw[key])) throw new Error(`Unexpected ccusage codex ${key} report format.`);
  const row = source => {
    const models = Object.entries(source.models || {});
    const tokens = name => number(source[name]) ? source[name] : 0;
    const breakdown = (modelName, usage, cost) => ({
      modelName, inputTokens: usage.inputTokens || 0, outputTokens: usage.outputTokens || 0,
      cacheCreationTokens: usage.cacheCreationTokens || 0, cacheReadTokens: usage.cacheReadTokens || 0, cost,
    });
    const result = {
      inputTokens: tokens('inputTokens'), outputTokens: tokens('outputTokens'), cacheCreationTokens: tokens('cacheCreationTokens'),
      cacheReadTokens: tokens('cacheReadTokens'), reasoningOutputTokens: tokens('reasoningOutputTokens'),
      totalTokens: source.totalTokens, totalCost: source.costUSD, modelsUsed: models.map(([name]) => name),
      modelBreakdowns: models.length === 1 ? [breakdown(models[0][0], models[0][1], source.costUSD)] :
        [breakdown('unknown', { inputTokens: source.inputTokens, outputTokens: source.outputTokens, cacheCreationTokens: source.cacheCreationTokens, cacheReadTokens: source.cacheReadTokens }, source.costUSD)],
    };
    return result;
  };
  const rows = raw[key].map(source => kind === 'sessions' ?
    { sessionId: source.sessionId, lastActivity: source.lastActivity, ...row(source) } : { date: source.date, ...row(source) });
  const totals = raw.totals ? {
    inputTokens: raw.totals.inputTokens || 0, outputTokens: raw.totals.outputTokens || 0, cacheCreationTokens: raw.totals.cacheCreationTokens || 0,
    cacheReadTokens: raw.totals.cacheReadTokens || 0, reasoningOutputTokens: raw.totals.reasoningOutputTokens || 0,
    totalTokens: raw.totals.totalTokens || 0, totalCost: raw.totals.costUSD,
  } : { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, reasoningOutputTokens: 0, totalTokens: 0, totalCost: 0 };
  return { [key]: rows, totals };
}

module.exports = {
  id: 'codex', label: 'Codex', ccusageCommand: 'codex',
  home, discover, normalize, stage, report,
  transcripts: root => `rollout-*.jsonl files under ${root}/sessions/ (session IDs are paths relative to it)`,
  limits: 'Codex logs record tokens but no cost: its costs are ccusage token-price estimates, and a session that used several models reports its cost as "unknown" rather than splitting it. Codex does not log skill invocations; skill uses are counted only when a command read a SKILL.md file.',
};
