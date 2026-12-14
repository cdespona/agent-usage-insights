'use strict';
// Agent CLIs that can write the optional AI review. Each one runs a single non-interactive
// prompt with as little capability as that CLI allows, and returns the raw reply text plus
// whatever usage the CLI reports. The CLI checks parsing and session references afterwards.
//   command, label, unit            executable, display name, what --max-review-credits limits
//   required(options)               flags that must appear in `<command> <helpArgs>` output
//   args(prompt, options, files)    argument list; files = { usage, lastMessage, workdir }
//   result(stdout, files)           { text, usage } or throws; usage null when not reported
const fs = require('node:fs');

// Copilot's text output is hard-wrapped at the terminal width even when piped, which splits
// words and session IDs across lines. JSONL output carries the message content unwrapped.
function lastCopilotMessage(stdout) {
  let content = null;
  for (const line of stdout.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type !== 'assistant.message') continue;
    const value = event.data?.content;
    const text = typeof value === 'string' ? value : Array.isArray(value) ?
      value.map(part => typeof part === 'string' ? part : part?.text || '').join('') : null;
    if (text && text.trim()) content = text;
  }
  if (content === null) throw new Error('Copilot CLI returned no assistant message in its JSONL output; no prose fallback is used.');
  return content;
}

const copilot = {
  id: 'copilot', command: 'copilot', label: 'Copilot CLI', helpArgs: ['--help'], unit: 'AI credits',
  required: options => ['--output-format', '--available-tools', '--no-custom-instructions', '--disable-builtin-mcps', '--usage-output-file', '--sync-session',
    ...(options['max-review-credits'] ? ['--max-ai-credits'] : [])],
  args: (prompt, options, files) => [
    '-p', prompt, '--silent', '--stream', 'off', '--output-format', 'json',
    '--available-tools', '--no-ask-user', '--no-custom-instructions', '--disable-builtin-mcps',
    '--deny-tool', 'read', 'write', 'shell', 'memory', 'url',
    '--sync-session=off', '--usage-output-file', files.usage,
    ...(options['review-model'] ? ['--model', options['review-model']] : []),
    ...(options['max-review-credits'] ? ['--max-ai-credits', options['max-review-credits']] : []),
  ],
  result: (stdout, files) => ({ text: lastCopilotMessage(stdout), usage: fs.existsSync(files.usage) ? JSON.parse(fs.readFileSync(files.usage, 'utf8')) : null }),
  cwd: files => files.output,
};

// Claude Code: no built-in tools, no MCP servers, no slash commands or skills, nothing persisted.
const claude = {
  id: 'claude', command: 'claude', label: 'Claude Code CLI', helpArgs: ['--help'], unit: 'USD (--max-budget-usd)',
  required: options => ['--print', '--tools', '--output-format', '--strict-mcp-config', '--mcp-config', '--disable-slash-commands', '--no-session-persistence',
    ...(options['max-review-credits'] ? ['--max-budget-usd'] : [])],
  args: (prompt, options) => [
    '--print', prompt, '--output-format', 'json', '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-session-persistence',
    ...(options['review-model'] ? ['--model', options['review-model']] : []),
    ...(options['max-review-credits'] ? ['--max-budget-usd', options['max-review-credits']] : []),
  ],
  result: stdout => {
    let reply;
    try { reply = JSON.parse(stdout); } catch { throw new Error('Claude Code returned output that is not its JSON result.'); }
    if (reply.is_error || typeof reply.result !== 'string') throw new Error(`Claude Code review failed (${reply.subtype || 'no result'}); no prose fallback is used.`);
    const { total_cost_usd: totalCostUsd, usage, modelUsage, num_turns: turns, duration_ms: durationMs } = reply;
    return { text: reply.result, usage: { totalCostUsd, usage, modelUsage, turns, durationMs } };
  },
  cwd: files => files.workdir,
};

// Codex cannot switch its tools off, so it runs read-only in an empty directory, without the
// user's config.toml (and so without its MCP servers) or execpolicy rules, and is not persisted.
const codex = {
  id: 'codex', command: 'codex', label: 'Codex CLI', helpArgs: ['exec', '--help'], unit: null,
  required: () => ['--sandbox', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--output-last-message', '--json', '--cd'],
  args: (prompt, options, files) => [
    'exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
    '--cd', files.workdir, '--json', '--output-last-message', files.lastMessage,
    ...(options['review-model'] ? ['--model', options['review-model']] : []),
    prompt,
  ],
  result: (stdout, files) => {
    if (!fs.existsSync(files.lastMessage)) throw new Error('Codex wrote no final message; no prose fallback is used.');
    const usage = [];
    for (const line of stdout.split('\n')) {
      try { const event = JSON.parse(line); if (event?.type === 'turn.completed' && event.usage) usage.push(event.usage); } catch { /* not an event */ }
    }
    return { text: fs.readFileSync(files.lastMessage, 'utf8'), usage: usage.length ? { turns: usage } : null };
  },
  cwd: files => files.workdir,
};

const REVIEWERS = { copilot, claude, codex };

function reviewer(id) {
  if (!Object.prototype.hasOwnProperty.call(REVIEWERS, id)) throw new Error(`Unsupported review agent ${id}. Choose one of: ${Object.keys(REVIEWERS).join(', ')}.`);
  return REVIEWERS[id];
}

module.exports = { REVIEWERS, reviewer, lastCopilotMessage };
