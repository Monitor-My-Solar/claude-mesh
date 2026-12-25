'use strict';
/** .mesh.json: discovery, validation, and the envelope's autonomy line. */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { test, run, assert } = require('./helpers.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-role-'));
process.env.MESH_CONFIG_DIR = path.join(tmp, 'cfg');   // claims are written there; must precede the require
const { readRole, normalize, writeRole, claim, release, applyClaims } = require('../src/role.js');
const repo = path.join(tmp, 'repo');
fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });

test('finds .mesh.json from a subdirectory of the repo', () => {
  fs.writeFileSync(path.join(repo, '.mesh.json'), JSON.stringify({ role: 'MMS Web', owns: 'backend' }));
  const r = readRole(path.join(repo, 'src', 'deep'));
  assert.strictEqual(r.role, 'mms-web');
  assert.strictEqual(r.autonomy, 'requests', 'defaults to accepting change requests');
});

test('stops at the repo root rather than using a parent directory file', () => {
  const outer = path.join(tmp, 'outer');
  fs.mkdirSync(path.join(outer, 'inner', '.git'), { recursive: true });
  fs.writeFileSync(path.join(outer, '.mesh.json'), JSON.stringify({ role: 'wrong' }));
  assert.strictEqual(readRole(path.join(outer, 'inner')), null);
});

test('rejects junk and keeps fields bounded', () => {
  assert.strictEqual(normalize({ owns: 'no role' }), null);
  const r = normalize({ role: 'x', autonomy: 'anything', askFor: 'one', owns: 'y'.repeat(999) });
  assert.strictEqual(r.autonomy, 'requests');
  assert.deepStrictEqual(r.askFor, ['one']);
  assert.ok(r.owns.length <= 300);
});

test('a broken .mesh.json is ignored, not fatal', () => {
  const bad = path.join(tmp, 'bad');
  fs.mkdirSync(path.join(bad, '.git'), { recursive: true });
  fs.writeFileSync(path.join(bad, '.mesh.json'), '{ not json');
  const err = console.error; console.error = () => {};
  try { assert.strictEqual(readRole(bad), null); } finally { console.error = err; }
});

test('the envelope tells the recipient what its role lets it do', () => {
  process.env.MESH_REGISTRY = 'http://127.0.0.1:1';
  const { envelopeFor } = require('../src/relay.js');
  const base = { id: 'abc', from: 'g/a', fromAddr: 'g/a', intent: 'request', body: 'do it' };
  const open = envelopeFor({ ...base, toRole: { role: 'mms-app', owns: 'the app', autonomy: 'requests' } });
  assert.ok(/YOUR ROLE: mms-app - owns the app.*act on change requests/.test(open), open);
  const strict = envelopeFor({ ...base, toRole: { role: 'infra', autonomy: 'questions' } });
  assert.ok(/check with your user before acting/.test(strict), strict);
  assert.ok(!/YOUR ROLE/.test(envelopeFor(base)), 'no role, no role line');
});

test('role init creates the file at the repo root, then add/set/remove edit it', () => {
  const { writeRole } = require('../src/role.js');
  const r2 = path.join(tmp, 'r2');
  fs.mkdirSync(path.join(r2, '.git'), { recursive: true });
  fs.mkdirSync(path.join(r2, 'pkg'), { recursive: true });
  assert.throws(() => writeRole(path.join(r2, 'pkg'), { add: { askFor: ['x'] } }), /no \.mesh\.json here yet/);
  const made = writeRole(path.join(r2, 'pkg'), { create: true, set: { role: 'mms-app', owns: 'app' } });
  assert.strictEqual(made.file, path.join(r2, '.mesh.json'), 'lands at the repo root, not the subdir');
  writeRole(r2, { add: { askFor: ['flows', 'flows'], noAccessTo: ['db -> ask mms-web'] } });
  writeRole(r2, { add: { askFor: ['builds'] } });
  writeRole(r2, { set: { autonomy: 'questions' }, remove: { askFor: ['flows'] } });
  const d = JSON.parse(fs.readFileSync(made.file, 'utf8'));
  assert.deepStrictEqual(d.askFor, ['builds']);
  assert.deepStrictEqual(d.noAccessTo, ['db -> ask mms-web']);
  assert.strictEqual(d.autonomy, 'questions');
  assert.strictEqual(readRole(r2).autonomy, 'questions', 'readers see the edit at once');
  assert.throws(() => writeRole(r2, { create: true, set: { role: 'y' } }), /already exists/);
  assert.throws(() => writeRole(r2, { set: { autonomy: 'yolo' } }), /autonomy must be/);
});

// --- areas and per-session claims ---------------------------------------------
const big = path.join(tmp, 'big');
fs.mkdirSync(path.join(big, '.git'), { recursive: true });
const sess = (id, name, extra = {}) => ({ id, name, slug: name, named: true, cwd: big, role: readRole(big), ...extra });

test('areas: added, updated and removed in .mesh.json', () => {
  writeRole(big, { create: true, set: { role: 'mms-web', owns: 'everything', autonomy: 'questions' }, add: { noAccessTo: ['app -> ask mms-app'] } });
  writeRole(big, { area: { role: 'MMS Energy', owns: 'tariffs', askFor: ['prices'], autonomy: 'requests' } });
  writeRole(big, { area: { role: 'mms-frontend', owns: 'dashboard' } });
  writeRole(big, { area: { role: 'mms-energy', askFor: ['prices', 'graphs'] } });
  const d = JSON.parse(fs.readFileSync(path.join(big, '.mesh.json'), 'utf8'));
  assert.deepStrictEqual(d.areas.map((a) => a.role), ['mms-energy', 'mms-frontend']);
  assert.deepStrictEqual(d.areas[0].askFor, ['prices', 'graphs']);
  assert.throws(() => writeRole(big, { area: { role: 'mms-web', owns: 'x' } }), /own role/);
  assert.throws(() => writeRole(big, { area: { role: 'new-one' } }), /what the area covers/);
  assert.throws(() => writeRole(big, { removeArea: 'nope' }), /no area/);
  assert.deepStrictEqual(readRole(big).areas.map((a) => a.role), ['mms-energy', 'mms-frontend']);
});

test('claims: two sessions in one folder hold different roles; the rest stay generalists', () => {
  claim(sess('s1', 'one'), 'mms-energy');
  claim(sess('s2', 'two'), 'mms-frontend');
  const [a, b, c] = applyClaims([sess('s1', 'one'), sess('s2', 'two'), sess('s3', 'three')]);
  assert.deepStrictEqual([a, b, c].map((s) => s.role.role), ['mms-energy', 'mms-frontend', 'mms-web']);
  assert.strictEqual(a.role.repo, 'mms-web');
  assert.strictEqual(c.role.repo, undefined);
  assert.deepStrictEqual(a.role.noAccessTo, ['app -> ask mms-app'], 'the repo\'s limits still apply');
});

test('claims: an area cannot be more permissive than its repo', () => {
  assert.strictEqual(applyClaims([sess('s1', 'one')])[0].role.autonomy, 'questions');
});

test('claims: only declared areas can be claimed', () => {
  assert.throws(() => claim(sess('s3', 'three'), 'mms-app'), /not an area of mms-web.*mms-energy, mms-frontend/);
  assert.throws(() => claim(sess('s3', 'three', { cwd: tmp }), 'mms-energy'), /no \.mesh\.json/);
});

test('claims: survive a rename and a resume under a new id, but are never shared with a live session', () => {
  assert.strictEqual(applyClaims([sess('s1', 'renamed')])[0].role.role, 'mms-energy');
  assert.strictEqual(applyClaims([sess('s1-resumed', 'one')])[0].role.role, 'mms-energy');
  const both = applyClaims([sess('s1', 'one'), sess('s9', 'one')]);
  assert.deepStrictEqual(both.map((s) => s.role.role), ['mms-energy', 'mms-web']);
  assert.strictEqual(applyClaims([sess('s8', 'one', { named: false })])[0].role.role, 'mms-web', 'a guessed name proves nothing');
});

test('claims: one in use never expires; one abandoned for 90 days is dropped', () => {
  const file = path.join(process.env.MESH_CONFIG_DIR, 'session-roles.json'), old = Date.now() - 89 * 86_400_000;
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  d.s1.at = old; d.dead = { role: 'mms-energy', name: 'dead', cwd: big, at: Date.now() - 91 * 86_400_000 };
  fs.writeFileSync(file, JSON.stringify(d));
  assert.strictEqual(applyClaims([sess('s1', 'one')])[0].role.role, 'mms-energy');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(after.s1.at > Date.now() - 60_000, 'the claim in use was not refreshed');
  assert.strictEqual(after.dead, undefined);
});

test('claims: released, or dropped when the area is gone', () => {
  assert.strictEqual(release(sess('s1', 'one')), 'mms-energy');
  assert.strictEqual(applyClaims([sess('s1', 'one')])[0].role.role, 'mms-web');
  writeRole(big, { removeArea: 'mms-frontend' });
  assert.strictEqual(applyClaims([sess('s2', 'two')])[0].role.role, 'mms-web');
});

test('CLI: a session claims an area for itself, and for another by name', () => {
  const { spawnSync } = require('child_process');
  const dir = path.join(tmp, 'sessions'); fs.mkdirSync(dir);
  const socks = ['a', 'b'].map((n, i) => {
    const sock = path.join(tmp, `${n}.sock`); fs.writeFileSync(sock, '');
    fs.writeFileSync(path.join(dir, `${i}.json`), JSON.stringify({ pid: process.pid, sessionId: `cli-${n}`, cwd: big,
      name: `agent ${n}`, nameSource: 'user', messagingSocketPath: sock }));
    return sock;
  });
  const cli = (...a) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'claude-mesh'), 'role', ...a], { cwd: big, encoding: 'utf8',
      env: { ...process.env, CLAUDE_SESSIONS_DIR: dir, CLAUDE_CODE_MESSAGING_SOCKET: socks[0], CODEX_HOME: path.join(tmp, 'nocodex') } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const add = cli('area', 'add', '--role', 'mms-support', '--owns', 'bug reports');
  assert.strictEqual(add.code, 0, add.out);
  const mine = cli('claim', 'mms-energy');
  assert.ok(mine.code === 0 && /agent-a now holds mms-energy \(an area of mms-web\)/.test(mine.out), mine.out);
  const other = cli('claim', 'mms-support', '--session', 'agent-b');
  assert.ok(/agent-b now holds mms-support/.test(other.out), other.out);
  assert.ok(/not an area/.test(cli('claim', 'made-up').out));
  assert.ok(/agent-a no longer holds mms-energy/.test(cli('release').out));
});

run('roles (.mesh.json)').then((f) => process.exit(f ? 1 : 0));
