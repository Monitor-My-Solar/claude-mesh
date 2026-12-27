'use strict';
/** Files sent agent to agent: only the receiver is told how to fetch one, and nothing else shows it. */
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { randomBytes } = require('crypto');
const { spawn } = require('child_process');
const { test, run, assert, sleep, until } = require('./helpers.js');

const TOKEN = 'test-token-0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-files-'));
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'),
  MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_TOKEN: TOKEN, MESH_MAX_FILE: '3000000', MESH_MAX_FILES: '5000000' });
const DIR = path.join(tmp, 'files');

const { key: KEY } = require('../src/guests.js').createGuests(process.env.MESH_GUESTS).create({ label: 'Dan', target: 'fw', docs: 'us', by: 'test' });
const { createRegistry } = require('../src/registry.js');
const { createFiles, safeName } = require('../src/files.js');
const { atLeast } = require('../src/version.js');

let base, gbase, sid;
const call = (p, opts = {}, tok = TOKEN, b = base) => fetch(b + p, { redirect: 'manual', ...opts, headers: { 'Content-Type': 'application/json', ...(tok ? { 'X-Mesh-Token': tok } : {}), ...(opts.headers || {}) } });
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) });
const post = async (p, body, tok, b) => json(await call(p, { method: 'POST', body: JSON.stringify(body) }, tok, b));
const reg = (name, version = '0.14.0+abc', extra = {}) => post('/register', { name, group: 'g1', relay: `r-${name}`, version, route: { socket: `/tmp/x/${name}.sock`, token: 'x' }, ...extra });
const drain = async (name) => {
  const { messages } = await (await call(`/inbox?relay=r-${name}&wait=0`)).json();
  await post('/ack', { ids: messages.map((m) => m.id) });
  return messages;
};
const upload = async (buf, tok) => json(await call('/files/upload', { method: 'POST', body: buf }, tok));
const get = (id, tok, b) => call('/files/get', { headers: { 'X-File-Id': id } }, tok, b);
const onDisk = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /\.(bin|part)$/.test(f)) : []);
/** The real CLI, run as a machine of its own. */
const cli = (args, home = path.join(tmp, 'home')) => new Promise((resolve) => {
  const env = { ...process.env, HOME: home, MESH_REGISTRY: base, MESH_GROUP: 'g1', MESH_NAME: 'g1/mms' };
  delete env.CLAUDE_CODE_MESSAGING_SOCKET; delete env.CODEX_THREAD_ID; delete env.CODEX_SESSION_ID;
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'claude-mesh'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => resolve({ code, out, err }));
});

const log = path.join(tmp, 'crash.log');
const bytes = Buffer.concat([Buffer.from('Guru Meditation \0\xff\n', 'latin1'), randomBytes(1_500_000)]);
let id;

test('the CLI sends a binary file and the receiver saves the same bytes', async () => {
  fs.writeFileSync(log, bytes);
  const s = await cli(['send', '--to', 'g1/dongle', '--file', log, '--body', 'crash from today']);
  assert.strictEqual(s.code, 0, s.err);
  const [m, ...more] = await drain('dongle');
  assert.strictEqual(more.length, 0);
  assert.ok(m.body.startsWith('crash from today') && m.body.includes('crash.log (1.4 MB)'), m.body);
  id = m.body.match(/claude-mesh file get ([0-9a-f]{32})\n/)[1];
  const g = await cli(['file', 'get', id], path.join(tmp, 'home2'));
  assert.strictEqual(g.code, 0, g.err);
  const saved = g.out.trim();
  assert.ok(saved.startsWith(path.join(tmp, 'home2', '.claude-mesh', 'files')) && saved.endsWith('/crash.log'), saved);
  assert.ok(fs.readFileSync(saved).equals(bytes), 'same bytes');
  assert.strictEqual(fs.statSync(saved).mode & 0o777, 0o600);
  assert.strictEqual((await cli(['file', 'get', id], path.join(tmp, 'home2'))).code, 0, 'fetching it twice is fine');
});

test('saving never overwrites a different file', async () => {
  const mine = path.join(tmp, 'mine.txt'); fs.writeFileSync(mine, 'keep me');
  const r = await cli(['file', 'get', id, '--out', mine]);
  assert.strictEqual(r.code, 1); assert.match(r.err, /already exists/);
  assert.strictEqual(fs.readFileSync(mine, 'utf8'), 'keep me');
});

test('nothing else on the mesh shows the file, its name or its id', async () => {
  await sleep(1200);                      // let state.json be written
  for (const p of ['/docs', '/activity', '/queue', '/peers', '/pins', '/approvals', '/docs/view?name=crash.log', '/office/doc?name=crash.log', '/ui']) {
    const t = await (await call(p, { headers: { Cookie: `mesh_sid=${sid}` } })).text();
    assert.ok(!t.includes(id) && !t.includes('crash.log (') && !/"[^"]*crash\.log"/.test(t), `${p} shows it: ${t.slice(0, 200)}`);
  }
  // The office is a stream: read its first full picture of the mesh.
  const live = await call('/office/live', { headers: { Cookie: `mesh_sid=${sid}` } });
  const rd = live.body.getReader(); let seen = '';
  await until(async () => { seen += Buffer.from((await rd.read()).value || []).toString(); return seen.includes('dongle'); }, { what: 'the office feed' });
  await rd.cancel();
  assert.ok(!seen.includes(id) && !seen.includes('crash'), 'the office shows it');
  assert.ok(!fs.readFileSync(path.join(DIR, 'index.json'), 'utf8').includes(id), 'only a hash of the id is kept');
  assert.ok(!onDisk().some((f) => f.includes(id)));
});

test('the id is needed, and a download cannot run as a page', async () => {
  assert.strictEqual((await get('')).status, 404);
  assert.strictEqual((await get('0'.repeat(32))).status, 404);
  assert.strictEqual((await get(id, '')).status, 401);
  const r = await get(id); await r.arrayBuffer();
  assert.strictEqual(r.headers.get('content-type'), 'application/octet-stream');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('content-disposition'), 'attachment');
});

test('an upload nobody was sent cannot be fetched, and one upload goes to one agent', async () => {
  const { body } = await upload('hello');
  assert.strictEqual((await get(body.id)).status, 404);
  const files = [{ id: body.id, name: '../../.ssh/\u202eauth\norized_keys' }];
  assert.strictEqual((await post('/send', { to: 'dongle', from: 'g1/mms', body: 'x'.repeat(16_384), files })).status, 200);
  const [m] = await drain('dongle');
  assert.ok(m.body.length <= 16_384 && m.body.includes(`claude-mesh file get ${body.id}`), 'a long message never cuts off the command');
  assert.ok(m.body.includes('  _auth_orized_keys (5 bytes)'), m.body.slice(-400));
  assert.strictEqual((await post('/send', { to: 'other', from: 'g1/mms', body: 'x', files })).status, 409);
  assert.strictEqual((await drain('other')).length, 0);
  assert.strictEqual(safeName('..'), 'file'); assert.strictEqual(safeName('C:\\x\\a.log'), 'a.log');
});

test('refused, with nothing delivered or left behind: old machine, wrong name, approval, folder, too big', async () => {
  const before = onDisk().length;
  const big = path.join(tmp, 'big.bin'); fs.writeFileSync(big, Buffer.alloc(3_000_001));
  for (const [args, want] of [
    [['send', '--to', 'g1/old', '--file', log], /claude-mesh update/],
    [['send', '--to', 'g1/nobody', '--file', log], /unknown peer/],
    [['send', '--to', 'g1/dongle', '--file', log, '--approval'], /--approval/],
    [['send', '--to', 'g1/dongle', '--file', tmp], /not a file/],
    [['send', '--to', 'g1/dongle', '--file', log, '--file', big], /too large/],
    [['send', '--to', 'g1/dongle', '--file', path.join(tmp, 'missing')], /ENOENT/],
  ]) { const r = await cli(args); assert.strictEqual(r.code, 1, args.join(' ')); assert.match(r.err, want); }
  const { body } = await upload('x');
  const files = [{ id: body.id, name: 'x' }];
  assert.strictEqual((await post('/send', { to: 'old', from: 'g1/mms', body: 'x', files })).status, 409, 'the registry checks too, not only the CLI');
  assert.strictEqual((await post('/send', { to: 'dongle', from: 'g1/mms', body: 'x', files, approval: true })).status, 400);
  assert.strictEqual((await call('/files/rm', { method: 'POST', headers: { 'X-File-Id': body.id } })).status, 200);
  assert.strictEqual(onDisk().length, before);
  assert.strictEqual((await drain('dongle')).length + (await drain('old')).length, 0);
});

test('guests can neither send, fetch nor be sent files', async () => {
  for (const b of [base, gbase]) {
    assert.strictEqual((await call('/files/upload', { method: 'POST', body: 'x' }, KEY, b)).status, 403);
    assert.strictEqual((await get(id, KEY, b)).status, 403);
    assert.strictEqual((await post('/send', { to: 'fw', body: 'x', files: [{ id }] }, KEY, b)).status, 403);
  }
  await post('/register', { name: 'dan', relay: 'x', version: '0.14.0' }, KEY, gbase);
  const guest = (await (await call('/peers')).json()).peers.find((p) => p.guest);
  assert.strictEqual((await call(`/files/check?to=${guest.group}/${guest.name}&size=5`)).status, 403);
});

test('an upload cut off halfway leaves nothing, and the total is capped', async () => {
  const before = onDisk().length;
  await new Promise((resolve) => {
    const r = http.request(`${base}/files/upload`, { method: 'POST', headers: { 'X-Mesh-Token': TOKEN, 'Content-Length': 2_000_000 } });
    r.on('error', resolve); r.write(Buffer.alloc(500_000)); setTimeout(() => r.destroy(new Error('gone')), 200);
  });
  await until(() => onDisk().length === before, { what: 'the partial upload to go' });
  const first = await upload(Buffer.alloc(3_000_000));
  assert.strictEqual(first.status, 200, 'an aborted upload gives its space back');
  assert.strictEqual((await json(await call('/files/check?to=g1/dongle&size=3000000'))).status, 507);
  await call('/files/rm', { method: 'POST', headers: { 'X-File-Id': first.body.id } });
  assert.strictEqual((await json(await call('/files/check?to=g1/dongle&size=3000000'))).status, 200);
});

test('ask gets a file back in the answer', async () => {
  const asked = cli(['ask', '--to', 'g1/dongle', '--body', 'patch?', '--wait', '20']);
  const m = await until(async () => (await drain('dongle'))[0], { what: 'the question' });
  await reg('mms');
  const { body } = await upload('fixed');
  await post('/send', { to: 'g1/mms', from: 'g1/dongle', re: m.id, body: 'here', files: [{ id: body.id, name: 'fix.patch' }] });
  const r = await asked;
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(r.out.startsWith('here') && r.out.includes(`file get ${body.id}`), r.out);
});

test('files survive a registry restart, expire, and can be taken back', async () => {
  const again = createFiles(DIR);
  assert.ok(fs.readFileSync(again.get(id).path).equals(bytes));
  fs.writeFileSync(path.join(DIR, `${'a'.repeat(64)}.part`), 'x'); fs.writeFileSync(path.join(DIR, 'notes.txt'), 'not ours');
  createFiles(DIR);
  assert.ok(!fs.existsSync(path.join(DIR, `${'a'.repeat(64)}.part`)) && fs.existsSync(path.join(DIR, 'notes.txt')));
  const real = Date.now;
  try { Date.now = () => real() + 8 * 86_400_000; assert.strictEqual(again.get(id).status, 404); assert.strictEqual(onDisk().length, 0); } finally { Date.now = real; }
  const { body } = await upload('oops');
  await post('/send', { to: 'dongle', from: 'g1/mms', body: 'x', files: [{ id: body.id, name: 'a' }] });
  assert.strictEqual((await cli(['file', 'rm', body.id])).code, 0);
  assert.strictEqual((await get(body.id)).status, 404);
});

test('a full disk refuses the file and the registry stays up; a blocked save says what to do', async () => {
  await drain('dongle');                  // what the test before this one left waiting
  const { body } = await upload('data');
  const block = path.join(DIR, 'index.json.tmp'); fs.mkdirSync(block);      // the index cannot be written
  try { assert.strictEqual((await post('/send', { to: 'dongle', from: 'g1/mms', body: 'x', files: [{ id: body.id, name: 'a' }] })).status, 507); } finally { fs.rmdirSync(block); }
  assert.strictEqual((await call('/health')).status, 200);
  assert.strictEqual((await drain('dongle')).length, 0);
  const two = (await upload('data')).body;
  assert.strictEqual((await post('/send', { to: 'dongle', from: 'g1/mms', body: 'x', files: [{ id: two.id, name: 'a' }] })).status, 200);
  const r = await cli(['file', 'get', two.id, '--out', path.join(log, 'under-a-file')]);
  assert.strictEqual(r.code, 1); assert.match(r.err, /--out PATH/);
});

test('versions compare by number', () => {
  assert.ok(atLeast('0.14.0+x', [0, 14, 0]) && atLeast('1.0.0', [0, 14, 0]) && !atLeast('0.9.9', [0, 14, 0]) && !atLeast('', [0, 14, 0]));
});

(async () => {
  const server = createRegistry().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  await new Promise((r) => server.guestServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`; gbase = `http://127.0.0.1:${server.guestServer.address().port}`;
  const s = await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'zak', password: 'correct-horse-9' }) });
  sid = s.headers.get('set-cookie').match(/mesh_sid=([^;]+)/)[1];
  await reg('dongle', undefined, { role: { role: 'fw', owns: 'firmware' } }); await reg('other'); await reg('old', '0.13.1+abc');
  const failed = await run('files, agent to agent');
  server.close(); server.guestServer.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
