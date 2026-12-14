'use strict';
// GitHub Copilot CLI adapter: finds sessions under $COPILOT_HOME/session-state,
// and maps their events.jsonl records onto the agent-neutral session model.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clean, number, calendar, repositoryMatcher, snapshot } = require('../lib/common.cjs');

const dollars = nano => nano / 1e9 * 0.01;

function home(env = process.env) {
  return path.resolve(env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
}

function sessionName(directory, events, warnings) {
  const fallback = events.find(event => event.type === 'user.message' && typeof event.data?.content === 'string')?.data.content || path.basename(directory);
  const file = path.join(directory, 'workspace.yaml');
  if (!fs.existsSync(file)) return clean(fallback);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const index = lines.findIndex(line => /^name:/.test(line));
  if (index < 0) return clean(fallback);
  let name = lines[index].slice(5).trim();
  if (/^[|>]/.test(name)) {
    const body = [];
    for (let i = index + 1; i < lines.length && /^ /.test(lines[i]); i++) body.push(lines[i].trim());
    name = body.join(' ');
  } else if (name.startsWith('"')) {
    try { name = JSON.parse(name); } catch {
      warnings.push(`Could not decode display name in ${file}; using the first message.`);
      name = fallback;
    }
  } else if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replace(/''/g, "'");
  return clean(name || fallback);
}

// Maps raw Copilot events onto the neutral records the analysis consumes.
function normalize(session) {
  const records = { messages: [], tools: [], skills: [], autoSelections: [], catalog: null, usage: [] };
  for (const event of session.events) {
    const data = event.data || {};
    const timestamp = event.timestamp;
    if (['user.message', 'assistant.message'].includes(event.type) && typeof data.content === 'string') {
      records.messages.push({ role: event.type === 'user.message' ? 'user' : 'assistant', text: data.content, timestamp });
    }
    if (event.type === 'tool.execution_start') records.tools.push({ phase: 'start', callId: data.toolCallId, name: data.toolName || 'unknown', timestamp });
    if (event.type === 'tool.execution_complete') records.tools.push({ phase: 'complete', callId: data.toolCallId, success: data.success !== false, timestamp });
    if (event.type === 'session.auto_mode_resolved') records.autoSelections.push({ timestamp });
    if (['skill.invoked', 'skill.invoked_ref'].includes(event.type)) {
      records.skills.push({ name: data.name || 'unknown', length: typeof data.content === 'string' ? data.content.length : data.contentLength, timestamp });
    }
    // The first advertised catalog is contextual metadata and may precede the date window.
    const match = !records.catalog && typeof data.content === 'string' && data.content.match(/<available_skills>([\s\S]*?)<\/available_skills>/);
    if (match) records.catalog = { names: [...match[1].matchAll(/<skill>\s*<name>([^<]+)<\/name>/g)].map(result => result[1]), size: match[1].length };
    if (event.type === 'session.usage_record') {
      const usage = data.usage;
      const accounting = usage?.accounting;
      const hasAccountingIdentity = Boolean(accounting?.sourceSessionId && number(accounting.sequence) && accounting.sequence > 0);
      const nano = usage?.copilotUsage?.totalNanoAiu;
      const details = usage?.copilotUsage?.tokenDetails;
      records.usage.push({
        id: event.id, timestamp,
        model: usage && typeof usage.model === 'string' ? usage.model : null,
        owner: accounting?.sourceSessionId || session.id,
        dedupKey: hasAccountingIdentity ? `${accounting.sourceSessionId}:${accounting.sequence}` : event.id ? `${session.id}:${event.id}` : null,
        inputTokens: usage?.inputTokens, cacheWriteTokens: usage?.cacheWriteTokens, cacheReadTokens: usage?.cacheReadTokens, toolTokenCount: usage?.toolTokenCount,
        recordedCost: number(nano) ? dollars(nano) : null,
        components: Array.isArray(details) ? details.map(detail => ({
          name: detail.tokenType,
          cost: [detail.tokenCount, detail.costPerBatch, detail.batchSize].every(number) && detail.batchSize > 0 ?
            dollars(detail.tokenCount * detail.costPerBatch / detail.batchSize) : null,
        })) : null,
      });
    }
  }
  return records;
}

// Finds sessions for the repository and window, or rereads an explicit selection.
function discover(root, filters, warnings, explicit) {
  const stateRoot = path.join(root, 'session-state');
  if (!fs.existsSync(stateRoot)) throw new Error(`No session-state directory at ${stateRoot}; set COPILOT_HOME if needed.`);
  const date = calendar(filters.timezone);
  const matches = explicit ? null : repositoryMatcher(filters.repo);
  const entries = explicit ? explicit.map(session => ({ name: session.id })) :
    fs.readdirSync(stateRoot, { withFileTypes: true }).filter(entry => entry.isDirectory());
  const sessions = [];
  for (const entry of entries) {
    if (typeof entry.name !== 'string' || path.basename(entry.name) !== entry.name || ['.', '..'].includes(entry.name)) {
      throw new Error('Invalid session ID in selection manifest.');
    }
    const directory = path.join(stateRoot, entry.name);
    const file = path.join(directory, 'events.jsonl');
    if (!fs.existsSync(file)) {
      if (explicit) warnings.push(`No local transcript for selected session ${entry.name}.`);
      continue;
    }
    const captured = snapshot(file, warnings);
    const starts = captured.events.filter(event => event.type === 'session.start');
    const context = starts[0]?.data?.context || {};
    if (!explicit) {
      const times = captured.events.filter(event => event.timestamp).map(event => Date.parse(event.timestamp));
      if (!times.length) { warnings.push(`Skipped ${entry.name}: no timestamps.`); continue; }
      if (times.some(time => !number(time))) throw new Error(`Invalid event timestamp in ${file}.`);
      let first = Infinity, last = -Infinity;
      for (const time of times) { first = Math.min(first, time); last = Math.max(last, time); }
      if (date(last) < filters.since || date(first) > filters.until) continue;
      const locations = starts.flatMap(event => [event.data?.context?.cwd, event.data?.context?.gitRoot])
        .filter(location => typeof location === 'string' && location);
      if (!matches(locations)) continue;
    }
    const stored = explicit?.find(session => session.id === entry.name);
    const session = {
      agent: 'copilot', id: entry.name, name: stored?.name || sessionName(directory, captured.events, warnings),
      cwd: stored?.cwd || clean(context.cwd || ''), ...captured, modified: fs.statSync(file).mtimeMs,
    };
    session.records = normalize(session);
    sessions.push(session);
  }
  return sessions.sort((a, b) => b.modified - a.modified);
}

// Writes the selected snapshots in Copilot's layout so ccusage reads exactly them.
function stage(staging, sessions, env) {
  for (const session of sessions) {
    const directory = path.join(staging, 'session-state', session.id);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(directory, 'events.jsonl'), session.content, { mode: 0o600 });
  }
  const staged = { ...env, COPILOT_HOME: staging };
  delete staged.COPILOT_OTEL_FILE_EXPORTER_PATH;
  return staged;
}

module.exports = {
  id: 'copilot', label: 'Copilot', ccusageCommand: 'copilot',
  home, discover, normalize, stage,
  transcripts: root => `events.jsonl files under ${root}/session-state/`,
};
