'use strict';
/**
 * identity.js — this machine's half of who is who on the mesh.
 *
 * Two kinds of Ed25519 key, made here and never sent anywhere:
 *
 *   machine.pem       the relay and the hooks sign with it. The registry keeps
 *                     the first one it sees for a machine
 *   agents/<id>.pem   one per chat, vouched for by the machine when it registers
 *                     the chat. Commands run inside a chat sign with it
 *
 * A chat keeps its session id when it is renamed, resumed or compacted, so it
 * keeps its key, and the registry gives it one permanent UUID. Every agent on
 * a machine runs as the same login, so this proves who is who BETWEEN
 * machines; it is no wall between two agents on one.
 */
const fs = require('fs');
const path = require('path');
const { generateKeyPairSync, createPrivateKey, createPublicKey, createHash, randomBytes, sign } = require('crypto');

// Looked up when a key is needed: the registry uses this file too, and may have no home directory.
const home = () => path.join(require('./config.js').DIR, 'identity');
const sha = (b) => createHash('sha256').update(b).digest('hex');
/** The exact bytes both sides sign and check. */
const toSign = (h, method, url) => ['claude-mesh-v1', h.as, h.machine, method, url, h.body, h.time, h.nonce].join('\n');

const held = new Map();
let quiet = false;
const grumble = (m) => { if (!quiet) console.error(`claude-mesh: ${m}`); quiet = true; };
/** The key in `file`, made on first use. Safe when two processes get here together: the first one wins. */
function keyFrom(file, renew) {
  if (held.has(file)) return held.get(file);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`, fd = fs.openSync(tmp, 'wx', 0o600);
    // On disk before it has its name: a power cut must not leave an empty key.
    try { fs.writeSync(fd, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.unlinkSync(tmp); }
  }
  let key; try { key = createPrivateKey(fs.readFileSync(file)); } catch (e) {
    if (e.code && !String(e.code).startsWith('ERR_')) throw e;                 // cannot be read, which is not the same as damaged
    // A chat's key can be made again: its machine vouches for the new one. A machine's cannot, without the user.
    if (!renew) throw new Error(`${file} is damaged. Move it away and restart the relay, then ask your user to accept the new key in the mesh office, under Machines`);
    fs.renameSync(file, `${file}.damaged`); return keyFrom(file, false);
  }
  const k = { key, pub: createPublicKey(key).export({ format: 'jwk' }).x };
  held.set(file, k); return k;
}
const machineKey = () => keyFrom(path.join(home(), 'machine.pem'));
const agentKey = (sid) => keyFrom(path.join(home(), 'agents', `${/^[\w-]{8,80}$/.test(sid) ? sid : sha(String(sid)).slice(0, 40)}.pem`), true);
/** What the Machines page calls this machine's key. */
const fingerprint = () => sha(machineKey().pub).slice(0, 16);

let ahead = 0;                 // how far the registry's clock is ahead of this one, once it has said so
/** Headers that prove who is calling: the chat `sid`, or this machine when there is none. */
function headers(conf, method, url, body, sid) {
  // A guest key is its own proof, and without a token there is nothing to protect.
  if (!conf.token || String(conf.token).startsWith('mg_')) return {};
  let k; try { k = sid ? agentKey(sid) : machineKey(); } catch (e) {
    // Go on unsigned, like an older version: a registry that knows this machine will refuse, and say so.
    grumble(`cannot sign: ${e.message}`); return {};
  }
  const h = { as: sid ? 'agent' : 'machine', machine: String(conf.relayId).toLowerCase(), body: sha(body || ''), time: String(Date.now() + ahead), nonce: randomBytes(12).toString('hex') };
  return { 'X-Mesh-As': h.as, 'X-Mesh-Machine': encodeURIComponent(h.machine), 'X-Mesh-Key': k.pub, 'X-Mesh-Body': h.body, 'X-Mesh-Time': h.time, 'X-Mesh-Nonce': h.nonce,
    'X-Mesh-Sign': sign(null, Buffer.from(toSign(h, method, url)), k.key).toString('base64') };
}

/** fetch() to the registry, signed. A wrong clock here is corrected from its answer, once. */
async function call(conf, url, opts = {}, sid = '') {
  // Sign the address as it will be sent: fetch() rewrites some characters.
  const u = new URL(conf.registry + url), at = (u.pathname + u.search).slice(new URL(conf.registry).pathname.replace(/\/+$/, '').length);
  const go = () => fetch(conf.registry + url, { ...opts, headers: { 'Content-Type': 'application/json', ...(conf.headers || {}), ...(conf.token ? { 'X-Mesh-Token': conf.token } : {}),
    ...headers(conf, opts.method || 'GET', at, opts.body, sid), ...(opts.headers || {}) } });
  const r = await go(); if (r.status !== 409) return r;
  const said = await r.clone().json().catch(() => null);
  if (said?.code !== 'clock' || !Number.isFinite(said.now)) return r;
  ahead = said.now - Date.now(); return go();
}

const pubOf = (sid) => { try { return { agentKey: agentKey(sid).pub }; } catch (e) { grumble(`no key for a chat: ${e.message}`); return {}; } };
/** What a machine tells the registry about one of its chats. */
const registration = (s, conf, more = {}) => ({
  name: s.slug, group: conf.group, host: conf.relayId, cwd: s.cwd || '', relay: conf.relayId, sessionId: s.id || '', status: s.status || '', pid: s.pid, named: !!s.named,
  version: require('./version.js').full, role: s.role || null, kind: s.kind, route: s.route, socket: s.route?.socket || '', token: s.route?.token || '',
  ...(s.id && conf.token && !String(conf.token).startsWith('mg_') ? pubOf(s.id) : {}), ...more });

module.exports = { headers, call, registration, toSign, sha, machineKey, agentKey, fingerprint };
