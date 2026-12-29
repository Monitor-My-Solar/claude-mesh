'use strict';
/** The phone app's entrance: paired phones only, encrypted, and signed for anything that makes an agent act. */
const os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { test, run, assert, sleep } = require('./helpers.js');
const TOKEN = 'test-token-0123456789', PW = 'correct horse 1', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-app-')), SECRET = 'SENTINEL-9c1d';
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'), MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_DEVICES: path.join(tmp, 'devices.json'), MESH_TOKEN: TOKEN, MESH_CHAT_JOB_MS: '700', MESH_APP_ACT_MS: '700', MESH_CHAT_WAIT_MS: '400', MESH_APP_HOST: 'mesh-app.example.dev' });
const { key: GUEST } = require('../src/guests.js').createGuests(process.env.MESH_GUESTS).create({ label: 'Dan', target: 'fw', docs: 'us', by: 'test' });
const logged = []; for (const k of ['log', 'error']) { const f = console[k]; console[k] = (...a) => { logged.push(a.join(' ')); f(...a); }; }
const APPLE = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), alerts = []; let verdict = [200, ''];
Object.assign(process.env, { MESH_APNS_KEY: Buffer.from(APPLE.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'), MESH_APNS_KEY_ID: 'KID', MESH_APNS_TEAM_ID: 'TEAM', MESH_PUSH_WAIT_MS: '150', MESH_RING_GAP_MS: '500', MESH_RATE_MAX: '1000', MESH_PAIR_MAX: '1000' });
const apple = require('http2').createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { alerts.push({ h: req.headers, b }); res.writeHead(verdict[0]); res.end(verdict[1] && JSON.stringify({ reason: verdict[1] })); }); });
const { createRegistry } = require('../src/registry.js'), { createDevices } = require('../src/devices.js');
let base, app, cookie, A, B;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const post = async (u, body, headers) => { const r = await fetch(u, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' || body instanceof Uint8Array || body instanceof URLSearchParams ? body : JSON.stringify(body) }); return { status: r.status, h: r.headers, raw: Buffer.from(await r.arrayBuffer()) }; };
const machine = async (p, d) => { const r = await post(base + p, d, { 'X-Mesh-Token': TOKEN }); return JSON.parse(r.raw); };
const phones = async (f, h = { Cookie: cookie }) => { const r = await fetch(`${base}/phones`, { method: 'POST', redirect: 'manual', headers: h, body: new URLSearchParams(f) }); return { status: r.status, text: await r.text() }; };
const newCode = async () => (await phones({ action: 'code', password: PW })).text.match(/<pre>([A-Z0-9]{5}-[A-Z0-9]{5})<\/pre>/)[1];

/** A phone, written only from the contract. */
function phone(curve = 'P-256') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: curve }), key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const sign = (b) => crypto.sign('sha256', b, privateKey).toString('base64'), P = { sign, key };
  P.pairBody = (code, name = "Zak's iPhone") => { const c = code.replace(/-/g, ''); return { code, name, platform: 'ios', key, signature: sign(Buffer.from(`claude-mesh-pair-v1\ncode:${c}\nkey:${sha(Buffer.from(key, 'base64'))}`)) }; };
  P.pair = async (code, h) => { const r = await post(`${app}/app/v1/pair`, P.pairBody(code), h), b = JSON.parse(r.raw); if (r.status === 200) P.cred = b; return { status: r.status, ...b }; };
  const k = (info) => Buffer.from(crypto.hkdfSync('sha256', Buffer.from(P.cred.secret, 'base64'), P.cred.device, info, 32));
  P.wrap = (op, body, { time = Date.now(), nonce = crypto.randomBytes(12).toString('hex'), as = op } = {}) => {
    const c = crypto.createCipheriv('aes-256-gcm', k('claude-mesh app to registry'), Buffer.from(nonce, 'hex')); c.setAAD(Buffer.from(`claude-mesh-app-v1\n/app/v1/${as}\n${P.cred.device}\n${time}\n${nonce}`));
    return { nonce, headers: { 'X-Mesh-Device': P.cred.device, 'X-Mesh-Time': String(time), 'X-Mesh-Nonce': nonce }, body: Buffer.concat([c.update(JSON.stringify(body)), c.final(), c.getAuthTag()]) };
  };
  P.send = async (op, w) => {
    const r = await post(`${app}/app/v1/${op}`, w.body, w.headers), n = r.h.get('x-mesh-nonce'); if (!n) return { status: r.status, plain: true, ...JSON.parse(r.raw) };
    assert.ok(!r.raw.includes(SECRET)); const c = crypto.createDecipheriv('aes-256-gcm', k('claude-mesh registry to app'), Buffer.from(n, 'hex')); c.setAAD(Buffer.from(`claude-mesh-app-v1\n${w.nonce}\n${r.status}`)); c.setAuthTag(r.raw.subarray(-16));
    return { ...JSON.parse(Buffer.concat([c.update(r.raw.subarray(0, -16)), c.final()])), status: r.status };
  };
  P.call = (op, body = {}, o) => P.send(op, P.wrap(op, body, o));
  P.act = async (want, signer = P) => { const c = await P.call('prepare', want); if (c.status !== 200) return c; P.last = c; return P.call('act', { nonce: c.nonce, signature: signer.sign(Buffer.from(c.sign, 'base64')) }); };
  return P;
}
let n = 0; const ask = async (kind, input, tool = 'Bash') => { const id = (++n).toString(16).padStart(32, '0'); assert.ok((await machine('/chat/prompt', { id, session: 'sid-w', tool, kind, input })).ok); return id; };
const got = (id) => machine('/chat/poll', { id }).then((r) => r.answer);

test('only a signed-in person with their password can pair or remove a phone', async () => {
  assert.strictEqual((await phones({ action: 'code', password: PW }, { 'X-Mesh-Token': TOKEN })).status, 302); assert.strictEqual((await phones({ action: 'code', password: PW }, { 'X-Mesh-Token': GUEST })).status, 403);
  assert.ok(!/<pre>/.test((await phones({ action: 'code', password: 'nope' })).text));
});

test('pairing is refused through the tunnel, with the wrong sort of key, or with a key that is not the phone\'s own', async () => {
  let code = await newCode(); assert.strictEqual((await phone().pair(code, { 'cf-ray': 'x' })).status, 403); assert.strictEqual((await phone('P-384').pair(code)).status, 400);
  const x = phone(), y = phone(), bad = { ...x.pairBody(code), key: y.key }; assert.strictEqual((await post(`${app}/app/v1/pair`, bad)).status, 400, 'someone else\'s key');
});

test('a code works once and dies after five wrong tries', async () => {
  let code = await newCode(); A = phone(); assert.strictEqual((await A.pair(code)).status, 200); assert.strictEqual((await phone().pair(code)).status, 403, 'used');
  code = await newCode(); for (let i = 0; i < 5; i++) assert.strictEqual((await phone().pair('AAAAA-AAAAA')).status, 403); assert.strictEqual((await phone().pair(code)).status, 403, 'burnt');
  B = phone(); assert.strictEqual((await B.pair(await newCode())).status, 200);
  assert.strictEqual(fs.statSync(process.env.MESH_DEVICES).mode & 0o777, 0o600); const page = (await (await fetch(`${base}/phones`, { headers: { Cookie: cookie } })).text()); assert.ok(!page.includes(A.cred.secret) && page.includes('Zak&#39;s iPhone'));
});

test('pairing from a terminal takes the office password, not just the machine token', async () => {
  const go = (d, h = { 'X-Mesh-Token': TOKEN }, p = '') => post(`${base}/pairphone${p}`, d, h).then((r) => ({ status: r.status, ...JSON.parse(r.raw) }));
  for (const d of [{}, { username: 'zak' }, { username: 'nobody', password: 'nope' }, { username: ['nobody'], password: { a: 1 } }]) assert.strictEqual((await go(d)).status, 403);
  const good = { username: 'zak', password: PW }; assert.strictEqual((await go(good, { 'X-Mesh-Token': GUEST })).status, 403); assert.ok([401, 403].includes((await go(good, {})).status)); assert.strictEqual((await fetch(`${app}/pairphone`, { method: 'POST' })).status, 404);
  const r = await go(good); assert.strictEqual(r.link, `claudemesh://pair?host=mesh-app.example.dev&code=${r.code.replace('-', '')}`); assert.deepStrictEqual(await go({ watch: r.watch }, undefined, '/wait'), { status: 200, open: true }); assert.ok((await go({ watch: 'x' }, undefined, '/wait')).over);
  const p = phone(); assert.strictEqual((await p.pair(r.code)).status, 200); assert.strictEqual((await go({ watch: r.watch }, undefined, '/wait')).paired, "Zak's iPhone"); await p.call('unpair');
  const cli = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '../bin/claude-mesh'), 'pairphone'], { env: { ...process.env, MESH_REGISTRY: base, HOME: tmp, MESH_CONFIG_DIR: path.join(tmp, 'cfg') }, input: `zak\n${PW}\n`, encoding: 'utf8' }); assert.strictEqual(cli.status, 1); assert.match(cli.stderr, /for your user/);
  assert.match((await phones({ action: 'code', password: PW })).text, /<svg/);
});

test('the terminal QR code has no characters where a line gap would cut through it', () => {
  const { terminal, matrix } = require('../src/qr.js'), T = 'claudemesh://pair?host=mesh-app.example.dev&code=ABCDE23456', q = matrix(T), at = (r, c) => q[r - 4]?.[c - 4] || 0;
  const cells = (o) => terminal(T, o).split('\n').map((l) => [...l.matchAll(/38;5;(\d+);48;5;(\d+)m([^\x1b]+)/g)].map((m) => [m[1] === '16' ? 1 : 0, m[2] === '16' ? 1 : 0, m[3]]));
  const small = cells({ rows: 24, columns: 80 }); assert.ok(small.length <= 23); small.forEach((l, r) => l.forEach(([fg, bg, ch], c) => { assert.strictEqual(bg, at(r * 2, c)); assert.strictEqual(ch === '▄' ? fg : bg, at(r * 2 + 1, c)); assert.strictEqual(ch, fg === bg ? ' ' : '▄'); }));
  cells({ rows: 60, columns: 120 }).forEach((l, r) => l.forEach(([, bg, ch], c) => { assert.strictEqual(ch, '  '); assert.strictEqual(bg, at(r, c)); }));
});

test('the entrance knows nothing but the app, and no other key opens it', async () => {
  for (const p of ['/', '/login', '/peers', '/send', '/office/', '/office/live', '/office/chat/open', '/chat/jobs', '/phones', '/docs', '/health', '/app/v1/', '/app/v1/constructor', '/app/v1/__proto__', '/app/v1/../../peers']) for (const h of [{ 'X-Mesh-Token': TOKEN }, { 'X-Mesh-Token': GUEST }, { Cookie: cookie }]) {
    assert.strictEqual((await post(app + p, '{}', h)).status, 404, p); assert.strictEqual((await fetch(app + p, { headers: h, redirect: 'manual' })).status, 404, p);
  }
  for (const h of [{ 'X-Mesh-Token': TOKEN }, { 'X-Mesh-Token': GUEST }, { Cookie: cookie }]) assert.strictEqual((await post(`${app}/app/v1/home`, '{}', h)).status, 401);
  assert.strictEqual((await post(`${app}/app/v1/home`, 'x'.repeat(70_000)).catch(() => ({ status: 401 }))).status, 401, 'a stranger is refused before the body is read');
});

test('a phone sees the agents; replayed, altered, misdirected or late requests are refused', async () => {
  const h = await A.call('home'); assert.strictEqual(h.status, 200, h.error); assert.ok(h.agents.some((a) => a.addr === 'box/w'));
  const w = A.wrap('home', {}); assert.strictEqual((await A.send('home', w)).status, 200); assert.strictEqual((await A.send('home', w)).status, 401, 'replay');
  const t = A.wrap('home', {}); t.body[0] ^= 1; assert.strictEqual((await A.send('home', t)).status, 401); assert.strictEqual((await A.send('unpair', A.wrap('home', {}))).status, 401, 'another path');
  const o = A.wrap('home', {}); o.headers['X-Mesh-Device'] = B.cred.device; assert.strictEqual((await A.send('home', o)).status, 401);
  const late = await A.call('home', {}, { time: Date.now() - 200_000 }); assert.strictEqual(late.status, 409); assert.strictEqual(late.code, 'clock');
  const made = await machine('/pins/add', { title: 'Fix it', body: 'the whole text', to: 'box', from: 'box/w' }), one = made.pin?.id || made.id; const full = await A.call('pin', { id: one }); assert.strictEqual(full.title, 'Fix it', JSON.stringify([made, full])); assert.ok(full.body.includes('the whole text')); assert.ok(h.pins && Array.isArray(h.pins)); assert.strictEqual((await A.call('pin', { id: 'P999' })).status, 404); assert.ok(Math.abs(late.now - Date.now()) < 5000);
});

test('allowing needs this phone\'s signature, over what was shown, once and soon', async () => {
  const id = await ask('allow', { command: `rm ${SECRET}` }); assert.strictEqual((await A.act({ action: 'allow', prompt: id }, B)).status, 403, 'another phone\'s key');
  let c = await A.call('prepare', { action: 'allow', prompt: id }); const sig = A.sign(Buffer.from(c.sign, 'base64')); assert.strictEqual((await B.call('act', { nonce: c.nonce, signature: sig })).status, 410, 'another phone');
  const lines = Buffer.from(c.sign, 'base64').toString().split('\n'); assert.deepStrictEqual(lines.slice(0, 6), ['claude-mesh-act-v1', `registry:${A.cred.registry}`, `device:${A.cred.device}`, 'action:allow', `target:${id}`, `shown:${sha(JSON.stringify({ tool: 'Bash', input: { command: `rm ${SECRET}` }, agent: 'box/w', cwd: '' }))}`]);
  await sleep(750); assert.strictEqual((await A.call('act', { nonce: c.nonce, signature: sig })).status, 410, 'too late'); assert.strictEqual(await got(id), undefined);
  assert.strictEqual((await A.act({ action: 'allow', prompt: id })).status, 200); assert.deepStrictEqual(await got(id), { decision: 'allow' });
  assert.strictEqual((await A.call('act', { nonce: A.last.nonce, signature: A.sign(Buffer.from(A.last.sign, 'base64')) })).status, 410, 'once');
});

test('what the chat shows for a question names the agent, and is exactly what gets signed', async () => {
  const id = await ask('allow', { command: 'touch x' }), jobs = fetch(`${base}/chat/jobs?relay=box`, { headers: { 'X-Mesh-Token': TOKEN } }).then((r) => r.json()), page = A.call('chat', { agent: 'box/w' });
  const j = (await jobs).jobs[0]; assert.strictEqual(j.kind, 'page'); await machine('/chat/result', { id: j.id, result: { items: [], before: 0, size: 0 } });
  const p = (await page).prompts.find((x) => x.id === id), s = JSON.parse(p.shown); assert.strictEqual(s.agent, 'box/w'); assert.strictEqual(s.cwd, '');
  const c = await A.call('prepare', { action: 'allow', prompt: id }); assert.ok(Buffer.from(c.sign, 'base64').toString().split('\n').includes(`shown:${sha(p.shown)}`), 'the phone can rebuild what it signs');
  assert.strictEqual((await A.call('act', { nonce: c.nonce, signature: A.sign(Buffer.from(c.sign, 'base64')) })).status, 200); assert.deepStrictEqual(await got(id), { decision: 'allow' });
});

test('answers and messages are signed as written; what is sent alongside changes nothing', async () => {
  const Q = { questions: [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }] }, id = await ask('question', Q, 'AskUserQuestion');
  assert.strictEqual((await A.act({ action: 'allow', prompt: id })).status, 400); const c = await A.call('prepare', { action: 'answer', prompt: id, picks: [{ pick: [1] }] });
  assert.strictEqual((await A.call('act', { nonce: c.nonce, signature: A.sign(Buffer.from(c.sign, 'base64')), picks: [{ pick: [0] }] })).status, 200); assert.deepStrictEqual((await got(id)).picks, [{ pick: [1], other: '' }]);
  assert.strictEqual((await A.act({ action: 'say', agent: 'box/w', text: ' ' })).status, 400); assert.strictEqual((await A.act({ action: 'say', agent: 'box/w\nx', text: 'hi' })).status, 404); assert.strictEqual((await A.call('prepare', { action: 'answer', prompt: id, picks: [{ pick: [9] }] })).status, 410);
  const jobs = fetch(`${base}/chat/jobs?relay=box`, { headers: { 'X-Mesh-Token': TOKEN } }).then((r) => r.json()), s = A.act({ action: 'say', agent: 'box/w', text: `hello ${SECRET}` }), j = (await jobs).jobs[0]; assert.deepStrictEqual([j.kind, j.text, j.by], ['say', `hello ${SECRET}`, 'zak']); await machine('/chat/result', { id: j.id, result: { ok: true } }); assert.strictEqual((await s).status, 200);
});

test('a plain no needs no signature, a no with words does, and a "look" is for the terminal', async () => {
  let id = await ask('allow', { command: 'x' }); assert.strictEqual((await A.call('deny', { prompt: id, note: 'do this instead' })).status, 400); assert.strictEqual(await got(id), undefined);
  assert.strictEqual((await A.call('deny', { prompt: id })).status, 200); assert.deepStrictEqual(await got(id), { decision: 'deny', note: '' });
  id = await ask('allow', { command: 'x' }); assert.strictEqual((await A.act({ action: 'deny', prompt: id, note: 'use y' })).status, 200); assert.deepStrictEqual(await got(id), { decision: 'deny', note: 'use y' });
  id = await ask('look', { cut: 'x' }); for (const action of ['allow', 'deny', 'answer']) assert.strictEqual((await A.act({ action, prompt: id })).status, 400);
});

test('alert details are checked, and phones survive a restart', async () => {
  assert.strictEqual((await A.call('push', { token: 'ab'.repeat(32), topic: 'dev.x.mesh', environment: 'nowhere' })).status, 400); assert.strictEqual((await A.call('push', { token: 'ab'.repeat(32), topic: 'dev.x.mesh', environment: 'sandbox' })).status, 200);
  const again = createDevices(process.env.MESH_DEVICES); assert.strictEqual(again.list().find((d) => d.id === A.cred.device).push, true); assert.strictEqual(again.registry(), A.cred.registry);
});

test('an alert names the agent, never the question; an answered question sends none; a dead address is dropped', async () => {
  alerts.length = 0; let id = await ask('allow', { command: `rm ${SECRET}`, description: SECRET }); await sleep(350); assert.strictEqual(alerts.length, 1); const { h, b } = alerts[0], [x, y, z] = h.authorization.slice(7).split('.');
  assert.deepStrictEqual(JSON.parse(b), { aps: { alert: { title: 'w needs you' }, sound: 'default', category: 'MESH_ALLOW', 'thread-id': 'box/w' }, prompt: id, agent: 'box/w' }); assert.ok(!JSON.stringify(alerts).includes(SECRET));
  assert.strictEqual(h[':path'], `/3/device/${'ab'.repeat(32)}`); assert.strictEqual(h['apns-topic'], 'dev.x.mesh'); assert.ok(crypto.verify('sha256', Buffer.from(`${x}.${y}`), { key: APPLE.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(z, 'base64url'))); assert.strictEqual(JSON.parse(Buffer.from(y, 'base64url')).iss, 'TEAM');
  id = await ask('allow', { command: 'x' }); await A.call('deny', { prompt: id }); await sleep(300); assert.strictEqual(alerts.length, 1, 'answered in time');
  verdict = [410, 'Unregistered']; await ask('look', { cut: 'x' }); await sleep(350); assert.strictEqual(alerts.length, 2); assert.strictEqual(createDevices(process.env.MESH_DEVICES).alerts().length, 0);
});

test('an agent can call its user: for approval, for a look; the phone rings without the reason, and not without end', async () => {
  verdict = [200, '']; assert.strictEqual((await A.call('push', { token: 'cd'.repeat(32), topic: 'dev.x.mesh', environment: 'sandbox' })).status, 200); alerts.length = 0;
  const page = async (id, f) => (await (f ? fetch(`${base}/approve`, { method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams({ id, ...f }) }) : fetch(`${base}/approve?id=${id}`, { headers: { Cookie: cookie } }))).text();
  const inbox = async () => { const { messages } = await (await fetch(`${base}/inbox?relay=box&wait=0`, { headers: { 'X-Mesh-Token': TOKEN } })).json(); await machine('/ack', { ids: messages.map((m) => m.id) }); return messages; };
  const raise = (more) => machine('/send', { to: 'box/w', from: 'box/w', body: `restart prod WHY-7a1`, ...more });
  // For its own next step.
  const a = await raise({ approval: true }); assert.ok(a.held && a.self && a.pinged); await sleep(100); assert.strictEqual(alerts.length, 1);
  assert.deepStrictEqual(JSON.parse(alerts[0].b), { aps: { alert: { title: 'w needs your approval' }, sound: 'default', category: 'MESH_APPROVAL', 'thread-id': 'box/w' }, prompt: a.id, agent: 'box/w' });
  assert.ok((await A.call('home')).held.some((h) => h.id === a.id && h.self)); assert.match(await page(a.id), /May this agent go ahead/); assert.strictEqual((await inbox()).length, 0, 'nothing before the yes');
  assert.match(await page(a.id, { decision: 'seen' }), /Wrong password/, 'an approval cannot be waved through as seen'); await page(a.id, { decision: 'approve', password: PW }); let got = await inbox(); assert.strictEqual(got.length, 1, 'told once'); assert.strictEqual(got[0].approved.by, 'zak');
  const envelope = require('../src/relay.js').envelopeFor(got[0]); assert.match(envelope, /USER-APPROVED/); assert.match(envelope, /no reply needed/);
  // A look: one at a time, never an approval, and never sent to an agent. The second ring waits its turn.
  const n1 = await raise({ attention: true }), n2 = await raise({ attention: true }); assert.ok(n1.notice && n2.pinged); await sleep(100); assert.strictEqual(alerts.length, 1, 'not twice within the gap'); await sleep(600); assert.strictEqual(alerts.length, 2); assert.strictEqual(JSON.parse(alerts[1].b).prompt, n2.id);
  assert.match(await page(n1.id), /No such request/); assert.match(await page(n2.id), /nothing to approve/); assert.match(await page(n2.id, { decision: 'approve', password: PW }), /off your list/); assert.strictEqual((await inbox()).length, 0);
  const no = await raise({ approval: true }); await page(no.id, { decision: 'reject' }); got = await inbox(); assert.ok(got.length === 1 && /REJECTED your request/.test(got[0].body) && !got[0].approved); await sleep(700); assert.strictEqual(alerts.length, 2, 'decided before its turn: no ring');
  await machine('/register', { name: 'other', group: 'box', relay: 'box', sessionId: 'sid-o', version: '0.15.0' }); assert.ok((await machine('/send', { to: 'box/other', from: 'box/w', body: 'x', attention: true })).error); assert.ok((await machine('/send', { to: 'box/w', from: 'nobody/cli', body: 'x', attention: true })).error);
  assert.strictEqual((await post(`${base}/send`, { to: 'fw', from: 'x', body: 'x', attention: true }, { 'X-Mesh-Token': GUEST })).status, 403);
  let last; for (let i = 0; i < 14; i++) { last = await raise({ attention: true }); await sleep(520); } assert.strictEqual(last.pinged, false, 'an agent in a loop stops ringing'); assert.ok(alerts.length <= 12); assert.ok(!alerts.some((x) => x.b.includes('WHY-7a1')));
});

test('the published test vectors work with the registry\'s own code', async () => {
  const text = fs.readFileSync(path.join(__dirname, '../docs/app-contract.md'), 'utf8'), v = JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)[1]), f = path.join(tmp, 'v.json');
  fs.writeFileSync(f, JSON.stringify({ v: 1, registry: v.registry, devices: [{ id: v.device, key: v.key_spki_base64, secret: v.secret_base64, seen: Date.now() }] })); const D = createDevices(f), real = Date.now; Date.now = () => v.request.time;
  try { const q = D.open(v.request.path, { 'x-mesh-device': v.device, 'x-mesh-time': String(v.request.time), 'x-mesh-nonce': v.request.nonce }, Buffer.from(v.request.body_hex, 'hex')); assert.deepStrictEqual(q.body, {}, q.error); } finally { Date.now = real; }
  const pub = crypto.createPublicKey({ key: Buffer.from(v.key_spki_base64, 'base64'), format: 'der', type: 'spki' }); for (const x of [v.pair, v.act]) assert.ok(crypto.verify('sha256', Buffer.from(x.signed_text), pub, Buffer.from(x.a_valid_signature_base64, 'base64')));
});

test('a removed phone is out at once, even mid-approval; the other stays', async () => {
  const id = await ask('allow', { command: 'x' }), c = await A.call('prepare', { action: 'allow', prompt: id }); assert.match((await phones({ action: 'remove', id: A.cred.device, password: 'nope' })).text, /Wrong password/); assert.strictEqual((await A.call('home')).status, 200);
  assert.match((await phones({ action: 'remove', id: A.cred.device, password: PW })).text, /can no longer reach/);
  assert.strictEqual((await A.call('act', { nonce: c.nonce, signature: A.sign(Buffer.from(c.sign, 'base64')) })).status, 401); assert.strictEqual(await got(id), undefined);
  for (let i = 0; i < 25; i++) await A.call('home'); assert.strictEqual((await B.call('home')).status, 200, 'a removed phone cannot lock the other out');
  assert.strictEqual((await B.call('unpair')).status, 200); assert.strictEqual((await B.call('home')).status, 401);
});

test('no message, command or secret is saved in state or logged', async () => {
  await sleep(1100); const s = fs.readFileSync(process.env.MESH_STATE, 'utf8') + logged.join('\n'); for (const x of [SECRET, A.cred.secret, B.cred.secret]) assert.ok(!s.includes(x)); assert.ok(logged.some((l) => /signed/.test(l)));
});

(async () => {
  await new Promise((r) => apple.listen(0, '127.0.0.1', r)); process.env.MESH_APNS_HOST = `http://127.0.0.1:${apple.address().port}`;
  const server = createRegistry({ token: TOKEN }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); await new Promise((r) => server.appServer.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; app = `http://127.0.0.1:${server.appServer.address().port}`;
  cookie = (await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'zak', password: PW }) })).headers.get('set-cookie').split(';')[0];
  await machine('/register', { name: 'w', group: 'box', relay: 'box', sessionId: 'sid-w', version: '0.15.0' });
  const bad = await run('the phone app\'s entrance'); server.close(); server.appServer.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
