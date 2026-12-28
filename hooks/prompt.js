#!/usr/bin/env node
'use strict';
/**
 * PermissionRequest hook: lets the user answer this chat's open question from
 * the office as well as here. It runs beside the terminal's own dialog, and
 * whichever is answered first wins. Anything unexpected and it prints nothing,
 * which leaves the terminal exactly as it was.
 */
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

const quit = () => process.exit(0);
process.on('uncaughtException', quit); process.on('unhandledRejection', quit);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_INPUT = 100_000;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', main);

async function main() {
  const ask = JSON.parse(raw), conf = require('../src/config.js').load(), { SESSIONS } = require('../src/discover.js');
  if (!conf.token || conf.token.startsWith('mg_') || conf.chat === false || !ask.session_id || !ask.tool_name) return quit();

  // This chat's own status file says when a dialog is really open: many requests are settled without one.
  let file = '';
  const waiting = () => {
    try {
      if (!file) file = fs.readdirSync(SESSIONS).filter((f) => f.endsWith('.json')).map((f) => path.join(SESSIONS, f)).find((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).sessionId === ask.session_id; } catch { return false; } }) || '';
      const d = JSON.parse(fs.readFileSync(file, 'utf8')); process.kill(Number(d.pid), 0);
      return d.sessionId === ask.session_id && d.status === 'waiting';
    } catch { return false; }
  };
  const until = Date.now() + 20_000;
  while (!waiting()) { if (Date.now() > until) return quit(); await sleep(400); }

  const id = randomBytes(16).toString('hex'), input = ask.tool_input || {}, isQ = ask.tool_name === 'AskUserQuestion' && Array.isArray(input.questions);
  const whole = JSON.stringify(input).length <= MAX_INPUT;
  // Never offer to allow something that cannot be shown in full.
  const kind = !whole || ask.tool_name === 'ExitPlanMode' ? 'look' : isQ ? 'question' : 'allow';
  const shown = whole ? input : { cut: JSON.stringify(input).slice(0, 4000) };
  const call = async (p, d, ms) => { const r = await fetch(conf.registry + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(conf.headers || {}), 'X-Mesh-Token': conf.token }, body: JSON.stringify(d), signal: AbortSignal.timeout(ms) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  let over = false;
  const done = async () => { if (over) return; over = true; await call('/chat/close', { id }, 3000).catch(() => {}); quit(); };
  setInterval(() => { if (!waiting()) done(); }, 700);

  let posted = false;
  for (;;) {
    try {
      if (!posted) {
        const r = await call('/chat/prompt', { id, session: ask.session_id, tool: ask.tool_name, kind, input: shown }, 10_000);
        if (r.status === 200) posted = true; else { await sleep(r.status === 404 ? 15_000 : 5_000); continue; }
      }
      const r = await call('/chat/poll', { id }, 40_000);
      if (r.status === 404) posted = false;               // the registry restarted, or lost sight of us
      else if (r.status !== 200) await sleep(5000);
      else if (r.body.answer) {
        const out = decide(r.body.answer, input, kind);
        if (out && waiting() && !over) { over = true; process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: out } })); await call('/chat/close', { id }, 3000).catch(() => {}); }
        return done().then(quit);
      }
    } catch { await sleep(5000); }
  }
}

/** The decision, built only from what THIS chat asked: the network supplies option numbers, never what is run. */
function decide(a, input, kind) {
  if (a.decision === 'deny' && kind !== 'look') return { behavior: 'deny', message: `Denied by your user, from the mesh office.${a.note ? ` They said: ${a.note}` : ''}` };
  if (a.decision === 'allow' && kind === 'allow') return { behavior: 'allow', updatedInput: input };
  if (a.decision !== 'answer' || kind !== 'question') return null;
  const answers = {};
  for (const [i, q] of input.questions.entries()) {
    const x = a.picks?.[i], labels = (x?.pick || []).map((n) => q.options?.[n]?.label);
    if (!x || labels.some((l) => typeof l !== 'string') || !(labels.length || x.other)) return null;
    answers[q.question] = [...labels, ...(x.other ? [String(x.other)] : [])].join(', ');
  }
  return { behavior: 'allow', updatedInput: { ...input, answers } };
}
