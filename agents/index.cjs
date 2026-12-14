'use strict';
// Registry of supported agents. Each adapter exposes:
//   id, label, ccusageCommand             identity and the ccusage subcommand that prices its logs
//   home(env)                             default log root, honoring the agent's environment variable
//   discover(root, filters, warnings, explicit?)
//                                         snapshot matching sessions: { agent, id, name, cwd, content,
//                                         events, hash, modified, records }, newest first
//   normalize(session)                    raw events -> neutral records (see analyze in the CLI)
//   stage(staging, sessions, env)         lay snapshots out for ccusage; returns its environment
//   transcripts(root)                     where a human reviewer finds the selected transcripts
//   manifest(session)?                    extra fields needed to find the session again (--from)
//   report(raw, 'sessions'|'daily')?      convert ccusage JSON to the common report shape
//   limits?                               agent-specific caveats appended to the analysis limits
const copilot = require('./copilot.cjs');
const claude = require('./claude.cjs');
const codex = require('./codex.cjs');

const AGENTS = { copilot, claude, codex };

function agent(id) {
  if (!Object.prototype.hasOwnProperty.call(AGENTS, id)) {
    throw new Error(`Unsupported agent ${id}. Choose one of: ${Object.keys(AGENTS).join(', ')}, all.`);
  }
  return AGENTS[id];
}

module.exports = { AGENTS, agent };
