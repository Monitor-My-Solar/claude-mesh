'use strict';
/** Pins held for hours without a word: the holder is asked, a few times, and then the team's leader hears of it. */
process.env.MESH_PIN_LATE_MS = '1000'; process.env.MESH_PIN_REMIND_MS = '9999999';
const { test, run, assert } = require('./helpers.js'); const { createPins } = require('../src/pins.js');

/** A board with its own clock. */
function board(teams = []) {
  const peers = new Map(), sent = [], real = Date.now, start = real(); let at = 0; Date.now = () => start + at;
  const put = (name, x = {}) => peers.set(name, { key: name, name, group: 'box', sessionId: `s-${name}`, uuid: `u-${name}`, version: '0.17.0', status: 'busy', seen: start, ...x });
  const b = createPins({ peers, roles: new Map(), enqueue: (m) => sent.push(m), persist() {}, record() {} }); b.restore({ seq: 0, pins: [], teams });
  ['a', 'w', 'lead'].forEach((n) => put(n));
  const held = (title, who = 'w') => { const { pin } = b.create({ to: `box/${who}`, title }, { peer: peers.get('a') }); const r = b.claim(pin.id, peers.get(who)); assert.ok(r.pin, r.error); return pin.id; };
  return { b, peers, put, held, end: () => { Date.now = real; }, after(ms) { at += ms; sent.length = 0; b.tick(); return sent.filter((m) => /without any word|said nothing/.test(m.body)); } };
}

test('one message for all of an agent\'s silent pins, again after as long, and a note starts the clock again', () => {
  const t = board(); try {
    const x = t.held('one'), y = t.held('two'); assert.strictEqual(t.after(900).length, 0, 'too early');
    let m = t.after(200); assert.strictEqual(m.length, 1); assert.ok(m[0].to === 'w' && m[0].body.includes(x) && m[0].body.includes(y) && !m[0].approved && /not an approval/.test(m[0].body), m[0].body);
    assert.strictEqual(t.after(500).length, 0, 'not at every tick');
    t.b.note(x, t.peers.get('w'), 'waiting for the user'); m = t.after(600); assert.ok(m.length === 1 && m[0].body.includes(y) && !m[0].body.includes(`${x} `), 'the one with a note is left alone');
    assert.strictEqual(t.after(300).length, 0); m = t.after(200); assert.ok(m.length === 1 && m[0].body.includes(x), 'silent again');
    assert.deepStrictEqual(t.b.toJSON().pins.map((p) => p.late.n), [1, 2], 'one that is only listed along is not counted again');
  } finally { t.end(); }
});

test('not while it is asking its user something; and handed-in or open pins are not its business', () => {
  const t = board(); try {
    const x = t.held('one'); t.peers.get('w').status = 'waiting'; assert.strictEqual(t.after(5000).length, 0); t.peers.get('w').status = 'idle'; assert.strictEqual(t.after(10).length, 1);
    t.b.submit(x, t.peers.get('w'), 'done'); assert.strictEqual(t.after(5000).length, 0);
  } finally { t.end(); }
});

test('after three times it stops, and the leader of its team is told once', () => {
  const t = board([{ id: 'T1', name: 'NADB', by: 'zak', lead: { kind: 'agent', name: 'box/lead', uuid: 'u-lead' }, members: [{ kind: 'agent', name: 'box/w', uuid: 'u-w' }], told: ['s-w', 's-lead'] }]); try {
    const x = t.held('one'); for (const n of [1, 2]) assert.deepStrictEqual(t.after(1100).map((m) => m.to), ['w'], `time ${n}`);
    const m = t.after(1100); assert.deepStrictEqual(m.map((y) => y.to), ['w', 'lead']); assert.ok(m[1].body.includes(x) && /said nothing/.test(m[1].body)); assert.strictEqual(t.after(9000).length, 0, 'no nagging');
    const kept = JSON.parse(JSON.stringify(t.b.toJSON())); t.b.restore(kept); assert.strictEqual(t.after(9000).length, 0, 'also after a restart');
    t.b.note(x, t.peers.get('w'), 'still here'); assert.strictEqual(t.after(1100).length, 1, 'a note starts over');
  } finally { t.end(); }
});

run('late pins');
