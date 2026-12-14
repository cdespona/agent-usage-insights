'use strict';
// Claude Code adapter: transcripts live in $CLAUDE_CONFIG_DIR/projects/<project>/<session>.jsonl,
// with subagent transcripts under <project>/<session>/subagents/*.jsonl. ccusage attributes
// subagent usage to the parent session, so both are snapshotted and staged together.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { clean, number, calendar, repositoryMatcher, snapshot } = require('../lib/common.cjs');

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function home(env = process.env) {
  return path.resolve(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts = content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text);
  return parts.length ? parts.join('\n') : null;
}

// Harness-injected user lines (slash-command wrappers, reminders, interrupts) are not human prompts.
const injected = text => /^\s*<(command-|local-command-|system-reminder|user-prompt-submit-hook)/.test(text) || /^\[Request interrupted/.test(text);

function normalize(session) {
  const records = { messages: [], tools: [], skills: [], autoSelections: [], catalog: null, usage: [] };
  // Subagent calls are grouped under their own owner so they never read as parent model switches.
  const files = [{ events: session.events, main: true, owner: session.id },
    ...(session.subagents || []).map(sub => ({ events: sub.events, main: false, owner: `${session.id}/subagents/${sub.name.replace(/\.jsonl$/, '')}` }))];
  for (const { events, main, owner } of files) {
    for (const event of events) {
      const message = event.message || {};
      const timestamp = event.timestamp;
      const content = Array.isArray(message.content) ? message.content : [];
      if (event.type === 'user') {
        const text = textOf(message.content);
        if (main && !event.isMeta && text !== null && !injected(text)) records.messages.push({ role: 'user', text, timestamp });
        if (text !== null && !records.catalog) {
          const match = text.match(/<available_skills>([\s\S]*?)<\/available_skills>/);
          if (match) records.catalog = { names: [...match[1].matchAll(/<skill>\s*<name>([^<]+)<\/name>/g)].map(result => result[1]), size: match[1].length };
        }
        for (const block of content) {
          if (block?.type === 'tool_result') records.tools.push({ phase: 'complete', callId: block.tool_use_id, success: block.is_error !== true, timestamp });
        }
      }
      if (event.type === 'assistant') {
        const text = textOf(message.content);
        if (main && text !== null) records.messages.push({ role: 'assistant', text, timestamp });
        for (const block of content) {
          if (block?.type !== 'tool_use') continue;
          records.tools.push({ phase: 'start', callId: block.id, name: block.name || 'unknown', timestamp });
          const skill = block.name === 'Skill' && (block.input?.skill || block.input?.command);
          if (typeof skill === 'string') records.skills.push({ name: skill, length: null, timestamp });
        }
        // One API response is written as several lines (one per content block) repeating its usage.
        const usage = message.usage;
        if (usage && typeof message.model === 'string' && message.model !== '<synthetic>') {
          const input = [usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens].filter(number).reduce((sum, value) => sum + value, 0);
          records.usage.push({
            id: event.uuid, timestamp, model: message.model, owner,
            dedupKey: message.id ? `${message.id}:${event.requestId || ''}` : event.uuid ? `${session.id}:${event.uuid}` : null,
            inputTokens: input, cacheWriteTokens: usage.cache_creation_input_tokens, cacheReadTokens: usage.cache_read_input_tokens,
            toolTokenCount: undefined, recordedCost: null, components: null,
          });
        }
      }
    }
  }
  return records;
}

function title(events, fallback) {
  const summary = [...events].reverse().find(event => ['summary', 'custom-title', 'ai-title'].includes(event.type) &&
    typeof (event.summary || event.customTitle || event.aiTitle || event.title) === 'string');
  if (summary) return clean(summary.summary || summary.customTitle || summary.aiTitle || summary.title);
  const first = events.find(event => event.type === 'user' && !event.isMeta && textOf(event.message?.content) !== null && !injected(textOf(event.message.content)));
  return clean(first ? textOf(first.message.content) : fallback);
}

function sessionFiles(root) {
  const projects = path.join(root, 'projects');
  if (!fs.existsSync(projects)) throw new Error(`No projects directory at ${projects}; set CLAUDE_CONFIG_DIR if needed.`);
  const files = [];
  for (const project of fs.readdirSync(projects, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    for (const entry of fs.readdirSync(path.join(projects, project.name), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push({ project: project.name, id: entry.name.slice(0, -6) });
    }
  }
  return files.sort((a, b) => a.project.localeCompare(b.project) || a.id.localeCompare(b.id));
}

function capture(root, project, id, warnings) {
  const file = path.join(root, 'projects', project, `${id}.jsonl`);
  const main = snapshot(file, warnings);
  const directory = path.join(root, 'projects', project, id, 'subagents');
  const subagents = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => name.endsWith('.jsonl')).sort()
    .map(name => ({ name, ...snapshot(path.join(directory, name), warnings) })) : [];
  const hash = crypto.createHash('sha256');
  hash.update(main.content);
  for (const sub of subagents) hash.update(`\0${sub.name}\0${sub.content}`);
  return { file, ...main, hash: hash.digest('hex'), subagents };
}

function discover(root, filters, warnings, explicit) {
  const date = calendar(filters.timezone);
  const matches = explicit ? null : repositoryMatcher(filters.repo);
  let candidates;
  if (explicit) {
    for (const session of explicit) {
      if (typeof session.id !== 'string' || !SESSION_ID.test(session.id) || typeof session.project !== 'string' || path.basename(session.project) !== session.project) {
        throw new Error('Invalid Claude Code session in selection manifest.');
      }
    }
    candidates = explicit.map(session => ({ project: session.project, id: session.id }));
  } else candidates = sessionFiles(root);
  const sessions = [];
  for (const { project, id } of candidates) {
    if (!fs.existsSync(path.join(root, 'projects', project, `${id}.jsonl`))) {
      if (explicit) warnings.push(`No local transcript for selected session ${id}.`);
      continue;
    }
    const captured = capture(root, project, id, warnings);
    const all = [...captured.events, ...captured.subagents.flatMap(sub => sub.events)];
    const cwd = captured.events.find(event => typeof event.cwd === 'string' && event.cwd)?.cwd || '';
    if (!explicit) {
      const times = all.filter(event => event.timestamp).map(event => Date.parse(event.timestamp));
      if (!times.length) { warnings.push(`Skipped ${id}: no timestamps.`); continue; }
      if (times.some(time => !number(time))) throw new Error(`Invalid event timestamp in ${captured.file}.`);
      if (date(Math.max(...times)) < filters.since || date(Math.min(...times)) > filters.until) continue;
      const locations = [...new Set(captured.events.map(event => event.cwd).filter(location => typeof location === 'string' && location))];
      if (!matches(locations)) continue;
    }
    const stored = explicit?.find(session => session.id === id);
    const session = {
      agent: 'claude', id, project, name: stored?.name || title(captured.events, id), cwd: stored?.cwd || clean(cwd),
      content: captured.content, events: captured.events, subagents: captured.subagents, hash: captured.hash,
      eventCount: all.length, modified: fs.statSync(captured.file).mtimeMs,
    };
    session.records = normalize(session);
    sessions.push(session);
  }
  return sessions.sort((a, b) => b.modified - a.modified);
}

function stage(staging, sessions, env) {
  for (const session of sessions) {
    const directory = path.join(staging, 'projects', session.project);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(directory, `${session.id}.jsonl`), session.content, { mode: 0o600 });
    if (session.subagents.length) {
      const subdirectory = path.join(directory, session.id, 'subagents');
      fs.mkdirSync(subdirectory, { recursive: true, mode: 0o700 });
      for (const sub of session.subagents) fs.writeFileSync(path.join(subdirectory, sub.name), sub.content, { mode: 0o600 });
    }
  }
  return { ...env, CLAUDE_CONFIG_DIR: staging };
}

module.exports = {
  id: 'claude', label: 'Claude Code', ccusageCommand: 'claude',
  home, discover, normalize, stage,
  manifest: session => ({ project: session.project }),
  transcripts: root => `<session>.jsonl files (and <session>/subagents/) under ${root}/projects/`,
  limits: 'Claude Code logs record tokens but no cost: its costs are ccusage token-price estimates. Skill bodies are not logged, so their sizes are unknown.',
};
