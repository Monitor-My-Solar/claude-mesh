'use strict';
/**
 * app.js — the phone app's own entrance, on its own port.
 *
 * The only part of the mesh meant to be reached from outside. It knows five
 * things and nothing else: no dashboard, no login, no machine token, no guest
 * keys, no docs or files. Every request is encrypted with a paired phone's
 * secret; anything that makes an agent act also needs a Face ID signature.
 *
 * It has two doors. The home one can pair a phone. The outside one, which a
 * tunnel points at, cannot: pairing is not there at all, so nothing a carrier
 * does to a request can turn it into one.
 */
const MAX_BODY = 64_000;

function createApp({ devices, chat, home, pin, log = console.log }) {
  const misses = new Map();          // address -> [times]: wrong pairing codes
  const from = (req) => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  const recent = (ip) => { const t = (misses.get(ip) || []).filter((x) => Date.now() - x < 10 * 60_000); if (t.length) misses.set(ip, t); else misses.delete(ip); return t.length; };
  const miss = (ip) => { if (misses.size > 5000) misses.clear(); misses.set(ip, [...(misses.get(ip) || []), Date.now()].slice(-50)); };
  /** What the phone shows and what it signs are the same string, so there is nothing to reformat. */
  const shown = (p) => ({ id: p.id, kind: p.kind, ts: p.ts, answered: p.answered, shown: JSON.stringify({ tool: p.tool, input: p.input, agent: p.addr, cwd: p.cwd }) });

  const OPS = {
    home: () => home(),
    pin: (d) => pin(String(d.id || '')) || { status: 404, error: 'no such pin' },
    async chat(d, dev) {
      const r = await chat.page(d.agent, { before: d.before, known: d.known }); if (r.error) return r;
      return { ...r, status: chat.status(d.agent), prompts: chat.prompts(d.agent).map(shown) };
    },
    /** Step 1 of acting: say what is wanted, get the bytes to sign. */
    prepare(d, dev) {
      if (d.action === 'say') { if (!chat.online(d.agent)) return { status: 404, error: 'that agent is not online' }; const t = String(d.text || '').trim(); return t && t.length <= 8000 && typeof d.agent === 'string' && d.agent.length < 200 && !/[\n\r]/.test(d.agent) ? devices.challenge(dev, 'say', d.agent, '', t) : { status: 400, error: 'nothing to send, or too long' }; }
      const p = chat.get(String(d.prompt || '')); if (!p || p.answer) return { status: 410, error: 'that question is no longer open' };
      if (d.action === 'allow' && p.kind === 'allow') return devices.challenge(dev, 'allow', p.id, shown(p).shown, '');
      if (d.action === 'deny' && p.kind !== 'look') return devices.challenge(dev, 'deny', p.id, shown(p).shown, String(d.note || '').trim().slice(0, 1000));
      if (d.action === 'answer' && p.kind === 'question') { const picks = chat.tidy(p, d.picks); return picks ? devices.challenge(dev, 'answer', p.id, shown(p).shown, JSON.stringify(picks)) : { status: 400, error: 'answer every question, with one choice unless it says you can pick several' }; }
      return { status: 400, error: 'this one can only be answered at its terminal' };
    },
    /** Step 2: the signature. What happens is what was prepared, not what this request says. */
    async act(d, dev) {
      const a = devices.redeem(dev, d.nonce, d.signature); if (a.error) return a; let r;
      if (a.action === 'say') r = await chat.say(a.target, a.body, dev.user);
      else {
        const p = chat.get(a.target); if (!p || shown(p).shown !== a.shown) return { status: 410, error: 'that question is no longer open' };
        r = chat.answer(a.target, a.action === 'allow' ? { decision: 'allow' } : a.action === 'deny' ? { decision: 'deny', note: a.body } : { decision: 'answer', picks: JSON.parse(a.body) });
      }
      if (!r.error) log(`app: ${dev.name} (${dev.user}) ${a.action}, signed`); return r.error ? r : { ok: true };
    },
    /** A plain no needs no Face ID: it stops something. A no with words tells an agent what to do, so that one is signed. */
    deny(d, dev) { if (d.note) return { status: 400, error: 'a reason has to be signed' }; const r = chat.answer(String(d.prompt || ''), { decision: 'deny' }); if (!r.error) log(`app: ${dev.name} (${dev.user}) deny`); return r.error ? r : { ok: true }; },
    push: (d, dev) => devices.setPush(dev, d),
    unpair(d, dev) { devices.revoke(dev.id); log(`app: ${dev.name} unpaired itself`); return { ok: true }; },
  };

  return ({ home: atHome }) => async (req, res) => {
    const send = (code, o) => { const b = Buffer.from(JSON.stringify(o)); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': b.length, 'Cache-Control': 'no-store' }); res.end(b); };
    const ip = from(req), pathname = String(req.url).split('?')[0], op = pathname.startsWith('/app/v1/') ? pathname.slice(8) : '';
    if (req.method !== 'POST' || !(op === 'pair' || Object.hasOwn(OPS, op))) { req.resume(); return send(404, { error: 'not found' }); }
    // Pairing hands over the phone's secret, so it never travels through the tunnel. The header check is a second line for a tunnel pointed at the wrong door.
    if (op === 'pair' && (!atHome || Object.keys(req.headers).some((h) => h.startsWith('cf-')))) { req.resume(); return send(403, { error: 'pair this phone on your home network' }); }
    if (op !== 'pair' && !devices.known(req.headers)) { req.resume(); return send(401, { error: 'not recognised' }); }
    if (op === 'pair' && recent(ip) >= 20) { req.resume(); return send(429, { error: 'too many attempts, try later' }); }
    const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > MAX_BODY) { send(413, { error: 'too large' }); return req.destroy(); } chunks.push(c); }
    const raw = Buffer.concat(chunks);
    if (op === 'pair') {
      let d; try { d = JSON.parse(raw.toString('utf8')); } catch { return send(400, { error: 'bad json' }); }
      const r = devices.pair(d || {}); if (r.error) { miss(ip); return send(r.status, { error: r.error }); } log(`app: ${r.name} PAIRED for ${r.user}`); return send(200, r);
    }
    const q = devices.open(pathname, req.headers, raw); if (!q.device) return send(q.status, { error: q.error });
    let r; try { r = q.error ? q : await OPS[op](q.body, q.device); } catch (e) { console.error(`[registry] app ${op} failed: ${e.stack}`); r = { status: 500, error: 'something went wrong in the registry' }; }
    if (op === 'chat' && !devices.known(req.headers)) return send(401, { error: 'not recognised' });      // removed while the page was being fetched
    const code = r.error ? r.status || 500 : 200, [nonce, body] = devices.seal(q.device, q.nonce, code, r.error ? { error: r.error, now: Date.now(), ...(r.code ? { code: r.code } : {}) } : r);
    res.writeHead(code, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Mesh-Nonce': nonce }); res.end(body);
  };
}
module.exports = { createApp };
