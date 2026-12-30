'use strict';
/** Finished pins never fill the board: they move to an archive, where they can still be read. */
const fs = require('fs'), os = require('os'), path = require('path');
process.env.MESH_PIN_KEEP_DONE = '5'; process.env.MESH_PIN_MAX = '8';
const { test, run, assert } = require('./helpers.js'), { createPins } = require('../src/pins.js'), { createPinArchive } = require('../src/pinarchive.js');
const board = (archive) => { const peers = new Map(['a', 'w'].map((n) => [n, { key: n, name: n, group: 'box', sessionId: `s-${n}`, version: '0.17.0', status: 'busy', seen: Date.now() }])); return { peers, b: createPins({ peers, roles: new Map(), enqueue() {}, persist() {}, record() {}, archive }) }; };
const add = (t, title) => t.b.create({ to: 'box/w', title, body: 'line one\nP3\tnot a pin' }, { peer: t.peers.get('a') }), finish = (t, id) => { const r = t.b.cancel(id, t.peers.get('a'), 'x'); assert.ok(!r.error, r.error); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-room-'));

test('more finished pins than the board holds: new ones still fit, old ones can still be read, none is lost', () => {
  const t = board(createPinArchive(dir)); for (let i = 1; i <= 40; i++) { const r = add(t, `job ${i}`); assert.ok(r.pin, r.error); finish(t, r.pin.id); t.b.tick(); }
  assert.strictEqual(t.b.list().length, 5); for (let i = 1; i <= 40; i++) assert.strictEqual(t.b.get(`p${i}`).title, `job ${i}`); assert.strictEqual(t.b.get('P41'), null); assert.strictEqual(t.b.get('../x'), null);
  assert.strictEqual(fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).mode & 0o77, 0);
  const s = JSON.parse(JSON.stringify(t.b.toJSON())), u = board(createPinArchive(dir)); u.b.restore(s); assert.strictEqual(u.b.get('P1').title, 'job 1'); assert.strictEqual(add(u, 'next').pin.id, 'P41', 'numbers are not used twice');
  assert.ok(t.b.cancel('P1', t.peers.get('a'), 'x').error, 'an archived pin cannot be changed');
});
test('only live pins count against the limit, and the refusal says so', () => {
  const t = board(createPinArchive(path.join(dir, 'b'))); for (let i = 0; i < 8; i++) assert.ok(add(t, `live ${i}`).pin); const r = add(t, 'one more'); assert.ok(r.status === 507 && /8 pins are waiting/.test(r.error)); finish(t, 'P1'); assert.ok(add(t, 'fits').pin);
});
test('an archive that cannot be written loses nothing and stops nothing', () => {
  const f = path.join(dir, 'file'); fs.writeFileSync(f, ''); const t = board(createPinArchive(path.join(f, 'x'))), e = console.error; console.error = () => {};
  try { for (let i = 1; i <= 12; i++) { const r = add(t, `job ${i}`); assert.ok(r.pin, r.error); finish(t, r.pin.id); t.b.tick(); } } finally { console.error = e; } assert.strictEqual(t.b.list().length, 12);
});
run('room on the board');
