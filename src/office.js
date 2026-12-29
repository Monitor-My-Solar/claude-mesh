'use strict';
/**
 * office.js — the live office view at /office/, for a signed-in person.
 *
 * Read-only: approvals and pins are decided on the registry's own pages
 * (/approve, /pin, /board), which the office opens in a window and which ask
 * for the password. Nothing here can change the mesh.
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'office');
const FILES = { '': ['index.html', 'text/html'], 'town.js': ['town.js', 'text/javascript'], 'library.js': ['library.js', 'text/javascript'],
                'art.js': ['art.js', 'text/javascript'], 'chat.js': ['chat.js', 'text/javascript'], 'town.css': ['town.css', 'text/css'] };
const TICK_MS = Number(process.env.MESH_OFFICE_TICK_MS || 1500);
const DOCS_MS = 10 * TICK_MS;
const FRESH_MS = 60_000;
const MAX_VIEWERS = 40;

/** src: {peers(), held(), pins(), queue(), activity(), roles(), docs()} -> plain lists; doc(name); signedIn(sid). */
function createOffice(src) {
  const viewers = new Map();          // res -> {sid, last, sent}
  let docs = [], docSeen = null, docsAt = 0, cursor = null, recent = [], beat = 0, timer = null;

  const write = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);

  function readDocs() {
    if (Date.now() - docsAt < DOCS_MS) return [];
    docsAt = Date.now();
    const list = src.docs(), seen = new Map(list.map((d) => [d.name, d.version]));
    const changed = docSeen ? list.filter((d) => docSeen.get(d.name) !== d.version) : [];
    docSeen = seen;
    docs = list.sort((a, b) => b.updatedAt - a.updatedAt)
      .map((d) => ({ name: d.name, title: d.title || '', by: d.updatedBy || '', ts: d.updatedAt, version: d.version }));
    return changed.map((d) => ({ id: `d${d.name}@${d.version}`, type: 'doc', from: d.updatedBy || '', to: '', doc: d.name, ts: d.updatedAt }));
  }

  // An open question is news at once; the status a machine reports can be 15 seconds old.
  const state = (asks = src.asks(), has = new Set(asks.map((a) => a.addr))) => ({
    online: true, error: '', feed: true, docs, queue: src.queue(),
    peers: src.peers().map((p) => ({ addr: `${p.group}/${p.name}`, name: p.name, group: p.group, kind: p.kind || 'claude', status: has.has(`${p.group}/${p.name}`) ? 'waiting' : p.status || '',
      named: !!p.named, role: p.role?.role || '', repo: p.role?.repo || '', cwd: p.guest ? '' : p.cwd || '', guest: !!p.guest, quiet: Date.now() - p.seen > 120_000 }))
      .sort((a, b) => a.addr.localeCompare(b.addr)),
    held: src.held().map((h) => ({ id: h.msg.id, from: h.msg.fromAddr || h.msg.from, to: h.toLabel, ts: h.msg.ts, ...(h.notice ? { notice: true } : h.self ? { self: true } : {}) })),
    asks,
    pins: src.pins().filter((p) => ['new', 'open', 'claimed', 'review'].includes(p.state))
      .map((p) => ({ id: p.id, title: p.title, state: p.state, to: p.to, holder: p.holder, high: !!p.high, ts: p.updated, by: p.by, ...(p.lead ? { lead: p.lead } : {}) })),
    roles: Object.fromEntries(src.roles().map((r) => [r.role, String(r.owns || '').slice(0, 400)])),
    areas: src.roles().filter((r) => r.repo).map((r) => ({ role: r.role, repo: r.repo, group: r.group || '' })),
  });

  /** Everything new since the last tick, for history and (if fresh) for acting out. */
  function events() {
    const now = Date.now(), all = src.activity(), first = cursor === null;
    const list = all.filter((e) => e.seq > (cursor || 0)).slice(-60)
      .map((e) => ({ id: `m${e.seq}`, type: e.type, from: e.from, to: e.to, reply: !!e.re, ts: e.ts }));
    if (all.length) cursor = all[all.length - 1].seq; else if (first) cursor = 0;
    const out = [...list, ...readDocs()].map((e) => ({ ...e, fresh: !first && now - e.ts < FRESH_MS }));
    recent = [...recent, ...out].slice(-60);
    return out;
  }

  function tick() {
    const add = events(), s = JSON.stringify(state());
    const ping = ++beat % Math.ceil(20_000 / TICK_MS) === 0;
    for (const [res, v] of viewers) {
      // Signing out, or an expired session, ends the stream too.
      if (!src.signedIn(v.sid)) { viewers.delete(res); res.end(); continue; }
      if (res.writableLength > 4_000_000) { viewers.delete(res); res.destroy(); continue; }   // a stuck browser must not fill memory
      if (s !== v.sent) { v.sent = s; res.write(`event: state\ndata: ${s}\n\n`); }
      if (add.length) write(res, 'events', add);
      if (ping) res.write(': still here\n\n');
    }
    if (!viewers.size) { clearInterval(timer); timer = null; }
  }
  const safeTick = () => { try { tick(); } catch (e) { console.error(`office: ${e.message}`); } };

  /** Serve one signed-in GET under /office/. */
  function handle(req, res, rest, query, sid) {
    const json = (code, o) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(o));
    };
    if (rest === 'me') return json(200, { ok: true });
    if (rest === 'doc') {
      let r; try { r = src.doc(query.get('name') || ''); } catch (e) { r = { status: 500, error: e.message }; }
      return r.error ? json(r.status || 404, { error: `Couldn’t open it: ${r.error}` }) : json(200, { body: r.body });
    }
    if (rest === 'live') {
      if (viewers.size >= MAX_VIEWERS) return json(503, { error: 'too many open offices' });
      // X-Accel-Buffering: the proxy in front must pass events on as they come.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const v = { sid, sent: '' };
      req.on('close', () => viewers.delete(res));
      res.on('error', () => viewers.delete(res));
      safeTick();                     // others get what is new; this one gets it as history
      write(res, 'events', recent.map((e) => ({ ...e, fresh: false })));
      viewers.set(res, v);
      safeTick();
      if (!timer) { timer = setInterval(safeTick, TICK_MS); timer.unref(); }
      return undefined;
    }
    const f = Object.hasOwn(FILES, rest) ? FILES[rest] : null;
    if (!f) return json(404, { error: 'not found' });
    let body; try { body = fs.readFileSync(path.join(DIR, f[0])); } catch { return json(500, { error: 'the office files are missing from this install' }); }
    res.writeHead(200, { 'Content-Type': `${f[1]}; charset=utf-8`, 'Content-Length': body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'self'" });
    return res.end(body);
  }
  return { handle, state };
}

module.exports = { createOffice };
