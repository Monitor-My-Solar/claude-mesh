'use strict';
/** The office view: only a signed-in browser sees it, and it can change nothing. */
const os = require('os'), fs = require('fs'), path = require('path');
const { test, run, assert, until } = require('./helpers.js');

const TOKEN = 'test-token-0123456789', PW = 'correct horse 1', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-office-'));
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'), MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_DOCS: path.join(tmp, 'docs'),
  MESH_TOKEN: TOKEN, MESH_CONFIG_DIR: path.join(tmp, 'cfg'), MESH_OFFICE_TICK_MS: '40' });
const { createRegistry } = require('../src/registry.js');
let base, server, cookie;
const get = (p, headers = {}) => fetch(base + p, { headers, redirect: 'manual' });
const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mesh-Token': TOKEN }, body: JSON.stringify(b) })).json();
const reg = (group, name, extra = {}) => post('/register', { name, group, relay: group, sessionId: `sid-${name}`, status: 'busy', named: true, version: '0.11.0', socket: '/secret.sock', token: 'inbox-secret', ...extra });
const form = (p, f, c) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(c ? { Cookie: c } : {}) }, body: new URLSearchParams(f) });
/** Open the stream and collect what arrives. */
async function watch(c) {
  const stop = new AbortController(), r = await fetch(`${base}/office/live`, { headers: { Cookie: c }, signal: stop.signal }), w = { status: r.status, headers: r.headers, raw: '', ended: false, stop: () => stop.abort() };
  (async () => { try { const d = new TextDecoder(); for await (const b of r.body) w.raw += d.decode(b, { stream: true }); } catch {} w.ended = true; })();
  w.of = (ev) => w.raw.split('\n\n').filter((x) => x.startsWith(`event: ${ev}\n`)).map((x) => JSON.parse(x.split('\ndata: ')[1])); w.state = () => w.of('state').at(-1);
  return w;
}

test('nobody gets in without signing in: not with the machine token, not on the way to the login page', async () => {
  for (const h of [{}, { 'X-Mesh-Token': TOKEN }, { Cookie: 'mesh_sid=nope' }]) {
    const page = await get('/office/', h); assert.ok(page.status === 302 && page.headers.get('location') === '../login?next=office%2F', page.headers.get('location'));
    for (const p of ['live', 'doc?name=x', 'town.js', 'me']) assert.strictEqual((await get(`/office/${p}`, h)).status, 401, p);
  }
});

test('signing in from the office comes back to it', async () => {
  const s = await form('/setup', { username: 'zak', password: PW, next: 'office/' }); assert.strictEqual(s.headers.get('location'), 'office/'); cookie = s.headers.get('set-cookie').split(';')[0];
  assert.ok((await (await get('/login?next=office%2F')).text()).includes('value="office/"')); assert.ok(!(await (await get('/login?next=office%2F..%2F%2Fevil.test')).text()).includes('evil'));
  const p = await get('/office/', { Cookie: cookie }); assert.ok(p.status === 200 && (await p.text()).includes('Agent Office')); assert.strictEqual((await get('/office', { Cookie: cookie })).headers.get('location'), 'office/');
  for (const f of ['town.js', 'library.js', 'art.js', 'town.css']) assert.strictEqual((await get(`/office/${f}`, { Cookie: cookie })).status, 200, f);
  for (const f of ['..%2fpackage.json', 'constructor', '__proto__', 'index.html/../../package.json']) assert.ok((await get(`/office/${f}`, { Cookie: cookie })).status >= 400, f);
});

test('the office is the front page, and the table view is still there', async () => {
  assert.strictEqual((await get('/', { Cookie: cookie })).headers.get('location'), 'office/'); assert.strictEqual((await get('/')).headers.get('location'), 'login');
  assert.ok((await (await get('/ui', { Cookie: cookie })).text()).includes('back to the office')); assert.strictEqual((await get('/ui')).status, 302);
});

test('documents open, and a missing one says so', async () => {
  await reg('box', 'writer'); await post('/docs/put', { from: 'box/writer', name: 'plans/one', body: '# Hello' });
  const r = await get('/office/doc?name=plans%2Fone', { Cookie: cookie }); assert.deepStrictEqual(await r.json(), { body: '# Hello' }); assert.strictEqual((await get('/office/doc?name=none', { Cookie: cookie })).status, 404);
});

test('the stream shows agents, approvals, pins and mail as they happen, and no secrets or message text', async () => {
  await reg('box', 'dev', { role: { role: 'dev', owns: 'x' } }); const w = await watch(cookie); assert.strictEqual(w.status, 200); assert.strictEqual(w.headers.get('x-accel-buffering'), 'no');
  await until(() => w.state()?.peers.length === 2, { timeout: 2000 }); assert.ok(w.state().docs.some((d) => d.name === 'plans/one'));
  await post('/send', { from: 'writer', fromAddr: 'box/writer', to: 'box/dev', body: 'MESSAGE-TEXT', intent: 'request', approval: true });
  await post('/send', { from: 'writer', fromAddr: 'box/writer', to: 'box/dev', body: 'MESSAGE-TEXT', intent: 'inform' });
  await post('/pins/add', { from: 'box/writer', to: 'dev', title: 'Fix the lamp', body: 'PIN-BODY' });
  await until(() => w.state().held.length === 1 && w.state().pins.length === 1 && w.of('events').flat().some((e) => e.type === 'message' && e.fresh), { timeout: 2000 });
  assert.strictEqual(w.state().pins[0].title, 'Fix the lamp'); assert.ok(!/MESSAGE-TEXT|PIN-BODY|inbox-secret|secret\.sock|sid-/.test(w.raw), 'leaked');
  const late = await watch(cookie); await until(() => late.state(), { timeout: 2000 }); assert.ok(late.of('events').flat().every((e) => !e.fresh), 'old news acted out again'); w.stop(); late.stop();
});

test('approving from the office is the registry\'s own page, with the password', async () => {
  const w = await watch(cookie); await until(() => w.state(), { timeout: 2000 }); const id = w.state().held[0].id, page = await get(`/approve?id=${id}`, { Cookie: cookie }); assert.strictEqual(page.headers.get('x-frame-options'), 'SAMEORIGIN'); assert.ok((await page.text()).includes('MESSAGE-TEXT'));
  assert.strictEqual((await fetch(`${base}/office/live`, { method: 'POST', headers: { Cookie: cookie } })).status, 405);
  await form('/approve', { id, decision: 'approve', password: 'wrong' }, cookie); assert.strictEqual(w.state().held.length, 1);
  await form('/approve', { id, decision: 'approve', password: PW }, cookie); await until(() => w.state().held.length === 0, { timeout: 2000 }); w.stop();
});

test('signing out ends the stream', async () => {
  const w = await watch(cookie); await until(() => w.state(), { timeout: 2000 }); await get('/logout', { Cookie: cookie }); await until(() => w.ended, { timeout: 2000 }); assert.strictEqual((await get('/office/live', { Cookie: cookie })).status, 401);
});

(async () => {
  server = createRegistry({ token: TOKEN }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`;
  const bad = await run('office'); server.close(); process.exit(bad ? 1 : 0);
})();
