'use strict';
/** Teams: a leader signs off its members' work, and what that can never stand for. And the clock agents are given. */
const os = require('os'), fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const { test, run, assert, sleep, until } = require('./helpers.js');

const TOKEN = 'test-token-0123456789', PW = 'correct horse 1', ROOT = path.join(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-teams-'));
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'), MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_TOKEN: TOKEN, MESH_CONFIG_DIR: path.join(tmp, 'cfg'), MESH_PIN_TICK_MS: '50', MESH_PIN_LEAD_MS: '400', MESH_RATE_MAX: '1000', MESH_PAIR_MAX: '1000' });
// Who the pin board calls the user for.
const P = require('../src/pins.js'), called = [], make = P.createPins; P.createPins = (o) => make({ ...o, onUser: (pin, from) => { called.push([pin.id, from]); o.onUser(pin, from); } });
const { createRegistry } = require('../src/registry.js'), { stamp, span } = require('../src/time.js');
let base, server, cookie;
const ids = require('../src/identity.js'), call = async (p, o = {}) => { const r = await ids.call({ registry: base, token: TOKEN, relayId: 'box' }, p, o); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const post = (p, b) => call(p, { method: 'POST', body: JSON.stringify(b) });
const reg = (n, r, x = {}) => post('/register', { name: n, group: 'box', relay: 'box', sessionId: `sid-${n}`, status: 'idle', named: true, version: '0.16.0+t', keyed: true, agentKey: ids.agentKey(`sid-${n}`).pub, socket: '/x', token: 'x', ...(r ? { role: { role: r, owns: 'x' } } : {}), ...x });
const mail = async () => { const m = (await call('/inbox?relay=box&wait=0.01')).body.messages || []; for (const x of m) x.to = x.to.split('\u0001')[0]; if (m.length) await post('/ack', { ids: m.map((x) => x.id) }); return m; };
const act = async (a, from, id, x = {}) => { const r = await post(`/pins/${a}`, { from: `box/${from}`, id, ...x }); return { status: r.status, error: r.body.error, pin: r.body.pin, brief: r.body.brief }; };
const pin = async (from, to, title = 'slow query') => (await act('add', from, '', { to, title, body: 'details' })).pin.id;
const show = async (id) => (await call(`/pins?id=${id}`)).body.pin;
const form = async (p, f, c = cookie) => { const r = await fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(c ? { Cookie: c } : {}) }, body: new URLSearchParams(f) }); return { status: r.status, headers: r.headers, text: await r.text() }; };
const seen = async () => (await call('/peers')).body.peers.map((p) => p.uuid).join(' '), team = async (f) => form('/teams', { action: 'add', password: PW, name: 'NADB', lead: 'db-lead', members: 'db, box/bench', seen: await seen(), ...f });
const to = (l, n) => l.filter((m) => m.to === n);      // mail() drops the machine the registry files a chat under

test('only a signed-in person with the password can make a team', async () => {
  const s = await form('/setup', { username: 'zak', password: PW }, ''); cookie = s.headers.get('set-cookie').split(';')[0];
  await reg('lead', 'db-lead'); await reg('worker', 'db'); await reg('bench'); await reg('other', 'web');
  assert.ok(/login/.test((await form('/teams', { action: 'add', password: PW }, '')).headers.get('location')));
  const t = await fetch(`${base}/teams`, { method: 'POST', redirect: 'manual', headers: { 'X-Mesh-Token': TOKEN } }); assert.strictEqual(t.status, 302);
  assert.ok((await team({ password: 'no' })).text.includes('Wrong password')); assert.ok((await team({ members: 'box' })).text.includes('whole machine')); assert.ok((await team({ members: 'db-lead' })).text.includes('besides the leader'));
  const id = await pin('bench', 'db'); await act('claim', 'worker', id); await act('submit', 'worker', id, { body: 'x' }); assert.strictEqual((await act('approve', 'lead', id)).status, 403);
  await mail(); assert.ok((await team({ about: 'worker fixes, bench measures' })).text.includes('NADB is set up'));
  const told = (await mail()).filter((m) => m.body.includes('put you in the team')); assert.deepStrictEqual(told.map((m) => m.to).sort(), ['bench', 'lead', 'worker']); assert.ok(told.every((m) => m.body.includes('  | worker fixes, bench measures') && !m.approved) && /You LEAD it/.test(to(told, 'lead')[0].body) && /db-lead leads it/.test(to(told, 'worker')[0].body));
  await reg('late', 'db', { status: 'busy' }); let j; await until(async () => (j = await mail()).length, { timeout: 2000 }); assert.ok(j.length === 1 && j[0].to === 'late'); await reg('late', 'db', { status: 'busy' }); await sleep(150); assert.strictEqual((await mail()).length, 0, 'told only once'); await post('/deregister', { name: 'late' });
  assert.strictEqual((await act('approve', 'lead', id)).status, 409, 'work already waiting for the user must stay with the user'); await mail();
});

test('fault -> leader -> worker -> back -> fixed -> accepted, without the user', async () => {
  const id = await pin('bench', 'db-lead'); let [m] = to(await mail(), 'lead'); assert.ok(m.body.includes(`pin assign ${id}`) && /You lead this team/.test(m.body) && m.body.includes('Written: '), m.body);
  assert.strictEqual((await act('assign', 'other', id, { to: 'db' })).status, 403); assert.strictEqual((await act('assign', 'worker', id, { to: 'bench' })).status, 403);
  assert.ok(/not in your team/.test((await act('assign', 'lead', id, { to: 'web' })).error));
  const a = await act('assign', 'lead', id, { to: 'db', body: 'look at the index' }); assert.ok(a.pin && a.pin.to === 'db', a.error); [m] = to(await mail(), 'worker'); assert.ok(/look at the index/.test(m.body) && /unless your leader accepts/.test(m.body) && !m.body.includes('pin assign'), m.body);
  await act('claim', 'worker', id); const s = await act('submit', 'worker', id, { body: 'added an index' }); assert.strictEqual(s.pin.lead, 'db-lead'); const l = await mail(); assert.ok(to(l, 'lead').length === 1 && /pin approve/.test(l[0].body) && l[0].body.includes('  | added an index'));
  for (const w of ['worker', 'bench', 'other']) assert.strictEqual((await act('approve', w, id)).status, 403);
  await act('back', 'lead', id, { body: 'no test' }); [m] = to(await mail(), 'worker'); assert.ok(/  \| no test/.test(m.body)); await act('submit', 'worker', id, { body: 'test added' }); await mail();
  const ok = await act('approve', 'lead', id, { body: 'good' }); assert.strictEqual(ok.pin.state, 'done', ok.error); const e = await mail();
  assert.ok(to(e, 'worker').length === 1 && to(e, 'bench').length === 1); for (const x of e) assert.ok(!x.approved && !/user "?\w*"? ?APPROVED|Your user APPROVED/.test(x.body), x.body);
});

test('the leader can move a pin a member already has, and close what is not needed; not the user\'s, and not another team\'s', async () => {
  const id = await pin('bench', 'db-lead'); await act('assign', 'lead', id, { to: 'db' }); assert.ok((await act('claim', 'worker', id)).pin); await mail();
  assert.strictEqual((await act('assign', 'lead', id, { to: 'db' })).status, 409, 'it is already there'); assert.strictEqual((await act('assign', 'other', id, { to: 'box/bench' })).status, 403);
  const a = await act('assign', 'lead', id, { to: 'box/bench', body: 'you have the rig' }); assert.strictEqual(a.pin?.to, 'box/bench', a.error); let l = await mail(); assert.ok(to(l, 'worker').some((m) => /STOP work on it/.test(m.body) && m.body.includes('you have the rig')) && to(l, 'bench').length === 1);
  assert.strictEqual((await act('submit', 'worker', id, { body: 'late' })).status, 409, 'the old holder cannot hand it in'); await act('claim', 'bench', id);
  for (const w of ['bench', 'worker', 'other']) assert.strictEqual((await act('close', w, id, { body: 'x' })).status, 403); assert.strictEqual((await act('close', 'lead', id)).status, 400, 'needs a reason'); await mail();
  assert.strictEqual((await act('close', 'lead', id, { body: 'fixed upstream' })).pin.state, 'closed'); l = await mail(); assert.ok(to(l, 'bench').some((m) => /CLOSED/.test(m.body)) && to(l, 'bench').some((m) => /closed by box\/lead/.test(m.body)) && l.every((m) => !m.approved)); assert.strictEqual((await act('close', 'lead', id, { body: 'x' })).status, 409);
  // Handed in: the leader can give it to someone else, or close it.
  const r = await pin('bench', 'db'); await act('claim', 'worker', r); await act('submit', 'worker', r, { body: 'half' }); assert.ok((await act('assign', 'lead', r, { to: 'box/bench' })).pin); await act('claim', 'bench', r); await act('submit', 'bench', r, { body: 'done' }); assert.strictEqual((await act('close', 'lead', r, { body: 'dropped' })).pin.state, 'closed');
  // Nobody else's work: another repo's pins are out of reach, unless the team wrote them and nobody has started.
  const o = await pin('other', 'web'); assert.strictEqual((await act('close', 'lead', o, { body: 'x' })).status, 403); assert.strictEqual((await act('assign', 'lead', o, { to: 'db' })).status, 409);
  const w = await pin('bench', 'web'); await act('claim', 'other', w); assert.strictEqual((await act('close', 'lead', w, { body: 'x' })).status, 403, 'someone outside has started'); await act('release', 'other', w); assert.strictEqual((await act('close', 'lead', w, { body: 'x' })).pin.state, 'closed');
  // What the user pinned: only they close it, and the leader can ask, even while a member has it.
  await form('/board', { to: 'db', title: 'User wish', body: 'x', password: PW }); const u = (await call('/pins')).body.pins.find((p) => p.title === 'User wish').id; await act('claim', 'worker', u); assert.ok(/only your user/.test((await act('close', 'lead', u, { body: 'x' })).error)); await mail();
  const n = called.length, q = await act('ask-user', 'lead', u, { body: 'no longer needed?' }); assert.strictEqual(q.pin?.state, 'review', q.error); assert.strictEqual(called.length, n + 1); assert.ok(to(await mail(), 'worker').some((m) => /STOP/.test(m.body))); assert.strictEqual((await act('close', 'lead', u, { body: 'x' })).status, 409); assert.strictEqual((await act('assign', 'lead', u, { to: 'db' })).status, 409);
  await form('/pin', { id: u, decision: 'close', password: PW }); await form('/pin', { id: o, decision: 'close', password: PW }); await mail(); called.length = 0;
});

test('the leader finishes its own team\'s pins; anyone else\'s still go to the user', async () => {
  const a = await pin('worker', 'db-lead'); await act('claim', 'lead', a); assert.strictEqual((await act('submit', 'lead', a, { body: 'done' })).pin.state, 'done');
  const b = await pin('other', 'db-lead'); await act('claim', 'lead', b); const s = await act('submit', 'lead', b, { body: 'done' }); assert.ok(s.pin.state === 'review' && !s.pin.lead); assert.ok((await act('approve', 'lead', b)).status === 409); await mail();
});

test('the page lists who can be picked; a team can be changed, and only the ones affected are told they left', async () => {
  const page = async () => (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text(); let h = await page(); for (const v of ['box/lead', 'box/worker', 'box/bench', 'box/other', 'db-lead']) assert.ok(h.includes(`name="lead" value="${v}"`) && h.includes(`name="m:${v}"`), v);
  const SEEN = await seen(), id = /name="id" value="(T[^"]+)"/.exec(h)[1], save = (f) => form('/teams', { action: 'save', id, password: PW, name: 'NADB', lead: 'box/lead', 'm:db': 'on', seen: SEEN, ...f }); await post('/deregister', { name: 'bench' });
  assert.ok((await save({ 'm:box/bench': 'on', 'm:box/lead': 'on', 'm:box/other': 'on', 'j:box/other': 'web <b>pages</b>', 'j:box/lead': 'decides' })).text.includes('is set up')); h = await page(); assert.ok(h.includes('(web &lt;b&gt;pages&lt;/b&gt;)') && h.includes('not online right now'));
  let l = await mail(); assert.ok(to(l, 'other').some((m) => m.body.includes('Your job in it: web <b>pages</b>')) && to(l, 'lead').some((m) => /You LEAD it/.test(m.body) && /Your job in it: decides/.test(m.body)));
  assert.ok((await save({ lead: 'box/nobody' })).text.includes('no agent')); assert.ok((await form('/teams', { action: 'save', id, password: PW, name: 'NADB', lead: 'box/lead' })).text.includes('at least one member'));
  await save({ 'm:box/bench': 'on' }); l = await mail(); assert.ok(to(l, 'other').some((m) => /took you out/.test(m.body)) && !to(l, 'worker').some((m) => /took you out/.test(m.body)));
  await reg('bench'); await sleep(120); await save({ lead: 'db-lead', 'm:box/bench': 'on' }); await sleep(80); await mail();
});

test('a pin from outside the team straight to a member still goes to the user', async () => {
  const id = await pin('other', 'db'); await act('claim', 'worker', id); const s = await act('submit', 'worker', id, { body: 'done' }); assert.ok(s.pin.state === 'review' && !s.pin.lead); assert.strictEqual((await act('approve', 'lead', id)).status, 409); await mail();
});

test('what the user pinned is checked by the leader, then decided by the user', async () => {
  await form('/board', { to: 'db-lead', title: 'Add backups', body: 'x', password: PW }); const id = (await call('/pins')).body.pins.find((p) => p.title === 'Add backups').id;
  await act('claim', 'lead', id); assert.ok((await act('assign', 'lead', id, { to: 'db' })).pin); await act('claim', 'worker', id); await act('submit', 'worker', id, { body: 'backups on branch' }); assert.strictEqual((await show(id)).lead, 'db-lead');
  const ok = await act('approve', 'lead', id, { body: 'looks right' }); assert.ok(ok.pin.state === 'review' && !ok.pin.lead); await mail(); const page = await (await fetch(`${base}/pin?id=${id}`, { headers: { Cookie: cookie } })).text(); assert.ok(page.includes('checked and accepted this') && page.includes('looks right'));
  await form('/pin', { id, decision: 'approve', password: PW }); const [m] = to(await mail(), 'worker'); assert.ok(m.approved && /Your user APPROVED/.test(m.body));
});

test('a leader can pass a decision up, and work going round in circles comes up by itself', async () => {
  const a = await pin('bench', 'db'); await act('claim', 'worker', a); await act('submit', 'worker', a, { body: 'needs prod' }); assert.strictEqual((await act('ask-user', 'lead', a)).status, 400);
  const u = await act('ask-user', 'lead', a, { body: 'may we touch prod?' }); assert.ok(u.pin.state === 'review' && !u.pin.lead); assert.deepStrictEqual([called.length, called[0][0]], [1, a], 'called for the decision, and not when work was handed in'); assert.ok((await (await fetch(`${base}/pin?id=${a}`, { headers: { Cookie: cookie } })).text()).includes('may we touch prod?')); await mail();
  await form('/pin', { id: a, decision: 'approve', note: 'only on Sunday', password: PW }); const got = await mail(), l = to(got, 'lead'); assert.ok(l.length === 1 && /APPROVED/.test(l[0].body) && l[0].body.includes('only on Sunday') && !l[0].approved && to(got, 'worker')[0].approved);
  for (const [decision, word] of [['back', 'SENT BACK'], ['close', 'CLOSED']]) { const x = await pin('bench', 'db'); await act('claim', 'worker', x); await act('submit', 'worker', x, { body: 'y' }); await act('ask-user', 'lead', x, { body: 'ok?' }); await mail(); await form('/pin', { id: x, decision, note: 'no', password: PW }); assert.ok(to(await mail(), 'lead').some((m) => m.body.includes(word))); if (decision === 'back') await form('/pin', { id: x, decision: 'close', password: PW }); await mail(); }
  const b = await pin('bench', 'db'); await act('claim', 'worker', b); let r; for (let i = 0; i < 6; i++) { await act('submit', 'worker', b, { body: `try ${i}` }); r = await act('back', 'lead', b, { body: 'still wrong' }); } assert.ok(r.pin.state === 'review' && !r.pin.lead); await mail();
});

test('a leader that is away is told when it returns; the user can decide meanwhile; both survive a restart', async () => {
  await post('/deregister', { name: 'lead' }); const a = await pin('bench', 'db', 'one'); await act('claim', 'worker', a); await act('submit', 'worker', a, { body: 'one done' });
  assert.ok((await (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text()).includes('leader is not online')); await mail(); await sleep(150); assert.strictEqual((await mail()).length, 0);
  await until(async () => fs.existsSync(process.env.MESH_STATE) && fs.readFileSync(process.env.MESH_STATE, 'utf8').includes('one done'), { timeout: 5000 });
  const two = createRegistry().listen(0, '127.0.0.1'); await new Promise((r) => two.once('listening', r)); const again = await (await fetch(`http://127.0.0.1:${two.address().port}/pins?id=${a}`, { headers: { 'X-Mesh-Token': TOKEN } })).json(); two.close(); assert.strictEqual(again.pin.lead, 'db-lead');
  await reg('lead', 'db-lead'); let m; await until(async () => (m = to(await mail(), 'lead')).length, { timeout: 2000 }); assert.ok(m[0].body.includes(`pin approve ${a}`)); await form('/pin', { id: a, decision: 'approve', password: PW }); assert.strictEqual((await show(a)).state, 'done'); await mail();
});

test('a leader on an older version is not sent work it cannot sign off, and removing a team returns it to the user', async () => {
  await reg('lead', 'db-lead', { version: '0.12.0' }); const a = await pin('bench', 'db', 'two'); await act('claim', 'worker', a); await act('submit', 'worker', a, { body: 'two done' }); assert.strictEqual(to(await mail(), 'lead').length, 0);
  const page = await (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text(); assert.ok(page.includes('needs claude-mesh update')); const id = /name="id" value="(T[^"]+)"/.exec(page)[1];
  assert.ok((await form('/teams', { action: 'remove', id, password: PW })).text.includes('comes to you again')); assert.ok(to(await mail(), 'worker').some((m) => /removed the team/.test(m.body))); const p = await show(a); assert.ok(p.state === 'review' && !p.lead); assert.strictEqual((await act('approve', 'lead', a)).status, 403);
});

test('midnight is 00, not 24', () => { assert.ok(/ 00:05 /.test(new Date(2026, 5, 1, 0, 5) && stamp(new Date(2026, 5, 1, 0, 5).getTime()))); });

test('dates carry the weekday and zone; durations read naturally', () => {
  assert.ok(/^Sun 27 Dec 2026, \d\d:\d\d \S+$/.test(stamp(Date.UTC(2026, 11, 27, 12))), stamp(Date.UTC(2026, 11, 27, 12)));
  assert.deepStrictEqual([30e3, 42 * 60e3, 310 * 60e3, 76 * 3600e3].map(span), ['under a minute', '42 min', '5 h 10 min', '3 d 4 h']);
});

test('the clock hook: every prompt, then quiet for ten minutes of work, and says how long it has been', () => {
  const dir = path.join(tmp, 'a b', 'time'), f = path.join(dir, 's-1'), fire = (ev, o = {}) => { const r = spawnSync('sh', [path.join(ROOT, 'hooks/time.sh'), dir, ev], { input: JSON.stringify({ session_id: 's-1', prompt: 'x "session_id":"../../evil" y'.repeat(2000), ...o }), encoding: 'utf8' }); assert.ok(r.status === 0 && !r.stderr, r.stderr); return r.stdout; };
  const o = JSON.parse(fire('UserPromptSubmit')).hookSpecificOutput; assert.ok(o.hookEventName === 'UserPromptSubmit' && /^Current time: \w+day \d+ \w+ \d{4}, \d\d:\d\d \S+\.$/.test(o.additionalContext), o.additionalContext);
  assert.strictEqual(fire('PostToolUse'), ''); assert.ok(fire('UserPromptSubmit')); assert.deepStrictEqual(fs.readdirSync(dir), ['s-1']);
  const old = Date.now() / 1000 - 3 * 3600 - 300; fs.writeFileSync(f, String(Math.floor(old))); fs.utimesSync(f, old, old); assert.ok(/3 h 5 min since/.test(fire('PostToolUse'))); assert.strictEqual(fire('PostToolUse'), '');
  assert.strictEqual(fire('UserPromptSubmit', { session_id: '../x' }), '');
});

(async () => {
  server = createRegistry().listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`;
  const bad = await run('teams'); server.close(); process.exit(bad ? 1 : 0);
})();
