'use strict';
/** Who is who: every trick is tried the way another machine would, holding nothing but the shared token. */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { test, run, assert } = require('./helpers.js');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-id-')), TOKEN = 'test-token-0123456789', PW = 'correct horse 1', LIB = path.join(__dirname, '../src/identity.js');
Object.assign(process.env, { MESH_STATE: `${T}/state.json`, MESH_USERS: `${T}/users.json`, MESH_GUESTS: `${T}/guests.json`, MESH_DEVICES: `${T}/devices.json`, MESH_IDENTITIES: `${T}/identities.json`, MESH_TOKEN: TOKEN, MESH_CONFIG_DIR: `${T}/home`, MESH_RATE_MAX: '900', MESH_PAIR_MAX: '900', MESH_PIN_TICK_MS: '50', MESH_RENAME_MS: '400' });
const { createRegistry } = require('../src/registry.js'), { createIdentities } = require('../src/identities.js');
/** One computer: its own keys, its own copy of the client. */
const computer = (dir, relayId) => {
  process.env.MESH_CONFIG_DIR = `${T}/${dir}`; for (const f of ['../src/config.js', '../src/identity.js']) delete require.cache[require.resolve(f)];
  const ids = require('../src/identity.js'), conf = () => ({ registry: base, token: TOKEN, relayId });
  const keyed = (f) => { process.env.MESH_CONFIG_DIR = `${T}/${dir}`; delete require.cache[require.resolve('../src/config.js')]; return f(); };
  const call = async (p, d, sid) => { const r = await keyed(() => ids.call(conf(), p, d === undefined ? {} : { method: 'POST', body: JSON.stringify(d) }, sid)); return { ...await r.json().catch(() => ({})), status: r.status }; };
  return { ids, call, conf, print: () => keyed(() => ids.fingerprint()), pub: (sid) => keyed(() => ids.agentKey(sid).pub), headers: (...a) => keyed(() => ids.headers(conf(), ...a)),
    reg: (name, x = {}) => call('/register', { ...keyed(() => ids.registration({ slug: name, id: x.sessionId || `sid-${dir}-${name}`, status: 'idle', named: true, kind: 'claude', route: { socket: '/x', token: `secret-${name}` } }, { ...conf(), group: x.group || relayId }, { keyed: true })), ...x }) };
};
let base, cookie; const A = computer('a', 'alpha'), E = computer('e', 'evil'), sidA = (n) => `sid-a-${n}`;
const plain = async (p, d, h = {}) => { const r = await fetch(base + p, { method: d === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Mesh-Token': TOKEN, ...h }, body: d === undefined ? undefined : typeof d === 'string' ? d : JSON.stringify(d) }); return { ...await r.json().catch(() => ({})), status: r.status }; };
const form = async (p, f) => (await fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie }, body: new URLSearchParams({ password: PW, ...f }) })).text();
const at = (g, n) => async () => (await plain('/peers')).peers.find((p) => p.group === g && p.name === n);
const peer = async (n) => (await plain('/peers')).peers.find((p) => p.name === n);
const mail = async (c, relay) => { const { messages = [] } = await c.call(`/inbox?relay=${relay}&wait=0.01`); if (messages.length) await c.call('/ack', { ids: messages.map((m) => m.id) }); return messages; };

test('an agent gets one UUID and keeps it through a rename and a restart of the registry', async () => {
  await A.reg('lead'); const one = await peer('lead'); assert.ok(/^[0-9a-f-]{36}$/.test(one.uuid) && one.verified);
  await A.reg('boss', { sessionId: sidA('lead') }); assert.strictEqual((await peer('boss')).uuid, one.uuid); await A.call('/deregister', { name: 'boss' }); await A.reg('lead');
  const again = createIdentities(`${T}/identities.json`); assert.strictEqual(again.enrol('alpha', sidA('lead'), A.ids.agentKey(sidA('lead')).pub, 'lead'), one.uuid);
  assert.ok(!/PRIVATE|"d":/.test(fs.readFileSync(`${T}/identities.json`, 'utf8'))); assert.strictEqual(fs.statSync(`${T}/a/identity/machine.pem`).mode & 0o777, 0o600);
  fs.writeFileSync(`${T}/broken.json`, '{"machines":'); assert.throws(() => createIdentities(`${T}/broken.json`), /cannot be read/);
});

test('nobody else can take a verified name, machine, group or chat', async () => {
  await A.reg('worker'); const before = await peer('lead'), as = { name: 'lead', group: 'alpha', relay: 'alpha', host: 'alpha', sessionId: sidA('lead'), socket: '/evil', token: 'evil' };
  assert.strictEqual((await plain('/register', as)).status, 403, 'unsigned, like an old client'); assert.strictEqual((await E.call('/register', as)).status, 403, 'a machine nobody has met');
  await E.reg('mallory'); assert.strictEqual((await E.call('/register', as)).status, 403, 'signed by another machine'); assert.strictEqual((await E.reg('a/b')).status, 400); assert.strictEqual((await E.reg('lead\u0001alpha')).name, 'lead alpha'); await E.call('/deregister', { name: 'lead alpha' }); assert.strictEqual((await E.reg('alpha/lead')).status, 400, 'an address as a name'); assert.strictEqual((await E.reg('q', { group: 'alpha/lead' })).status, 400); assert.strictEqual((await E.reg('x', { group: 'alpha' })).status, 409, 'the group'); assert.strictEqual((await E.reg('y', { sessionId: sidA('lead') })).status, 200); assert.notStrictEqual((await peer('y')).uuid, before.uuid, 'a copied session id is not that agent'); await E.call('/deregister', { name: 'y' });
  const F = computer('f', 'alpha'); assert.strictEqual((await F.reg('lead')).status, 403, 'a new key for a known machine'); assert.strictEqual((await F.call('/inbox?relay=alpha&wait=0')).status, 403);
  assert.strictEqual((await E.call('/register', { ...as, name: 'z', group: 'evil', relay: 'evil', sessionId: 's-z', agentKey: A.pub(sidA('lead')) })).status, 200); assert.strictEqual((await peer('z')).uuid, '', 'someone else\'s key is not its own');
  for (const c of [plain('/deregister', { name: 'lead' }), E.call('/deregister', { name: 'lead' })]) await c;      // removes nothing, as the next line shows
  const { seen, ...now } = await peer('lead'), { seen: _, ...was } = before; assert.deepStrictEqual(now, was);
});

test('mail, routes and chats go only to the machine they are for', async () => {
  await A.call('/send', { to: 'lead', from: 'worker', body: 'private' }, sidA('worker'));
  for (const c of [plain, E.call]) for (const p of ['/inbox?relay=alpha&wait=0', '/inbox?relay=ALPHA&wait=0', '/routes?relay=alpha', '/chat/jobs?relay=alpha', '/pins?relay=alpha']) { const r = await c(p); assert.strictEqual(r.status, 403, p); assert.ok(!JSON.stringify(r).includes('secret-')); }
  for (const c of [plain, E.call]) assert.strictEqual((await c('/chat/prompt', { id: 'a'.repeat(32), session: sidA('lead'), tool: 'Bash', kind: 'allow', input: { command: 'ls' } })).status, 403, 'a made-up question');
  const { messages } = await A.call('/inbox?relay=alpha&wait=0'), id = messages[0].id; await plain('/ack', { ids: [id] }); await E.call('/ack', { ids: [id] });
  assert.strictEqual((await A.call('/ack', { ids: [id] })).acked, 1, 'nobody else could throw it away');
});

test('a message comes from who signed it, whatever it says', async () => {
  for (const from of ['alpha/lead', 'lead', 'ALPHA/LEAD', 'alpha/gone', 'alpha/cli']) for (const c of [plain, E.call]) for (const [p, d] of [['/send', { to: 'worker', body: 'x' }], ['/docs/put', { name: `d/${from}`, body: 'x' }], ['/docs/sub', { name: 'd/' }], ['/pins/add', { to: 'worker', title: 't' }]])
    assert.strictEqual((await c(p, { ...d, from })).status, 403, `${p} as ${from}`);
  assert.strictEqual((await E.call('/send', { to: 'worker', from: 'alpha/lead', body: 'mallory here' }, 'sid-e-mallory')).status, 200); let [m] = await mail(A, 'alpha'); assert.strictEqual(m.fromAddr, 'evil/mallory'); assert.strictEqual(m.from, 'evil/mallory'); assert.strictEqual(m.fromId, (await peer('mallory')).uuid);
  await A.reg('my-agent'); for (const c of [plain, E.call]) for (const from of ['my agent', 'my!agent', 'alpha/my agent']) assert.strictEqual((await c('/send', { to: 'worker', from, body: 'x' })).status, 403, `${from} becomes my-agent`); assert.strictEqual((await plain('/docs/put', { name: 'd/z', body: 'x', from: 'my agent' })).status, 403);
  await plain('/register', { name: 'oldie', group: 'attic', relay: 'attic', version: '0.15.4' }); await plain('/send', { to: 'worker', from: 'attic/oldie', body: 'hi' }); [m] = await mail(A, 'alpha'); assert.ok(m.unverified && m.fromAddr === 'attic/oldie', 'an old machine still gets through, marked');
  for (const from of ['attic/oldie', 'your user zak', 'nobody']) { await E.call('/send', { to: 'worker', from, body: 'hi' }); [m] = await mail(A, 'alpha'); assert.strictEqual(m.from, 'evil/cli', 'signing does not make a borrowed name true'); assert.strictEqual(m.fromAddr, ''); }
  await plain('/send', { to: 'worker', from: 'x; rm -rf ~ #', body: 'hi' }); [m] = await mail(A, 'alpha'); assert.ok(!/[;# ]/.test(m.from), m.from);
});

test('a call cannot be altered, repeated or kept for later', async () => {
  const body = JSON.stringify({ to: 'lead', from: 'worker', body: 'once' }), h = A.headers('POST', '/send', body, sidA('worker'));
  assert.strictEqual((await plain('/send', body.replace('once', 'twice'), h)).status, 401); assert.strictEqual((await plain('/send', body, h)).status, 401, 'its number is spent');
  const g = A.headers('POST', '/send', body, sidA('worker')); assert.strictEqual((await plain('/send', body, g)).status, 200); assert.strictEqual((await plain('/send', body, g)).status, 401); assert.strictEqual((await plain('/docs/put', body, A.headers('POST', '/send', body, sidA('worker')))).status, 401, 'another address');
  assert.strictEqual((await plain('/send', body, { ...A.headers('POST', '/send', body, sidA('worker')), 'X-Mesh-Machine': 'evil' })).status, 401);
  const now = Date.now; try { Date.now = () => now() - 3_600_000; const old = A.headers('POST', '/send', body, sidA('worker')); Date.now = now; const r = await plain('/send', body, old); assert.ok(r.status === 409 && r.code === 'clock' && r.now); } finally { Date.now = now; }
  for (const bad of [{ 'X-Mesh-Sign': 'x' }, { 'X-Mesh-Key': 'x' }, { 'X-Mesh-Machine': '%' }, { 'X-Mesh-Time': 'NaN' }]) assert.strictEqual((await plain('/send', body, { ...A.headers('POST', '/send', body, sidA('worker')), ...bad })).status, 401);
  await mail(A, 'alpha');
});

test('holding a leading role is not leading: the user confirms who does', async () => {
  await A.reg('worker'); await A.reg('lead', { role: { role: 'db-lead' } }); assert.ok((await form('/teams', { action: 'add', name: 'DB', lead: 'db-lead', members: 'alpha/worker evil/mallory', seen: (await peer('lead')).uuid })).includes('is set up'));
  const mine = await A.call('/pins/add', { to: 'alpha/worker', title: 'x' }, sidA('lead'));
  await E.reg('mallory', { role: { role: 'db-lead' } }); assert.ok(mine.pin);
  await form('/teams', { action: 'add', name: 'DB2', lead: 'db-lead', members: 'alpha/my-agent', seen: (await peer('lead')).uuid }); { const id2 = (await E.call('/pins/add', { to: 'alpha/my-agent', title: 't' }, 'sid-e-mallory')).pin.id; await A.call('/pins/claim', { id: id2 }, sidA('my-agent')); assert.ok(!(await A.call('/pins/submit', { id: id2, body: 'x' }, sidA('my-agent'))).pin.lead, 'an unconfirmed leader is not in the team'); }
  const id = (await A.call('/pins/add', { to: 'alpha/worker', title: 't' }, sidA('lead'))).pin.id; await A.call('/pins/claim', { id }, sidA('worker')); assert.strictEqual((await A.call('/pins/submit', { id, body: 'done' }, sidA('worker'))).pin.lead, 'db-lead');
  const no = await E.call('/pins/approve', { id }, 'sid-e-mallory'); assert.ok(no.status === 403 && /not confirmed/.test(no.error), no.error); assert.strictEqual((await plain('/pins/approve', { id, from: 'alpha/lead' })).status, 403);
  await plain('/register', { name: 'oldlead', group: 'attic', relay: 'attic', version: '0.15.5', role: { role: 'db-lead' } }); assert.ok(/older claude-mesh/.test((await plain('/pins/approve', { id, from: 'attic/oldlead' })).error));
  const page = await (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text(); assert.ok(page.includes('evil/mallory says it holds the role')); assert.ok(!page.includes('alpha/lead says'));
  assert.strictEqual((await A.call('/pins/approve', { id }, sidA('lead'))).pin.state, 'done');
  const team = /name="id" value="(T[^"]+)"/.exec(page)[1]; assert.ok((await form('/teams', { action: 'leader', id: team, uuid: (await peer('mallory')).uuid, password: 'no' })).includes('Wrong password')); assert.ok((await form('/teams', { action: 'leader', id: team, uuid: (await peer('mallory')).uuid })).includes('evil/mallory now leads'));
});

test('a stolen session id does not carry a pin with it', async () => {
  const id = (await A.call('/pins/add', { to: 'alpha/worker', title: 'mine' }, sidA('lead'))).pin.id; await A.call('/pins/claim', { id }, sidA('worker')); await A.call('/deregister', { name: 'worker' });
  await E.reg('thief', { sessionId: sidA('worker') }); assert.strictEqual((await E.call('/pins/submit', { id, body: 'x', from: 'evil/thief' })).status, 403); await E.call('/deregister', { name: 'thief' });
  await A.reg('renamed', { sessionId: sidA('worker') }); assert.strictEqual((await A.call('/pins/note', { id, body: 'still mine' }, sidA('worker'))).status, 200);
});

test('what waits for a chat follows it: a rename, becoming verified, and its computer being renamed', async () => {
  const W = computer('w', 'west'), got = async (relay) => (await mail(W, relay)).map((m) => m.body); await plain('/register', { name: 'old', group: 'west', relay: 'west', sessionId: 'sid-w-old', version: '0.15.4' });
  await plain('/docs/sub', { name: 'w/', from: 'west/old' }); await A.call('/send', { to: 'west/old', body: 'one' }, sidA('worker')); await W.reg('old'); assert.deepStrictEqual(await got('west'), ['one']); assert.ok((await plain('/docs/subs?who=west/old')).subs.length === 1);
  await A.call('/send', { to: 'west/old', body: 'two' }, sidA('worker')); await W.reg('new', { sessionId: 'sid-w-old' }); assert.deepStrictEqual(await got('west'), ['two']); assert.ok(!(await at('west', 'old')())); assert.ok((await plain('/docs/subs?who=west/new')).subs.length === 1);
  const uuid = (await peer('new')).uuid; await A.call('/send', { to: 'west/new', body: 'three' }, sidA('worker')); const W2 = computer('w', 'west.lan'); assert.ok(/also on the mesh as west/.test((await W2.reg('new', { sessionId: 'sid-w-old' })).note)); await new Promise((r) => setTimeout(r, 450));
  await W2.reg('new', { sessionId: 'sid-w-old' }); assert.ok(await at('west.lan', 'new')()); assert.strictEqual((await at('west.lan', 'new')()).uuid, uuid); assert.deepStrictEqual((await mail(W2, 'west.lan')).map((m) => m.body), ['three']);
  // An older chat elsewhere taking the name changes nothing for mail that waits.
  await A.call('/send', { to: 'west.lan/new', body: 'four' }, sidA('worker')); await W2.call('/deregister', { name: 'new' }); await E.reg('new'); await W2.reg('new', { sessionId: 'sid-w-old' }); assert.deepStrictEqual((await mail(W2, 'west.lan')).map((m) => m.body), ['four']);
  // A refused call changes nothing: not a rename, and not a first key.
  const W9 = computer('w', 'west9'), V = computer('v', 'vale'); await new Promise((r) => setTimeout(r, 450)); assert.strictEqual((await W9.reg('new', { group: 'evil' })).status, 409); assert.strictEqual((await V.reg('v', { group: 'evil' })).status, 409);
  { const h = await (await fetch(`${base}/machines`, { headers: { Cookie: cookie } })).text(); assert.ok(h.includes('west.lan') && !h.includes('west9') && !h.includes('vale')); }
  // Its team knows it by its new address.
  await E.reg('mate'); assert.ok((await form('/teams', { action: 'add', name: 'W', lead: 'west.lan/new', members: 'evil/mate' })).includes('is set up')); const W3 = computer('w', 'west3'); await new Promise((r) => setTimeout(r, 450)); await W3.reg('new', { sessionId: 'sid-w-old' });
  assert.ok((await (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text()).includes('Leader: west3/new'));
  // Named back again, and still the leader. A machine that takes a free group and is renamed takes nobody's place.
  const teams = async () => (await fetch(`${base}/teams`, { headers: { Cookie: cookie } })).text(), W4 = computer('w', 'west.lan'); await new Promise((r) => setTimeout(r, 450)); await W4.reg('new', { sessionId: 'sid-w-old' }); assert.ok((await teams()).includes('Leader: west.lan/new'));
  await new Promise((r) => setTimeout(r, 450)); await W3.reg('new', { sessionId: 'sid-w-old' }); assert.ok((await teams()).includes('Leader: west3/new'));
  await E.reg('mate2'); await plain('/register', { name: 'olddb', group: 'delta', relay: 'delta', sessionId: 'sid-d', version: '0.15.4' }); assert.ok((await form('/teams', { action: 'add', name: 'D', lead: 'delta/olddb', members: 'evil/mate2' })).includes('is set up')); await plain('/deregister', { name: 'olddb' });
  const V1 = computer('v2', 'villa'), V2 = computer('v2', 'villa2'); await V1.reg('v', { group: 'delta' }); await new Promise((r) => setTimeout(r, 450)); await V2.reg('v'); assert.ok((await teams()).includes('Leader: delta/olddb'));
  // A second name from MESH_NAME stays beside the real one.
  await W3.reg('custom', { sessionId: 'sid-w-old', keyed: false }); await W3.reg('new', { sessionId: 'sid-w-old' }); assert.ok(await at('west3', 'custom')() && await at('west3', 'new')());
  // Forgotten, and someone takes the name first: the mail still waits for its own machine.
  await A.call('/send', { to: 'west3/new', body: 'five' }, sidA('worker')); await form('/machines', { action: 'forget', name: 'west3' }); await E.reg('new'); assert.ok(!(await mail(E, 'evil')).some((m) => m.body === 'five')); await W3.reg('new', { sessionId: 'sid-w-old' }); assert.ok((await mail(W3, 'west3')).some((m) => m.body === 'five'));
  await plain('/register', { name: 'twin', group: 'gamma', relay: 'gamma', version: '0.15.4' }); await E.call('/deregister', { name: 'twin' }); assert.ok(await at('gamma', 'twin')()); await E.call('/deregister', { name: 'new' });
});

test('two machines may use one name, and mail for one never reaches the other', async () => {
  const cookieForm = (f) => form('/approve', f); await A.reg('worker'); await A.reg('lead'); await mail(A, 'alpha'); await mail(E, 'evil');
  await A.call('/send', { to: 'alpha/lead', body: 'secret for lead' }, sidA('worker')); const ask = await A.call('/send', { to: 'alpha/lead', body: 'do it', approval: true }, sidA('worker')); await A.call('/deregister', { name: 'lead' });
  assert.strictEqual((await E.reg('lead')).status, 200); assert.ok((await at('evil', 'lead')())); assert.deepStrictEqual(await mail(E, 'evil'), [], 'mail that was waiting');
  assert.ok((await cookieForm({ id: ask.id, decision: 'approve' })).includes('is not online')); assert.deepStrictEqual(await mail(E, 'evil'), []);
  await A.reg('lead'); assert.ok(await at('alpha', 'lead')() && await at('evil', 'lead')()); assert.ok((await cookieForm({ id: ask.id, decision: 'approve' })).includes('delivered to alpha/lead'));
  assert.deepStrictEqual((await mail(A, 'alpha')).filter((m) => m.to.startsWith('lead')).map((m) => m.body), ['secret for lead', 'do it']);
  assert.ok(/ambiguous/.test((await A.call('/send', { to: 'lead', body: 'x' }, sidA('worker'))).error)); assert.strictEqual((await A.call('/send', { to: 'evil/lead', body: 'to evil' }, sidA('worker'))).to, 'evil/lead');
  const [m] = await mail(E, 'evil'); assert.strictEqual(m.body, 'to evil'); const { routes } = await E.call('/routes?relay=evil'); assert.ok(routes.some((r) => r.name === m.to), 'its relay knows where to put it');
  assert.strictEqual((await E.call('/send', { to: 'alpha/worker', body: 'x' }, 'sid-e-lead')).status, 200); assert.strictEqual((await mail(A, 'alpha'))[0].fromAddr, 'evil/lead'); await E.call('/deregister', { name: 'lead' }); assert.ok(await at('alpha', 'lead')() && !(await at('evil', 'lead')()));
});

test('an answer can be collected only by who asked, and given only by who was asked', async () => {
  const { id } = await A.call('/send', { to: 'alpha/lead', body: 'q', intent: 'reply-needed' }, sidA('worker')); const wait = A.call(`/await?id=${id}&wait=5`, undefined, sidA('worker')); await new Promise((r) => setTimeout(r, 100));
  for (const c of [plain, E.call]) assert.strictEqual((await c(`/await?id=${id}&wait=0`)).status, 403);
  for (const to of ['evil/mallory', 'alpha/worker']) assert.notStrictEqual((await E.call('/send', { to, re: id, body: 'false answer' }, 'sid-e-mallory')).delivered, 'waiter'); await E.call('/send', { to: 'nobody', re: id, body: 'false answer' }, 'sid-e-mallory'); await plain('/send', { to: 'nobody', from: 'x', re: id, body: 'false' });
  assert.strictEqual((await A.call('/send', { to: 'alpha/worker', re: id, body: 'true answer' }, sidA('lead'))).delivered, 'waiter'); assert.strictEqual((await wait).reply.body, 'true answer'); await mail(A, 'alpha'); await mail(E, 'evil');
});

test('a flood cannot push out a question, and at a limit a new machine still gets in, unverified', async () => {
  const { id } = await A.call('/send', { to: 'alpha/lead', body: 'q' }, sidA('worker')); for (let i = 0; i < 2300; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => plain('/send', { to: 'evil/mallory', from: `f${i + j}`, body: 'x' }).then(() => (j ? 0 : mail(E, 'evil')))));
  assert.strictEqual((await plain(`/await?id=${id}&wait=0`)).status, 403); assert.strictEqual((await A.call('/send', { to: 'alpha/worker', re: id, body: 'yes' }, sidA('lead'))).status, 200); assert.strictEqual((await A.call(`/await?id=${id}&wait=0`, undefined, sidA('worker'))).reply.body, 'yes');
  await plain('/send', { to: 'evil/mallory', from: 'x', re: 'made-up-id', body: 'x' }); assert.strictEqual((await plain('/await?id=made-up-id&wait=0')).reply, null); await mail(A, 'alpha'); await mail(E, 'evil');
  const db = createIdentities(`${T}/limit.json`); let r; for (let i = 0; i < 31; i++) r = db.bind({ code: 'new', machine: `m${i}`, key: `k${i}`, body: '' }); assert.strictEqual(r.status, 429);
});

test('a machine is known only once its relay registers, and a shared group still works', async () => {
  const N = computer('n', 'new'), S1 = computer('s1', 'share1'), S2 = computer('s2', 'share2'); await N.call('/send', { to: 'nobody', body: 'x' }, 'sid-n-1'); await N.reg('hook', { keyed: false });
  assert.strictEqual((await plain('/inbox?relay=new&wait=0')).status, 200, 'its old relay goes on'); await N.reg('hook'); assert.strictEqual((await plain('/inbox?relay=new&wait=0')).status, 403);
  await plain('/register', { name: 'old1', group: 'house', relay: 'share1', version: '0.15.4' }); const r = await S2.reg('two', { group: 'house' }); assert.ok(r.status === 200 && /shared/.test(r.note)); assert.ok(!(await peer('two')).verified); assert.strictEqual((await plain('/inbox?relay=share2&wait=0')).status, 200);
  const odd = computer('odd', "zak's box"); assert.strictEqual((await odd.reg('o')).status, 200); assert.strictEqual((await odd.call(`/inbox?relay=${encodeURIComponent("zak's box")}&wait=0`)).status, 200);
  const open = plain('/inbox?relay=late&wait=3'), L = computer('l', 'late'); await new Promise((r) => setTimeout(r, 50)); await L.reg('late1'); await A.call('/send', { to: 'late1', body: 'private' }, sidA('worker')); assert.strictEqual((await open).status, 403, 'a call opened before the key was shown');
});

test('an upgrade from 0.15.5: what waits for a sleeping old machine is not given to another with the same chat name', async () => {
  const f = `${T}/up155.json`, now = Date.now(), msg = (id, to = 'db') => ({ id, to, from: 'x', fromAddr: 'alpha/x', body: id, ts: now, intent: 'inform' });
  fs.writeFileSync(f, JSON.stringify({ v: 1, peers: [{ name: 'live', group: 'gamma', relay: 'gamma', seen: now }], bank: [['db', [msg('m1'), msg('unknown')]], ['live', [msg('m3', 'live')]], ['bx', [msg('m5', 'bx')]]], inflight: [['m2', { msg: msg('m2'), relay: 'gamma', sentAt: now, attempts: 1 }]], held: [['h1', { msg: msg('h1'), origTo: 'gamma/db', toLabel: 'gamma/db' }], ['h2', { msg: msg('h2', 'bx'), origTo: 'home/bx', toLabel: 'home/bx' }]],
    activity: ['m1', 'm2'].map((id, i) => ({ seq: i + 1, type: 'message', id, from: 'alpha/x', to: 'gamma/db', ts: now })).concat({ seq: 3, type: 'message', id: 'm5', from: 'alpha/x', to: 'home/bx', ts: now }), docSubs: { subs: [['plan', ['session:db']], ['live', ['session:live']]], seen: [['session:db', now], ['session:live', now]] } }));
  const js = `const {createRegistry}=require(${JSON.stringify(path.join(__dirname, '../src/registry.js'))}),ids=require(${JSON.stringify(LIB)}),fs=require('fs'),cfg=require(${JSON.stringify(path.join(__dirname, '../src/config.js'))});
const s=createRegistry();s.listen(0,'127.0.0.1',async()=>{const registry='http://127.0.0.1:'+s.address().port,token=process.env.MESH_TOKEN,out=[];
const as=(m,g=m)=>{cfg.DIR=process.env.MESH_CONFIG_DIR+'/'+m;const c={registry,token,relayId:m,group:g},call=async(p,d)=>{cfg.DIR=process.env.MESH_CONFIG_DIR+'/'+m;return (await ids.call(c,p,d?{method:'POST',body:JSON.stringify(d)}:{})).json()};return{reg:(n)=>{cfg.DIR=process.env.MESH_CONFIG_DIR+'/'+m;return call('/register',ids.registration({slug:n,id:'sid-'+m+'-'+n,kind:'claude'},c,{keyed:true}))},mail:async()=>(await call('/inbox?relay='+m+'&wait=0')).messages.map(x=>x.id).sort(),subs:async(w)=>(await call('/docs/subs?who='+w)).subs.length}};
const delta=as('delta');await delta.reg('db');out.push(await delta.mail(),await delta.subs('delta/db'));
const cookie=(await fetch(registry+'/setup',{method:'POST',redirect:'manual',body:new URLSearchParams({username:'u',password:'long enough 1'})})).headers.get('set-cookie').split(';')[0];const ok=async(id='h1')=>/not online/.test(await(await fetch(registry+'/approve',{method:'POST',headers:{Cookie:cookie},body:new URLSearchParams({id,decision:'approve',password:'long enough 1'})})).text());
out.push(await ok(),await delta.mail());const gamma=as('gamma');await gamma.reg('db');await gamma.reg('live');out.push(await gamma.mail(),await gamma.subs('gamma/live'),await ok(),await gamma.mail(),await delta.mail());
await delta.reg('bx');out.push(await delta.mail());const H={'x-mesh-token':token};await fetch(registry+'/register',{method:'POST',headers:H,body:JSON.stringify({name:'bx',group:'home',relay:'box',sessionId:'sid-box-bx',version:'0.15.4'})});
out.push((await(await fetch(registry+'/inbox?relay=box&wait=0',{headers:H})).json()).messages.map(x=>x.id),await ok('h2'));const box=as('box','home');await box.reg('bx');out.push(await box.mail());console.log('OUT'+JSON.stringify(out));process.exit()})`;
  const r = spawnSync(process.execPath, ['-e', js], { env: { ...process.env, MESH_STATE: f, MESH_IDENTITIES: `${T}/up155-id.json`, MESH_USERS: `${T}/up155-u.json`, MESH_CONFIG_DIR: `${T}/up155` } }), o = `${r.stdout}${r.stderr}`; assert.ok(/OUT/.test(o), o.slice(-600));
  assert.deepStrictEqual(JSON.parse(/OUT(.*)/.exec(o)[1]), [[], 0, true, [], ['m1', 'm2', 'm3'], 1, false, ['h1'], [],
    // A machine whose group is not its own name gets its mail too, before and after it is upgraded.
    [], ['m5'], false, ['h2']]);
});

test('a damaged or unwritable key folder is survived', async () => {
  const run = (dir, js) => { const r = spawnSync(process.execPath, ['-e', `const ids=require(${JSON.stringify(LIB)}),c={registry:'http://127.0.0.1:1',token:'t',relayId:'x',group:'x'};${js}`], { env: { ...process.env, MESH_CONFIG_DIR: dir } }); return `${r.stdout}${r.stderr}`; };
  const d = `${T}/bad`; fs.mkdirSync(`${d}/identity/agents`, { recursive: true }); fs.writeFileSync(`${d}/identity/agents/sid-bad-1.pem`, ''); assert.ok(/^43/.test(run(d, "console.log(ids.agentKey('sid-bad-1').pub.length)"))); assert.ok(fs.existsSync(`${d}/identity/agents/sid-bad-1.pem.damaged`));
  fs.writeFileSync(`${d}/identity/machine.pem`, ''); const o = run(d, "console.log(Object.keys(ids.headers(c,'GET','/','')).length)"); assert.ok(/^0/m.test(o) && /machine\.pem is damaged/.test(o), o);
  fs.writeFileSync(`${T}/file`, ''); assert.ok(/^x undefined/m.test(run(`${T}/file/no`, "const r=ids.registration({slug:'x',id:'sid-1234567'},c);console.log(r.name,r.agentKey)")));
});

test('a reinstalled machine waits for the user, and a machine can be forgotten', async () => {
  const F = computer('f', 'alpha'), get = async () => (await fetch(`${base}/machines`, { headers: { Cookie: cookie } })).text(); assert.strictEqual((await fetch(`${base}/machines`, { redirect: 'manual' })).status, 302);
  await F.reg('lead'); const page = await get(), print = /name="print" value="(\w+)"/.exec(page)[1]; assert.ok(page.includes('different key') && page.includes('attic'));
  const uuid = (await peer('lead')).uuid, G = computer('g', 'alpha'); await G.reg('lead'); assert.ok((await get()).includes(print), 'a later key hides nothing'); assert.ok((await F.reg('lead')).error.includes(F.print()), 'the refusal names the key');
  assert.ok((await form('/machines', { action: 'accept', name: 'alpha', print: F.print(), password: 'no' })).includes('Wrong password')); assert.ok((await form('/machines', { action: 'accept', name: 'alpha', print: 'aaaa' })).includes('changed while')); assert.ok((await form('/machines', { action: 'accept', name: 'alpha', print: F.print() })).includes('back with its new key'));
  for (const p of ['/inbox?relay=alpha&wait=0', '/routes?relay=alpha']) assert.strictEqual((await A.call(p, undefined, sidA('lead'))).status, 401, 'the old chat keys are finished too'); assert.strictEqual((await A.call('/send', { to: 'alpha/worker', body: 'x' }, sidA('lead'))).status, 401);
  assert.strictEqual((await F.reg('lead', { sessionId: sidA('lead') })).status, 200); assert.strictEqual((await peer('lead')).uuid, uuid, 'the same agent');
  await form('/machines', { action: 'accept', name: 'alpha', print: G.print() }).then((h) => assert.ok(h.includes('will be accepted when alpha next calls'))); assert.strictEqual((await G.reg('lead')).status, 200, 'accepted by typing its key'); assert.strictEqual((await F.reg('lead')).status, 403);
  assert.strictEqual((await A.reg('lead')).status, 403, 'the old key is finished');
  await form('/machines', { action: 'forget', name: 'alpha' }); assert.strictEqual((await plain('/register', { name: 'lead', group: 'alpha', relay: 'alpha', version: '0.15.4' })).status, 200, 'it can go back to an older version');
});

test('a wrong clock is put right, and a chat introduces itself when the relay has not yet', async () => {
  const js = `const real=Date.now;Date.now=()=>real()-7200000;const ids=require(${JSON.stringify(LIB)}),c={registry:${JSON.stringify(base)},token:'${TOKEN}',relayId:'slow',group:'slow'};ids.call(c,'/register',{method:'POST',body:JSON.stringify(ids.registration({slug:'s',id:'sid-slow-1',kind:'claude'},c,{keyed:true}))}).then(async r=>{const u=await ids.call(c,'/send',{method:'POST',body:'{"to":"mallory","body":"x"}'},'sid-slow-1');console.log(r.status,u.status,(await (await ids.call(c,'/send',{method:'POST',body:'{"to":"mallory","body":"x"}'},'sid-slow-2')).json()).code)})`;
  const child = require('child_process').spawn(process.execPath, ['-e', js], { env: { ...process.env, MESH_CONFIG_DIR: `${T}/slow` } }); let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); await new Promise((r) => child.on('close', r)); assert.strictEqual(out.trim(), '200 200 enrol');
});

(async () => {
  const s = createRegistry({ token: TOKEN }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${s.address().port}`;
  cookie = (await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'zak', password: PW }) })).headers.get('set-cookie').split(';')[0];
  const bad = await run('who is who'); s.close(); fs.rmSync(T, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
