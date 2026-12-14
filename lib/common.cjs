'use strict';
// Agent-independent helpers shared by the CLI and every agent adapter.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const clean = value => String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim();
const number = value => typeof value === 'number' && Number.isFinite(value);
const money = value => `$${value.toFixed(4)}`;

function calendar(timezone) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return timestamp => {
    const time = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
    if (!number(time)) throw new Error(`Invalid event timestamp ${timestamp}.`);
    const parts = format.formatToParts(time);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('');
  };
}

function canonical(directory) {
  const resolved = path.resolve(directory);
  return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
}

function within(directory, root) {
  const relative = path.relative(root, directory);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

// Matches session locations inside the repository or any linked worktree sharing its Git directory.
function repositoryMatcher(repo) {
  const cache = new Map();
  function common(directory) {
    if (!cache.has(directory)) {
      let result;
      if (fs.existsSync(directory)) {
        const command = spawnSync('git', ['-C', directory, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', timeout: 10000 });
        if (command.error) throw command.error;
        if (command.status === 0) result = canonical(path.resolve(directory, command.stdout.trim()));
      }
      cache.set(directory, result);
    }
    return cache.get(directory);
  }
  const rootGit = common(repo);
  return locations => locations.some(location => within(canonical(location), repo)) ||
    Boolean(rootGit && locations.some(location => common(canonical(location)) === rootGit));
}

// Reads a complete JSONL log once. A truncated final line (an active session) is
// dropped with a warning; any other malformed line is an error.
function snapshot(file, warnings) {
  const fd = fs.openSync(file, 'r');
  let buffer;
  try {
    const size = fs.fstatSync(fd).size;
    buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = fs.readSync(fd, buffer, offset, size - offset, offset);
      if (!read) throw new Error(`Session file changed while reading: ${file}. Close the session and retry.`);
      offset += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  let content = buffer.toString('utf8');
  const lines = content.split('\n');
  const events = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let event;
    try {
      event = JSON.parse(lines[i]);
    } catch {
      if (i === lines.length - 1 && !content.endsWith('\n')) {
        warnings.push(`Ignored incomplete final line in ${file}; an active session may have been writing it.`);
        content = content.slice(0, content.lastIndexOf('\n') + 1);
        break;
      }
      throw new Error(`Malformed JSON in ${file}, line ${i + 1}.`);
    }
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') throw new Error(`Invalid event in ${file}, line ${i + 1}.`);
    events.push(event);
  }
  return { content, events, hash: crypto.createHash('sha256').update(content).digest('hex') };
}

function writeJson(directory, name, data) {
  fs.writeFileSync(path.join(directory, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

module.exports = { clean, number, money, calendar, canonical, within, repositoryMatcher, snapshot, writeJson };
