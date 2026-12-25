#!/usr/bin/env node
'use strict';
/**
 * Mid-session hook (after a tool call, or with a new prompt): mention work on
 * the pin board this session could take. The relay keeps the list in a local
 * file, so this makes no network call, and the installed command does not even
 * start node while the file is absent, which is whenever there is nothing for
 * anyone on this machine. Each pin is mentioned once per session.
 */
const fs = require('fs');
const path = require('path');
const { DIR } = require('../src/config.js');

const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } };
let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let d = {}; try { d = JSON.parse(raw || '{}'); } catch {}
  const board = read('pins.json'), sid = String(d.session_id || '');
  if (!sid || d.agent_id || !board || Date.now() - board.at > 5 * 60_000) return;      // a subagent has its own job
  const seen = read('pin-seen.json') || {}, mine = seen[sid]?.pins || {};
  const fresh = (board.sessions?.[sid] || []).filter((p) => mine[p.id] !== p.at).slice(0, 5);
  if (!fresh.length) return;
  for (const p of fresh) mine[p.id] = p.at;
  seen[sid] = { at: Date.now(), pins: mine };
  for (const [k, v] of Object.entries(seen)) if (Date.now() - v.at > 7 * 86_400_000) delete seen[k];
  try {
    const f = path.join(DIR, 'pin-seen.json'), tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(seen), { mode: 0o600 }); fs.renameSync(tmp, f);
  } catch { return; }                                    // never repeat ourselves on every tool call
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: d.hook_event_name || 'PostToolUse', additionalContext: [
    'Mesh pin board: there is work this session could take.',
    ...fresh.map((p) => `  ${p.id}${p.high ? ' (high priority)' : ''}: "${p.title}", written by ${p.user ? `your user, ${p.by}` : `agent ${p.by}`}`),
    'Finish what you are doing first; this does not change your current task. When you are free, take one with',
    '`claude-mesh pin claim <id>`, which prints the details. The first agent to claim it gets it.',
  ].join('\n') } }));
});
