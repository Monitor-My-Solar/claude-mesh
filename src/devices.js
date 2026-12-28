'use strict';
/**
 * devices.js — phones paired with the mesh.
 *
 * A phone is paired once, on the home network, with a code from the Phones
 * page. From then on two separate things prove it is that phone:
 *
 *   secret  shared at pairing; encrypts every request and answer, so whatever
 *           carries them (Cloudflare) can neither read nor alter them
 *   key     made inside the phone, which signs only after Face ID. The registry
 *           has the public half. Anything that makes an agent act needs it
 *
 * Kept in its own file, readable only by the registry.
 */
const fs = require('fs');
const path = require('path');
const { randomBytes, randomInt, createHash, createPublicKey, verify, hkdfSync, createCipheriv, createDecipheriv } = require('crypto');

const CODE_MS = 10 * 60_000, SKEW_MS = 2 * 60_000, ACT_MS = Number(process.env.MESH_APP_ACT_MS || 2 * 60_000), MAX_DEVICES = 10;
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';           // nothing that looks like something else
const sha = (s) => createHash('sha256').update(s).digest('hex');
const fail = (status, error) => ({ status, error });

/** stamp(username): changes with the password, '' once the account is gone (see users.js). */
function createDevices(file, { stamp = () => 'none' } = {}) {
  let db = { v: 1, registry: randomBytes(8).toString('hex'), devices: [] };
  try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (d?.registry && Array.isArray(d.devices)) db = d; } catch (e) { if (e.code !== 'ENOENT') throw new Error(`${file} is unreadable: ${e.message}`); }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
  const current = (user, cred) => { try { const now = stamp(user); return !!now && now === cred; } catch { return false; } };
  const live = (d) => current(d.user, d.cred);
  // Phones paired before this was recorded: tie them to the password as it is now.
  { let n = 0; for (const d of db.devices) if (!d.cred) { let c = ''; try { c = stamp(d.user); } catch {} if (c) { d.cred = c; n++; } } if (n) save(); }
  let last = null;                    // {watch, name}: the code used most recently
  let code = null;                    // {hash, expires, tries, by}: one at a time
  const nonces = new Map();           // "device:nonce" -> when it can be forgotten
  const acts = new Map();             // nonce -> {device, bytes, action, target, body, expires}
  const byId = (id) => db.devices.find((d) => d.id === id);
  const keys = (d) => { const s = Buffer.from(d.secret, 'base64'), k = (info) => Buffer.from(hkdfSync('sha256', s, d.id, info, 32)); return { up: k('claude-mesh app to registry'), down: k('claude-mesh registry to app') }; };
  const forget = () => { const now = Date.now(); for (const [k, t] of nonces) if (t < now) nonces.delete(k); for (const [k, a] of acts) if (a.expires < now) acts.delete(k); };

  return {
    registry: () => db.registry,
    list: () => db.devices.map(({ secret, key, push, cred, ...d }) => ({ ...d, push: !!push, ended: !current(d.user, cred) })),
    /** What the QR code holds: iPhone's own camera opens the app with it. Null unless the registry knows the app's address. */
    link(c) { const host = String(process.env.MESH_APP_HOST || ''); return /^[a-z0-9.-]{3,60}$/.test(host) ? `claudemesh://pair?host=${host}&code=${c.replace('-', '')}` : null; },
    /** Has the code `made` returned been used? {paired: name}, {open: true} or {over: true}. */
    outcome(w) { const used = last && last.watch === w ? last.name : null; return used ? { paired: used } : code && code.watch === w && code.expires > Date.now() ? { open: true } : { over: true }; },
    watching: () => code?.watch,
    /** A new code replaces any earlier one. */
    code(by) { const c = Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); code = { hash: sha(c), expires: Date.now() + CODE_MS, tries: 0, by, cred: stamp(by), watch: randomBytes(12).toString('hex') }; return `${c.slice(0, 5)}-${c.slice(5)}`; },
    revoke(id) { const d = byId(id); if (!d) return null; db.devices = db.devices.filter((x) => x !== d); for (const [k, a] of acts) if (a.device === id) acts.delete(k); save(); return d; },

    pair(d) {
      const typed = String(d.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!code || code.expires < Date.now() || !current(code.by, code.cred)) { code = null; return fail(403, 'that code has expired. Make a new one on the Phones page'); }
      if (sha(typed) !== code.hash) { if (++code.tries >= 5) code = null; return fail(403, 'that code is not right'); }
      db.devices = db.devices.filter(live);
      if (db.devices.length >= MAX_DEVICES) return fail(409, 'too many phones are paired. Remove one first');
      if (typeof d.key !== 'string' || d.key.length > 400) return fail(400, 'bad key');
      let pub; try { pub = createPublicKey({ key: Buffer.from(d.key, 'base64'), format: 'der', type: 'spki' }); } catch { return fail(400, 'bad key'); }
      if (pub.asymmetricKeyType !== 'ec' || pub.asymmetricKeyDetails.namedCurve !== 'prime256v1') return fail(400, 'the key must be P-256');
      // The phone shows it holds the private half before anything is stored.
      if (!checkSig(pub, `claude-mesh-pair-v1\ncode:${typed}\nkey:${sha(Buffer.from(d.key, 'base64'))}`, d.signature)) return fail(400, 'bad signature');
      const dev = { id: randomBytes(8).toString('hex'), name: String(d.name || 'Phone').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60) || 'Phone', platform: d.platform === 'android' ? 'android' : 'ios', user: code.by, cred: code.cred, key: d.key, secret: randomBytes(32).toString('base64'), created: Date.now(), seen: Date.now() };
      last = { watch: code.watch, name: dev.name }; code = null; db.devices.push(dev); save();
      return { device: dev.id, secret: dev.secret, registry: db.registry, now: Date.now(), name: dev.name, user: dev.user };
    },

    /** Worth reading a body for? Checked first, so a stranger cannot make the registry hold anything. */
    known: (h) => { const d = byId(String(h['x-mesh-device'] || '')); return !!d && live(d) && /^[0-9a-f]{24}$/.test(String(h['x-mesh-nonce'] || '')); },

    /** Open one request: {device, body} or a refusal that says nothing about why. */
    open(pathname, h, raw) {
      forget(); const no = fail(401, 'not recognised'), d = byId(String(h['x-mesh-device'] || '')), time = Number(h['x-mesh-time']), nonce = String(h['x-mesh-nonce'] || '');
      if (!d || !live(d) || !/^[0-9a-f]{24}$/.test(nonce) || !Number.isInteger(time)) return no;
      const iv = Buffer.from(nonce, 'hex'), aad = Buffer.from(`claude-mesh-app-v1\n${pathname}\n${d.id}\n${time}\n${nonce}`); let body;
      try { const c = createDecipheriv('aes-256-gcm', keys(d).up, iv, { authTagLength: 16 }); c.setAAD(aad); c.setAuthTag(raw.subarray(raw.length - 16)); body = JSON.parse(Buffer.concat([c.update(raw.subarray(0, raw.length - 16)), c.final()]).toString('utf8')); } catch { return no; }
      // Only a genuine request gets a useful answer about the clock.
      if (Math.abs(Date.now() - time) > SKEW_MS) return { ...fail(409, 'the clock on this phone is wrong'), code: 'clock', device: d, nonce };
      if (nonces.has(`${d.id}:${nonce}`)) return no; nonces.set(`${d.id}:${nonce}`, Date.now() + 2 * SKEW_MS + 1000);
      if (Date.now() - d.seen > 60_000) { d.seen = Date.now(); save(); }
      return { device: d, nonce, body: body && typeof body === 'object' ? body : {} };
    },
    /** Encrypt an answer, tied to the request it answers. Returns [nonce, bytes]. */
    seal(d, asked, status, o) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keys(d).down, iv, { authTagLength: 16 }); c.setAAD(Buffer.from(`claude-mesh-app-v1\n${asked}\n${status}`));
      return [iv.toString('hex'), Buffer.concat([c.update(JSON.stringify(o), 'utf8'), c.final(), c.getAuthTag()])];
    },
    /** Phones that want alerts: [{id, push}]. */
    alerts: () => db.devices.filter((d) => d.push && live(d)).map((d) => ({ id: d.id, push: d.push })),
    /** Apple said this address is dead; forget it unless the phone has given a newer one. */
    dropPush(id, token) { const d = byId(id); if (d?.push?.token === token) { delete d.push; save(); } },
    setPush(d, p) {
      if (!p?.token) { delete d.push; save(); return { ok: true }; }
      if (!/^[0-9A-Za-z:_-]{20,400}$/.test(p.token) || !/^[A-Za-z0-9.-]{3,155}$/.test(p.topic || '') || !['production', 'sandbox'].includes(p.environment)) return fail(400, 'bad push details');
      d.push = { token: p.token, topic: p.topic, environment: p.environment }; save(); return { ok: true };
    },

    /** The exact bytes to sign for one action, good once and for a short time. */
    challenge(d, action, target, shown, body) {
      forget(); if ([...acts.values()].filter((a) => a.device === d.id).length >= 20) return fail(429, 'too many at once');
      const nonce = randomBytes(16).toString('hex'), expires = Date.now() + ACT_MS;
      const bytes = ['claude-mesh-act-v1', `registry:${db.registry}`, `device:${d.id}`, `action:${action}`, `target:${target}`, `shown:${sha(shown)}`, `body:${sha(body)}`, `nonce:${nonce}`, `expires:${expires}`].join('\n');
      acts.set(nonce, { device: d.id, bytes, action, target, shown, body, expires }); return { nonce, expires, sign: Buffer.from(bytes).toString('base64') };
    },
    /** Spend a signed challenge. It is used up whether or not the signature is good. */
    redeem(d, nonce, signature) {
      forget(); const a = acts.get(String(nonce)); if (!a || a.device !== d.id) return fail(410, 'that took too long. Try again'); acts.delete(String(nonce));
      let pub; try { pub = createPublicKey({ key: Buffer.from(d.key, 'base64'), format: 'der', type: 'spki' }); } catch { return fail(403, 'bad signature'); }
      return checkSig(pub, a.bytes, signature) ? a : fail(403, 'bad signature');
    },
  };
}
/** ECDSA P-256 over SHA-256 of the bytes, DER encoded: what a Secure Enclave key gives. */
function checkSig(pub, bytes, signature) { try { return verify('sha256', Buffer.from(bytes), pub, Buffer.from(String(signature || ''), 'base64')); } catch { return false; } }

module.exports = { createDevices };
