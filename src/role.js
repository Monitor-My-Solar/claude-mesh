'use strict';
/**
 * role.js — what a session's repo owns, read from a committed .mesh.json.
 *
 * Session names are ephemeral (directory slugs, /rename), but "the agent that
 * owns the mobile app" is not. A repo declares its role once, every session
 * opened in it advertises that role, and other agents address the role rather
 * than guessing which session is the right one:
 *
 *   {
 *     "role": "mms-web",
 *     "owns": "MMS backend services, web dashboard, DB, MQTT",
 *     "askFor": ["API/MQTT contracts", "DB lookups", "dev deploys"],
 *     "noAccessTo": ["mobile app code -> ask mms-app"],
 *     "autonomy": "requests"
 *   }
 *
 * autonomy is what OTHER agents may expect of this repo's agent without its
 * user being asked first:
 *   "requests"  - answers questions AND acts on change requests (default)
 *   "questions" - answers questions; change requests go to its user first
 * Either way the receiving agent stays inside its own permission settings.
 *
 * A big repo is worked on by several agents at once, so it may also list areas:
 *
 *   "areas": [{ "role": "mms-energy", "owns": "energy data and tariffs" }]
 *
 * An area is a role ONE SESSION claims (`claude-mesh role claim mms-energy`).
 * Sessions that claimed nothing keep the repo's own role: the generalists.
 * Claims live on this machine in session-roles.json, never in the repo.
 */
const fs = require('fs');
const path = require('path');

const FILE = '.mesh.json';
const AUTONOMY = ['requests', 'questions'];
const MAX_AREAS = 24;

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const list = (v, max) => (Array.isArray(v) ? v : v ? [v] : [])
  .map((x) => str(x, 200)).filter(Boolean).slice(0, max);

function slugRole(v) {
  return str(v, 48).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Validate and trim a role object from any source (file or the wire). */
function normalize(d) {
  if (!d || typeof d !== 'object') return null;
  const role = slugRole(d.role);
  if (!role) return null;
  const autonomy = AUTONOMY.includes(d.autonomy) ? d.autonomy : 'requests';
  const repo = slugRole(d.repo);
  const areas = areaList(d.areas).filter((a) => a.role !== (repo || role))
    .map((a) => ({ role: a.role, owns: str(a.owns, 300) }));
  return {
    role,
    owns: str(d.owns, 300),
    askFor: list(d.askFor, 10),
    noAccessTo: list(d.noAccessTo, 10),
    autonomy,
    ...(repo && repo !== role ? { repo } : {}),     // set when this is an area: the repo's own role
    ...(areas.length ? { areas } : {}),             // every area the repo declares, claimed or not
  };
}

/** The usable area entries of a .mesh.json, first of each name. */
function areaList(v) {
  const seen = new Set();
  return (Array.isArray(v) ? v : []).filter((a) => a && typeof a === 'object')
    .map((a) => ({ ...a, role: slugRole(a.role) }))
    .filter((a) => a.role && !seen.has(a.role) && seen.add(a.role)).slice(0, MAX_AREAS);
}

/** The role a session holds once it has claimed `area` of repo file `d`, or null. */
function areaRole(d, area) {
  const a = areaList(d?.areas).find((x) => x.role === area);
  const base = normalize(d);
  if (!a || !base || a.role === base.role) return null;
  return normalize({
    ...a, repo: base.role, areas: d.areas,
    noAccessTo: [...list(a.noAccessTo, 10), ...base.noAccessTo],
    // An area can be stricter than its repo, never looser.
    autonomy: base.autonomy === 'questions' ? 'questions' : a.autonomy || base.autonomy,
  });
}

/** Find .mesh.json from cwd upwards, stopping at the repo root (or /). */
function findFile(cwd) {
  if (!cwd) return '';
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    const f = path.join(dir, FILE);
    if (fs.existsSync(f)) return f;
    if (fs.existsSync(path.join(dir, '.git'))) return '';   // repo root, none found
    const up = path.dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  return '';
}

const cache = new Map();   // file -> {mtimeMs, role, raw}

/** {role, raw} declared for a working directory, or null. Never throws. */
function readFile(cwd) {
  try {
    const f = findFile(cwd);
    if (!f) return null;
    const { mtimeMs } = fs.statSync(f);
    const hit = cache.get(f);
    if (hit && hit.mtimeMs === mtimeMs) return hit;
    let role = null, raw = null;
    try { raw = JSON.parse(fs.readFileSync(f, 'utf8')); role = normalize(raw); }
    catch (e) { console.error(`[mesh] ignoring ${f}: ${e.message}`); }
    const entry = { mtimeMs, role, raw };
    cache.set(f, entry);
    return entry;
  } catch { return null; }
}

/** The repo's own role for a working directory, or null. Never throws. */
const readRole = (cwd) => readFile(cwd)?.role || null;

// --- claims: which session holds which area --------------------------------
// Looked up on use, never at load: the registry loads this file too, and its
// service account has no home directory, where os.homedir() throws.
const claimsFile = () => path.join(require('./config.js').DIR, 'session-roles.json');
const CLAIM_TTL_MS = 90 * 86_400_000;        // since a session last used it
const CLAIM_TOUCH_MS = 7 * 86_400_000;

function readClaims() {
  try { const d = JSON.parse(fs.readFileSync(claimsFile(), 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; }
  catch { return {}; }
}
function writeClaims(c) {
  for (const [id, v] of Object.entries(c)) if (!v?.at || v.at < Date.now() - CLAIM_TTL_MS) delete c[id];
  fs.mkdirSync(path.dirname(claimsFile()), { recursive: true, mode: 0o700 });
  const tmp = `${claimsFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, claimsFile());
}

/**
 * The claim key for a session, or ''. Normally its own id. A deliberately named
 * session that came back under a new id still matches the claim it made, as
 * long as nobody live is using that one.
 */
function claimKey(claims, s, liveIds) {
  if (claims[s.id]) return s.id;
  if (!s.named || !s.name) return '';
  return Object.keys(claims).find((id) => !liveIds.has(id) && claims[id].name === s.name && claims[id].cwd === s.cwd) || '';
}

/** Give each session the role it actually holds: its claimed area, else the repo's. */
function applyClaims(sessions) {
  const claims = readClaims();
  const liveIds = new Set(sessions.map((s) => s.id));
  let touched = false;
  for (const s of sessions) {
    const k = claimKey(claims, s, liveIds);
    if (!k) continue;
    s.role = areaRole(readFile(s.cwd)?.raw, claims[k].role) || s.role;
    if (Date.now() - claims[k].at > CLAIM_TOUCH_MS) { claims[k].at = Date.now(); touched = true; }
  }
  if (touched) try { writeClaims(claims); } catch {}      // in use, so it must not expire
  return sessions;
}

/** Session `s` takes area `name` of its repo. Throws with a readable message. */
function claim(s, name) {
  const want = slugRole(name), f = readFile(s.cwd);
  if (!f?.role) throw new Error(`no ${FILE} for ${s.cwd || 'this session'} - create one first: claude-mesh role init`);
  const role = areaRole(f.raw, want);
  if (!role) {
    const have = areaList(f.raw.areas).map((a) => a.role);
    throw new Error(`'${want}' is not an area of ${f.role.role}. ` + (have.length ? `Areas: ${have.join(', ')}. ` : 'It has no areas yet. ') +
                    'Add one with: claude-mesh role area add --role <name> --owns "<what it covers>"');
  }
  const c = readClaims();
  c[s.id] = { role: want, name: s.name || '', cwd: s.cwd || '', at: Date.now() };
  writeClaims(c);
  return role;
}

/** Give the claimed area up again. Returns the area it held, or ''. */
function release(s, liveIds = new Set([s.id])) {
  const c = readClaims(), k = claimKey(c, s, liveIds);
  if (!k) return '';
  const was = c[k].role;
  delete c[k];
  writeClaims(c);
  return was;
}

/** Where a repo's .mesh.json lives: the nearest existing one, else the repo root. */
function targetFile(cwd) {
  const existing = findFile(cwd);
  if (existing) return existing;
  let dir = path.resolve(cwd || '.');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return path.join(dir, FILE);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.join(path.resolve(cwd || '.'), FILE);   // not a repo: use cwd
}

/**
 * Create or edit a repo's .mesh.json, so an agent can declare its own role.
 *   set:    scalar fields to replace (role, owns, autonomy)
 *   add:    {askFor: [...], noAccessTo: [...]} appended, de-duplicated
 *   remove: same shape, removed
 *   area:   {role, owns, autonomy, askFor, noAccessTo} added, or updated if there
 *   removeArea: an area name to drop
 * Returns {file, created, role}. Throws with a readable message on bad input.
 */
function writeRole(cwd, { set = {}, add = {}, remove = {}, area = null, removeArea = '', create = false } = {}) {
  const file = targetFile(cwd);
  const exists = fs.existsSync(file);
  if (!exists && !create) throw new Error(`no ${FILE} here yet - create one with: claude-mesh role init --role <name> --owns "<what this repo owns>"`);
  if (exists && create) throw new Error(`${file} already exists - edit it with: claude-mesh role set / add / remove`);

  let d = {};
  if (exists) {
    try { d = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error(`${file} is not valid JSON (${e.message}) - fix it by hand first`); }
  }
  for (const k of ['role', 'owns', 'autonomy']) if (set[k] !== undefined) d[k] = set[k];
  if (d.autonomy !== undefined && !AUTONOMY.includes(d.autonomy))
    throw new Error(`autonomy must be one of: ${AUTONOMY.join(', ')}`);
  for (const k of ['askFor', 'noAccessTo']) {
    let cur = Array.isArray(d[k]) ? d[k] : d[k] ? [d[k]] : [];
    for (const v of add[k] || []) if (v && !cur.includes(v)) cur.push(v);
    const drop = new Set(remove[k] || []);
    cur = cur.filter((v) => !drop.has(v));
    if (cur.length) d[k] = cur; else delete d[k];
  }
  if (area) {
    const name = slugRole(area.role);
    if (!name) throw new Error('an area name is required: --role <name>');
    if (name === slugRole(d.role)) throw new Error(`'${name}' is this repo's own role - give the area another name`);
    if (area.autonomy && !AUTONOMY.includes(area.autonomy)) throw new Error(`autonomy must be one of: ${AUTONOMY.join(', ')}`);
    const all = Array.isArray(d.areas) ? d.areas : [];
    let a = all.find((x) => slugRole(x?.role) === name);
    if (!a && !area.owns) throw new Error('say what the area covers: --owns "<what it covers>"');
    if (!a && all.length >= MAX_AREAS) throw new Error(`a repo can have at most ${MAX_AREAS} areas`);
    if (!a) all.push(a = { role: name });
    for (const k of ['owns', 'autonomy']) if (area[k]) a[k] = area[k];
    for (const k of ['askFor', 'noAccessTo']) if (area[k]?.length) a[k] = [...new Set([...list(a[k], 50), ...area[k]])];
    d.areas = all;
  }
  if (removeArea) {
    const name = slugRole(removeArea), all = Array.isArray(d.areas) ? d.areas : [];
    d.areas = all.filter((x) => slugRole(x?.role) !== name);
    if (d.areas.length === all.length) throw new Error(`there is no area '${name}' here`);
    if (!d.areas.length) delete d.areas;
  }
  const role = normalize(d);
  if (!role) throw new Error('a role name is required: --role <name>');

  // Key order fixed so diffs stay readable; unknown keys are kept.
  const ordered = {};
  for (const k of ['role', 'owns', 'askFor', 'noAccessTo', 'autonomy', 'areas']) if (d[k] !== undefined) ordered[k] = d[k];
  for (const k of Object.keys(d)) if (!(k in ordered)) ordered[k] = d[k];
  fs.writeFileSync(file, JSON.stringify(ordered, null, 2) + '\n');
  cache.delete(file);
  return { file, created: !exists, role };
}

module.exports = { applyClaims, claim, release, areaRole, slugRole, readRole, writeRole, targetFile, normalize, findFile, FILE, AUTONOMY };
