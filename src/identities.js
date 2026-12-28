'use strict';
/**
 * identities.js — the registry's half of who is who. Public keys only.
 *
 * Everyone on the mesh holds the same token, so what a caller SAYS about itself
 * proves nothing. What it signs does:
 *
 *   machine  bound to the first key seen for it. A different key later gets
 *            nothing until a signed-in person accepts it on the Machines page
 *   group    belongs to the machine that first used it
 *   agent    a UUID for one chat on one machine, vouched for by that machine
 *
 * Once a machine is bound, nothing unsigned is believed about it, so an old
 * client is not a way round. "Bound" means "the same as before", never
 * "trusted": what a machine may do is decided elsewhere.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID, createPublicKey, verify } = require('crypto');
const { toSign, sha } = require('./identity.js');

const SKEW_MS = 5 * 60_000, KEEP_MS = 180 * 86_400_000, MAX_MACHINES = 200, MAX_EACH = 500, BUSY_MS = Number(process.env.MESH_RENAME_MS || 90_000);
const fail = (status, error, code) => ({ status, error, ...(code ? { code } : {}) });
const KEY = /^[A-Za-z0-9_-]{43}$/;

function createIdentities(file) {
  let db = { v: 1, machines: {}, agents: {} };
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (!d?.machines || !d.agents) throw new Error('it is damaged');
    db = { v: 1, machines: d.machines, agents: d.agents };
  } catch (e) { if (e.code !== 'ENOENT') throw new Error(`${file} cannot be read: ${e.message}`); }   // never "nobody is known yet": that would let anyone be anyone
  const machines = new Map(Object.entries(db.machines)), agents = new Map(Object.entries(db.agents)), byKey = new Map([...agents.values()].filter((a) => a.key).map((a) => [a.key, a]));
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, machines: Object.fromEntries(machines), agents: Object.fromEntries(agents) }), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
  const nonces = new Map(), started = Date.now(), binds = [];
  const bySid = new Map([...agents.values()].map((a) => [`${a.machine}\0${a.sid}`, a]));
  const unlist = (a) => { agents.delete(a.uuid); if (byKey.get(a.key) === a) byKey.delete(a.key); bySid.delete(`${a.machine}\0${a.sid}`); };
  let swept = 0;
  const sweep = () => { const now = Date.now(); if (now - swept < 30_000) return; swept = now;
    for (const [k, t] of nonces) if (t < now) nonces.delete(k);
    for (const a of [...agents.values()]) if (a.seen < now - KEEP_MS) unlist(a); };
  const drop = (name) => { for (const a of [...agents.values()]) if (a.machine === name) unlist(a); };
  const print = (key) => sha(key).slice(0, 16);

  /** Same UUIDs, but the old chat keys are worth nothing now. */
  const retire = (name) => { for (const a of agents.values()) if (a.machine === name) { byKey.delete(a.key); a.key = ''; } };

  /**
   * Who signed this request? null: nobody. {error}: it was signed, but not by
   * anyone known. Otherwise {machine} or {machine, agent}, and `body`, the hash
   * the body must have. Reads headers only, so nothing is held for a stranger.
   */
  function open(req) {
    const h = req.headers; if (!h['x-mesh-sign']) return null;
    sweep();
    let machine; try { machine = decodeURIComponent(String(h['x-mesh-machine'] || '')).toLowerCase(); } catch { return fail(401, 'bad signature'); }
    const key = String(h['x-mesh-key'] || ''), time = Number(h['x-mesh-time']), nonce = String(h['x-mesh-nonce'] || ''), as = h['x-mesh-as'], body = String(h['x-mesh-body'] || '');
    if (!KEY.test(key) || !/^[0-9a-f]{24}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(body) || !['agent', 'machine'].includes(as) || !machine || machine.length > 120 || /[\u0000-\u001f]/.test(machine)) return fail(401, 'bad signature');
    let good = false;
    try { good = verify(null, Buffer.from(toSign({ as, machine, body, time: String(h['x-mesh-time']), nonce }, req.method, req.url)), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(String(h['x-mesh-sign']), 'base64')); } catch { /* not a key */ }
    if (!good) return fail(401, 'bad signature');
    // Calls made before this registry started may have been seen by the one before it.
    if (!(Math.abs(Date.now() - time) <= SKEW_MS) || time < started) return { ...fail(409, 'the clock on this machine is wrong', 'clock'), now: Date.now() };
    const once = `${key}:${nonce}`; if (nonces.has(once)) return fail(401, 'this call was already made', 'repeat'); nonces.set(once, time + SKEW_MS + 1000);
    if (as === 'agent') {
      const a = byKey.get(key); if (!machines.has(machine)) return fail(401, 'the registry does not know this machine yet', 'new'); if (!a || a.machine !== machine) return fail(401, 'the registry does not know this agent yet', 'enrol');
      a.seen = Date.now(); return { machine, agent: a, body };
    }
    const m = machines.get(machine);
    if (!m) return { ...fail(401, 'the registry does not know this machine yet', 'new'), machine, key, body };
    if (m.key !== key && m.expect === print(key)) { retire(machine); m.key = key; delete m.expect; delete m.waiting; save(); }
    if (m.key !== key) {
      return { ...fail(403, `${machine} came with a different key (${print(key)}) than before, so it is refused. If it was reinstalled, ask your user to accept that key in the mesh office, under Machines`, 'machine'), machine, key };
    }
    m.seen = Date.now(); return { machine, body };
  }

  return {
    open,
    /** A known machine registered with another key: show it to the user. The first few are all kept, so none can hide another. */
    wait({ machine, key }) {
      const m = machines.get(machine); if (!m) return; m.waiting = [m.waiting || []].flat(); if (m.waiting.length >= 5 || m.waiting.some((w) => w.key === key)) return;
      m.waiting.push({ key, at: Date.now() }); save(); console.log(`machine ${JSON.stringify(machine)} came with a different key: refused until accepted`);
    },
    /** What a machine's chat was last called. */
    nameOf: (machine, sid) => (sid && bySid.get(`${machine}\0${sid}`)?.name) || '',
    withKey: (key) => [...machines].find(([, m]) => m.key === key)?.[0] || '',
    /** The group a machine's chat was last in. */
    groupOf: (machine, sid) => (sid && bySid.get(`${machine}\0${sid}`)?.group) || '',
    busy: (name) => Date.now() - (machines.get(name)?.seen || 0) < BUSY_MS,
    rename(from, to) {
      const m = machines.get(from); machines.delete(from); m.seen = Date.now(); machines.set(to, m);
      for (const a of [...agents.values()]) if (a.machine === from) { bySid.delete(`${from}\0${a.sid}`); a.machine = to; bySid.set(`${to}\0${a.sid}`, a); }
      save();
    },
    /** First contact from a machine: remember its key. Only while it registers a chat. */
    bind(s) {
      if (s.code !== 'new') return s;
      if (machines.size >= MAX_MACHINES) return fail(507, 'too many machines are known. Ask your user to remove some, under Machines');
      const now = Date.now(); while (binds.length && now - binds[0] > 3600_000) binds.shift();
      if (binds.length >= 30) return fail(429, 'too many new machines this hour. Try again later'); binds.push(now);
      machines.set(s.machine, { key: s.key, groups: [], since: Date.now(), seen: Date.now() }); save(); console.log(`machine ${JSON.stringify(s.machine)} is now known by its key`);
      return { machine: s.machine, body: s.body };
    },
    bound: (machine) => machines.has(String(machine || '').toLowerCase()),
    ownerOf: (group) => [...machines].find(([, m]) => m.groups.includes(group))?.[0] || '',
    claimGroup(machine, group) { const m = machines.get(machine); if (m && !m.groups.includes(group) && m.groups.length < 10) { m.groups.push(group); save(); } },
    /** The UUID of one chat, made the first time its machine vouches for it. */
    enrol(machine, sid, key, name, group = '') {
      if (!sid || !KEY.test(String(key || ''))) return '';
      const other = byKey.get(key); let a = other || bySid.get(`${machine}\0${sid}`);
      if (other && (other.machine !== machine || other.sid !== sid)) return '';
      const now = Date.now();
      if (!a) {
        const own = [...agents.values()].filter((x) => x.machine === machine); if (own.length >= MAX_EACH) unlist(own.reduce((o, x) => (x.seen < o.seen ? x : o)));
        a = { uuid: randomUUID(), machine, sid, key, name, group, created: now, seen: now }; agents.set(a.uuid, a); byKey.set(key, a); bySid.set(`${machine}\0${sid}`, a); save(); return a.uuid; }
      name = name || a.name; const news = a.key !== key || a.name !== name || (group && a.group !== group) || now - (a.saved || 0) > 86_400_000;
      if (a.key !== key) { if (a.key) byKey.delete(a.key); a.key = key; byKey.set(key, a); }
      a.name = name; if (group) a.group = group; a.seen = now; if (news) { a.saved = now; save(); }
      return a.uuid;
    },
    list: () => [...machines].map(([name, m]) => ({ name, groups: m.groups, since: m.since, seen: m.seen, waiting: (m.waiting || []).map((w) => ({ at: w.at, print: print(w.key) })), print: print(m.key) })).sort((a, b) => a.name.localeCompare(b.name)),
    /** A person says the new key is right. `print` is the one they were shown, so a later one cannot slip in. Its chats vouch for themselves again. */
    accept(name, shown) {
      const m = machines.get(name); if (!m || !/^[0-9a-f]{16}$/.test(shown)) return null;
      const w = m.waiting?.find((x) => print(x.key) === shown); if (w) { m.key = w.key; delete m.waiting; delete m.expect; retire(name); save(); return name; }
      m.expect = shown; save(); return ' later';                 // typed in: taken when it next calls
    },
    refuse(name) { const m = machines.get(name); if (!m?.waiting) return null; delete m.waiting; delete m.expect; save(); return name; },
    /** Start again with this machine: the next key it shows is believed. */
    forget(name) { if (!machines.delete(name)) return null; drop(name); save(); return name; },
  };
}
module.exports = { createIdentities };
