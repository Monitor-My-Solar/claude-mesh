'use strict';
/**
 * guests.js — scoped keys for people outside the LAN.
 *
 * The shared machine token opens the whole mesh, so it can never leave the
 * LAN. A guest key opens a sliver of it: one agent to talk to, one folder of
 * shared docs, nothing else. The user makes guest keys in the dashboard
 * (signed in, password re-entered); the machine token cannot, so an agent
 * cannot mint itself outside access.
 *
 *   key      "mg_<id>_<secret>" - only a SHA-256 of the secret is stored, so
 *            the key is shown once, when it is made
 *   target   who the guest may message: a role ("dongle-firmware") or one
 *            session ("mybox/support-agent"). Anyone who messages the guest
 *            may also be replied to.
 *   docs     the doc folder the guest may read and write ("us" -> us/...)
 *
 * A guest's sessions are registered under group "guest-<id>" with names
 * prefixed "<id>-", and never carry a role, so a guest cannot take over an
 * internal session's name or answer to an internal role.
 */
const fs = require('fs');
const path = require('path');
const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const { slugName } = require('./docs.js');

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const slugId = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

/**
 * Outbound rules: what the LAN may never send a guest. Checked by the registry
 * on every message and doc write headed to a guest, so a confused or
 * prompt-injected agent cannot get round them by trying harder.
 */
const PRESETS = {
  // Firmware images, dumps and other binaries: long base64 / hex runs, raw bytes.
  binary: { label: 'firmware / binary data (base64, hex dumps, raw bytes)', test: (t) =>
    /[A-Za-z0-9+/]{160,}={0,2}/.test(t) ? 'a long base64 run (looks like a file or firmware image)'
    : /[0-9a-fA-F]{128,}/.test(t) ? 'a long hex string (looks like a firmware or memory dump)'
    : /(?:\b[0-9a-fA-F]{2}[ ,:]+){48,}/.test(t) ? 'a hex dump'
    : /[\u0000-\u0008\u000e-\u001a]/.test(t) ? 'raw binary bytes' : '' },
  // Modbus / inverter register numbers and addresses.
  registers: { label: 'register numbers and addresses (reg 21, holding 40001, 0x15)', test: (t) =>
    /\b(?:reg(?:ister)?s?|holding|input|coil|hr|ir|addr(?:ess)?|modbus)\b[^\n]{0,24}?(?:\b0x[0-9a-f]{1,4}\b|\b\d{1,5}\b)/i.test(t)
      ? 'a register number or address'
    : /\b0x[0-9a-f]{2,4}\b/i.test(t) ? 'a hex register/address value (0x..)' : '' },
};

/** "word or phrase" (case-insensitive) or "/regex/flags", one per line. */
function compileBlock(lines) {
  const out = [];
  for (const raw of String(lines || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 30)) {
    const m = /^\/(.+)\/([a-z]*)$/.exec(raw);
    try {
      const flags = (m?.[2] || '').replace(/[gyi]/g, '') + 'i';   // stateless, always case-insensitive
      const re = m ? new RegExp(m[1], flags)
                   : new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      out.push({ src: raw.slice(0, 200), re });
    } catch (e) { throw new Error(`bad block pattern ${raw}: ${e.message}`); }
  }
  return out;
}

/** Why `text` must not go to guest g, or '' if it may. */
function blockedFor(g, text) {
  const t = String(text ?? '');
  for (const p of g.presets || []) { const why = PRESETS[p]?.test(t); if (why) return why; }
  for (const b of compileBlock((g.block || []).join('\n'))) if (b.re.test(t)) return `blocked term ${b.src}`;
  return '';
}

const cleanRules = (v) => String(v ?? '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').trim().slice(0, 2000);
const cleanPresets = (v) => (Array.isArray(v) ? v : [v]).filter((p) => PRESETS[p]);
const cleanBlock = (v) => compileBlock(Array.isArray(v) ? v.join('\n') : v).map((b) => b.src);

function createGuests(file) {
  let db = { v: 1, guests: [] };
  try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(d.guests)) db = d; } catch {}

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };
  const find = (id) => db.guests.find((g) => g.id === id);
  const active = (g) => g && !g.revoked && (!g.expires || g.expires > Date.now());

  /** Validate a target: a role name, or group/session. '' if unusable. */
  const cleanTarget = (t) => {
    const s = String(t ?? '').trim().toLowerCase();
    if (s.includes('/')) {
      const [g, ...n] = s.split('/');
      const name = n.join('/');
      return /^[a-z0-9._-]{1,64}$/.test(g) && /^[a-z0-9._/-]{1,120}$/.test(name) && !g.startsWith('guest-') ? `${g}/${name}` : '';
    }
    return /^[a-z0-9._-]{1,48}$/.test(s) ? s : '';
  };

  return {
    /** Make a key. Returns {guest, key}; the key is never stored or shown again. */
    create({ label, target, docs, days = 90, by, rules = '', presets = ['binary'], block = '' }) {
      const base = slugId(label);
      if (!base) throw new Error('give the guest a name (letters and digits)');
      const t = cleanTarget(target);
      if (!t) throw new Error('target must be a role name (dongle-firmware) or group/session (mybox/support-agent)');
      const d = slugName(docs || base);
      if (!d) throw new Error('doc folder must be a simple name like "us"');
      let id = base, n = 2;
      while (find(id)) id = `${base}${n++}`.slice(0, 24);
      const secret = randomBytes(24).toString('base64url');
      const ttl = Math.min(Math.max(Number(days) || 90, 1), 365);
      const guest = {
        id, label: String(label).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 60), target: t, docs: d,
        hash: sha(secret), createdAt: Date.now(), createdBy: by || '', expires: Date.now() + ttl * 86_400_000,
        revoked: false, lastSeen: 0,
        rules: cleanRules(rules), presets: cleanPresets(presets), block: cleanBlock(block),
      };
      db.guests.push(guest);
      save();
      const { hash, ...pub } = guest;
      return { guest: pub, key: `mg_${id}_${secret}` };
    },

    /** The active guest a key belongs to, or null. Constant-time on the secret. */
    authenticate(key) {
      const m = /^mg_([a-z0-9-]{1,30})_([A-Za-z0-9_-]{20,})$/.exec(String(key || ''));
      if (!m) return null;
      const g = find(m[1]);
      if (!active(g)) return null;
      const a = Buffer.from(sha(m[2])), b = Buffer.from(g.hash);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      if (Date.now() - g.lastSeen > 60_000) { g.lastSeen = Date.now(); try { save(); } catch {} }
      return g;
    },

    /** Change a key's rules and blocks (not its target or folder: make a new key for that). */
    setRules(id, { rules, presets, block }) {
      const g = find(id);
      if (!g) return null;
      const b = cleanBlock(block);        // throws on a bad pattern, before anything changes
      g.rules = cleanRules(rules); g.presets = cleanPresets(presets); g.block = b;
      save();
      return g;
    },

    revoke(id) {
      const g = find(id);
      if (!g || g.revoked) return null;
      g.revoked = true; g.revokedAt = Date.now();
      save();
      return g;
    },

    list() {
      return db.guests.map(({ hash, ...g }) => ({ ...g, active: active(g) }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },

    get: (id) => find(id),
    active,
  };
}

/** May guest g read or write doc `raw`? Only inside its own folder. */
function docAllowed(g, raw) {
  const n = slugName(raw);
  return !!n && (n === g.docs || n.startsWith(g.docs + '/'));
}

/** A doc subscription pattern a guest may use: its folder or something in it. */
function patternAllowed(g, pattern) {
  if (!pattern || pattern === '*') return false;
  return docAllowed(g, pattern.replace(/\/$/, ''));
}

const groupOf = (g) => `guest-${g.id}`;
const relayOf = (g) => `guest-${g.id}`;
/** The registry name of a guest's session: "<id>-<their name>". */
function nameOf(g, raw) {
  const last = String(raw ?? '').trim().split('/').pop();
  const n = last.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);
  if (!n) return '';
  return n.startsWith(`${g.id}-`) ? n : `${g.id}-${n}`;
}

module.exports = { createGuests, docAllowed, patternAllowed, groupOf, relayOf, nameOf, blockedFor, PRESETS };
