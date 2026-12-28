'use strict';
/**
 * files.js — a file sent from one agent to another.
 *
 * Unlike a shared doc, a file is not listed or searchable anywhere. It is
 * fetched by a long random id, and that id appears only in the message to the
 * agent it was sent to. The store keeps a hash of the id, not the id.
 *
 *   upload  the bytes, streamed to disk; useless until a message carries it
 *   attach  once, when that message is sent; starts the KEEP_MS clock
 *   get     by id, any number of times until it expires
 *
 * Any bytes, MAX_FILE each. The index is kept here and not in state.json, so
 * an older registry ignores it.
 */
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { createHash, randomBytes } = require('crypto');

const MB = 1024 * 1024;
const MAX_FILE   = Number(process.env.MESH_MAX_FILE   || 50 * MB);
const MAX_TOTAL  = Number(process.env.MESH_MAX_FILES  || 500 * MB);    // everything held at once
const KEEP_MS    = Number(process.env.MESH_FILE_KEEP_MS || 7 * 86_400_000);
const PENDING_MS = Number(process.env.MESH_FILE_PENDING_MS || 15 * 60_000);   // uploaded, but no message ever carried it
const MAX_PER_MESSAGE = 5;

const size = (n) => (n < 1024 ? `${n} bytes` : n < MB ? `${(n / 1024).toFixed(1)} KB` : `${(n / MB).toFixed(1)} MB`);
/** A name that is safe to save under: the last path part, no control characters, not hidden. */
const safeName = (v) => String(v ?? '').split(/[\\/]/).pop()
  .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069<>:"|?*`$]+/g, '_').trim().replace(/^\.+/, '').slice(-120)
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '') || 'file';      // the cut can halve an emoji

function createFiles(dir) {
  const index = new Map();      // sha256(id) -> {size, sha256, at, expires, attached, name}
  const indexFile = path.join(dir, 'index.json');
  const keyOf = (id) => createHash('sha256').update(String(id || '')).digest('hex');
  const blob = (k) => path.join(dir, `${k}.bin`);
  let uploading = 0;            // bytes promised by uploads still arriving
  const fail = (status, error) => ({ status, error });

  const save = () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(indexFile + '.tmp', JSON.stringify({ v: 1, files: [...index] }), { mode: 0o600 });
    fs.renameSync(indexFile + '.tmp', indexFile);
  };
  /** A full disk must refuse one file, never stop the registry. */
  const trySave = () => { try { save(); return true; } catch (e) { console.error('[registry] file index not saved:', e.message); return false; } };
  const drop = (k) => { index.delete(k); fs.rmSync(blob(k), { force: true }); };
  const prune = () => {
    let n = 0;
    for (const [k, f] of index) if (f.expires <= Date.now()) { drop(k); n++; }
    if (n) trySave();
  };

  try {
    for (const [k, f] of JSON.parse(fs.readFileSync(indexFile, 'utf8')).files || [])
      if (/^[0-9a-f]{64}$/.test(k) && f?.expires && fs.existsSync(blob(k))) index.set(k, f);
  } catch (e) { if (e.code !== 'ENOENT') console.error('[registry] file index unreadable:', e.message); }
  // An upload cut off by a restart leaves bytes nobody can reach. Only ever our own file names.
  try {
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^([0-9a-f]{64})\.(bin|part)$/);
      if (m && (m[2] === 'part' || !index.has(m[1]))) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch {}

  /** Why `bytes` more cannot be taken, or null. */
  const refuse = (bytes) => {
    prune();
    if (!Number.isInteger(bytes) || bytes < 1) return fail(400, 'the file is empty, or its size was not given');
    if (bytes > MAX_FILE) return fail(413, `too large: ${size(bytes)}, and the most is ${size(MAX_FILE)}. Compress it, or send the part that matters`);
    const held = [...index.values()].reduce((a, f) => a + f.size, uploading);
    if (held + bytes > MAX_TOTAL) return fail(507, `the registry is holding ${size(held)} of files, and the most is ${size(MAX_TOTAL)}. Space frees up as they expire`);
    return null;
  };
  const find = (id) => { prune(); const k = keyOf(id); const f = index.get(k); return f ? { k, f } : null; };
  // One answer for never existed, expired and removed.
  const GONE = 'no such file. It has expired, been taken back, or the id is wrong. Ask the sender to send it again';

  return {
    MAX_PER_MESSAGE, refuse, prune,

    async upload(req) {
      const bytes = Number(req.headers['content-length']);
      const no = refuse(bytes);
      if (no) return no;
      const id = randomBytes(16).toString('hex'), k = keyOf(id), part = path.join(dir, `${k}.part`);
      const hash = createHash('sha256');
      let got = 0;
      uploading += bytes;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        await pipeline(req, new Transform({ transform(c, _e, cb) { got += c.length; hash.update(c); cb(null, c); } }),
          fs.createWriteStream(part, { mode: 0o600 }));
        if (got !== bytes) throw new Error('upload cut short');
        fs.renameSync(part, blob(k));
        index.set(k, { size: got, sha256: hash.digest('hex'), at: Date.now(), expires: Date.now() + PENDING_MS, attached: false });
        save();
        return { id, size: got };
      } catch (e) {
        fs.rmSync(part, { force: true }); drop(k);
        return fail(500, `upload failed: ${e.message}`);
      } finally { uploading -= bytes; }
    },

    /** Check a message's [{id, name}] before anything is sent. Returns {error} or {files}. */
    check(list) {
      if (!Array.isArray(list) || !list.length) return fail(400, 'files must be a list');
      if (list.length > MAX_PER_MESSAGE) return fail(400, `at most ${MAX_PER_MESSAGE} files per message`);
      if (new Set(list.map((x) => x?.id)).size !== list.length) return fail(400, 'the same file is listed twice');
      const out = [];
      for (const x of list) {
        const hit = find(x?.id);
        if (!hit) return fail(404, GONE);
        if (hit.f.attached) return fail(409, 'that upload was already sent. Upload it again for another agent');
        out.push({ id: String(x.id), name: safeName(x.name), size: hit.f.size });
      }
      return { files: out };
    },
    /** The message is going: keep these files, and return when they expire (0 if that could not be recorded). */
    attach(files) {
      const expires = Date.now() + KEEP_MS;
      for (const x of files) { const { f } = find(x.id); Object.assign(f, { attached: true, name: x.name, expires }); }
      if (trySave()) return expires;
      for (const x of files) drop(find(x.id).k);
      return 0;
    },
    get(id) {
      const hit = find(id);
      return hit?.f.attached ? { ...hit.f, path: blob(hit.k) } : fail(404, GONE);
    },
    remove(id) {
      const hit = find(id);
      if (!hit) return fail(404, GONE);
      drop(hit.k); trySave();
      return { ok: true };
    },
  };
}

module.exports = { createFiles, safeName, size };
