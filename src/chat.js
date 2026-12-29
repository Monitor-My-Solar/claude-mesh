'use strict';
/**
 * chat.js — read, answer and write to an agent's chat, for a signed-in person.
 *
 * Nothing here is ever saved or logged: prompts and pages live in memory and
 * go when they are answered or read. Two halves that never meet:
 *
 *   machines (mesh token)   say "this chat is asking this", wait for its answer,
 *                           and hand over pages they were asked for
 *   a person (their page)   sees, answers and writes. No token reaches these.
 */
const { randomBytes } = require('crypto');
const { atLeast } = require('./version.js');

const SINCE = [0, 15, 0];
const FRESH_MS = Number(process.env.MESH_CHAT_FRESH_MS || 75_000);     // a hook asks at least every 25s while its question is open
const JOB_MS = Number(process.env.MESH_CHAT_JOB_MS || 12_000);
const MAX_PROMPTS = 200, MAX_JOBS = 200, MAX_SAY = 8_000;
const fail = (status, error) => ({ status, error });

function createChat({ peers, onPrompt = () => {} }) {
  const prompts = new Map();      // id -> {id, name, session, tool, kind, input, ts, seen, answer, wake}
  const jobs = new Map();         // id -> {id, relay, kind, ..., lent, done}
  const idle = new Set();         // relays waiting for a job: {relay, wake}
  const byAddr = (a) => [...peers.values()].find((p) => !p.guest && `${p.group}/${p.name}`.toLowerCase() === String(a || '').toLowerCase());
  // A session id is only a machine's word, so it counts together with the machine.
  const bySession = (sid, relay) => [...peers.values()].find((p) => !p.guest && p.sessionId && p.sessionId === sid && (relay === undefined || p.relay === relay));
  const addr = (p) => `${p.group}/${p.name}`;
  // A question belongs to the agent that raised it. If its chat now goes by another name, it is dropped, and its hook asks again under the new one.
  const moved = (p) => { const q = bySession(p.session, p.relay); return q && addr(q) !== p.addr; };
  const prune = () => { for (const [id, p] of prompts) if (Date.now() - p.seen > FRESH_MS || moved(p)) { p.wake?.(); prompts.delete(id); } };
  // addr and cwd too: the phone shows them, and signs exactly what it was shown.
  const view = (p) => ({ id: p.id, addr: p.addr, cwd: p.cwd, tool: p.tool, kind: p.kind, input: p.input, ts: p.ts, answered: !!p.answer });
  const take = (relay) => { const out = []; for (const j of jobs.values()) if (j.relay === relay && !j.lent) { j.lent = true; const { done, lent, relay: _r, ...o } = j; out.push(o); } return out; };

  function job(p, kind, data) {
    if (!p) return Promise.resolve(fail(404, 'that agent is not online'));
    if (!atLeast(p.version, SINCE)) return Promise.resolve(fail(409, `${p.group} is on an older claude-mesh. Run claude-mesh update there to use its chats from here`));
    if (jobs.size >= MAX_JOBS) return Promise.resolve(fail(503, 'too many requests at once, try again'));
    return new Promise((resolve) => {
      const id = randomBytes(12).toString('hex');
      const end = (r) => { clearTimeout(t); jobs.delete(id); resolve(r); };
      const t = setTimeout(() => end(fail(504, `${p.group} did not answer`)), JOB_MS);
      jobs.set(id, { id, relay: String(p.relay).toLowerCase(), kind, session: p.sessionId, name: p.name, agent: p.kind || 'claude', ...data, done: end });
      for (const w of [...idle]) if (w.relay === String(p.relay).toLowerCase()) w.wake();
    });
  }

  /** What a person chose for each question, tidied; null unless every question has a proper answer. */
  const tidy = (p, given) => {
    const qs = p.input?.questions || [], picks = Array.isArray(given) ? given : [];
    const clean = qs.map((q, i) => { const x = picks[i] || {}, pick = [...new Set((Array.isArray(x.pick) ? x.pick : []).filter((n) => Number.isInteger(n) && n >= 0 && n < (q.options || []).length))], other = String(x.other || '').trim().slice(0, 2000);
      return (pick.length || other) && (q.multiSelect || pick.length + (other ? 1 : 0) === 1) ? { pick, other } : null; });
    return clean.length && !clean.includes(null) ? clean : null;
  };

  return {
    // ------------------------------------------------------------- machines
    prompt(d) {
      prune();
      if (!/^[0-9a-f]{32}$/.test(d.id)) return fail(400, 'bad id');
      if (!['question', 'allow', 'look'].includes(d.kind) || typeof d.tool !== 'string') return fail(400, 'bad prompt');
      const p = bySession(d.session, d.relay); if (!p) return fail(404, 'unknown session');
      if (prompts.size >= MAX_PROMPTS && !prompts.has(d.id)) return fail(503, 'too many');
      const had = prompts.get(d.id);
      if (!had) prompts.set(d.id, { id: d.id, session: d.session, relay: p.relay, addr: addr(p), cwd: String(p.cwd || ''), tool: d.tool.slice(0, 120), kind: d.kind, input: d.input, ts: Date.now(), seen: Date.now() });
      if (!had) onPrompt({ id: d.id, kind: d.kind, addr: addr(p) });
      return { ok: true };
    },
    /** Resolves with {answer}, {} (nothing yet, ask again) or a 404 (post it again). */
    poll(id, ms, onClose) {
      prune(); const p = prompts.get(id); if (!p) return Promise.resolve(fail(404, 'unknown prompt'));
      p.seen = Date.now(); if (p.answer) return Promise.resolve({ answer: p.answer });
      p.wake?.();
      return new Promise((resolve) => {
        const end = () => { clearTimeout(t); if (p.wake === end) p.wake = null; p.seen = Date.now(); resolve(p.answer ? { answer: p.answer } : {}); };
        const t = setTimeout(end, ms); p.wake = end; onClose(end);
      });
    },
    close(id) { const p = prompts.get(id); if (p) { p.wake?.(); prompts.delete(id); } return { ok: true }; },
    jobs(relay, ms, onClose) {
      relay = String(relay || '').toLowerCase(); const now = take(relay); if (now.length) return Promise.resolve(now);
      return new Promise((resolve) => {
        const w = { relay, wake: () => { clearTimeout(t); idle.delete(w); resolve(take(relay)); } }, t = setTimeout(w.wake, ms); idle.add(w);
        onClose(() => { clearTimeout(t); idle.delete(w); });      // gone: leave the job for its next call
      });
    },
    result(id, r) { const j = jobs.get(id); if (!j) return fail(404, 'nobody is waiting for that'); j.done(r && typeof r === 'object' ? r : fail(502, 'bad answer')); return { ok: true }; },

    // ------------------------------------------------------------- a person
    /** Which agents have a question open here, never what it says. */
    waiting() { prune(); return [...prompts.values()].filter((p) => !p.answer).map((p) => { const q = bySession(p.session, p.relay); return q && { addr: addr(q), kind: p.kind, ts: p.ts }; }).filter(Boolean); },
    prompts(a) { prune(); const p = byAddr(a); return p ? [...prompts.values()].filter((x) => x.session === p.sessionId && x.relay === p.relay).map(view) : []; },
    get(id) { prune(); return prompts.get(id); },
    tidy, online: (a) => !!byAddr(a),
    status(a) { return byAddr(a)?.status || ''; },
    page(a, { before, known } = {}) { return job(byAddr(a), 'page', { before: Number.isInteger(before) ? before : undefined, known: Number.isInteger(known) ? known : undefined }); },
    say(a, text, by) {
      text = String(text || '').trim(); if (!text) return Promise.resolve(fail(400, 'write something first'));
      if (text.length > MAX_SAY) return Promise.resolve(fail(413, `too long: at most ${MAX_SAY} characters`));
      return job(byAddr(a), 'say', { text, by });
    },
    /** One answer per prompt. `picks`: per question, {pick: [option numbers], other: text}. */
    answer(id, d) {
      prune(); const p = prompts.get(id); if (!p) return fail(410, 'that question is no longer open. It was answered at the terminal, or the agent moved on');
      if (p.answer) return fail(409, 'that was already answered');
      const note = String(d.note || '').trim().slice(0, 1000);
      if (d.decision === 'deny' && p.kind !== 'look') p.answer = { decision: 'deny', note };
      else if (d.decision === 'allow' && p.kind === 'allow') p.answer = { decision: 'allow' };
      else if (d.decision === 'answer' && p.kind === 'question') {
        const clean = tidy(p, d.picks); if (!clean) return fail(400, 'answer every question, with one choice unless it says you can pick several');
        p.answer = { decision: 'answer', picks: clean };
      } else return fail(400, 'this one can only be answered at the terminal');
      p.wake?.(); return { ok: true, tool: p.tool };
    },
  };
}
module.exports = { createChat, SINCE };
