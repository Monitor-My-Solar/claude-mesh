'use strict';
/** The question hook's lifecycle: installed once and removed cleanly, survives a registry restart, goes stale, and password unlock ends. */
const os = require('os'), fs = require('fs'), path = require('path'), { spawn, execFileSync } = require('child_process');
const { test, run, assert, until, sleep } = require('./helpers.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-hook-')), root = path.join(__dirname, '..'), TOKEN = 'test-token-0123456789', PW = 'correct horse 1', SID = 'aaaa1111-2222-3333-4444-555555555555';
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'), MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_TOKEN: TOKEN, MESH_CHAT_FRESH_MS: '1500', MESH_CHAT_WAIT_MS: '400', MESH_CHAT_UNLOCK_MS: '900', CLAUDE_SESSIONS_DIR: path.join(tmp, 'sessions') });
const { createRegistry } = require('../src/registry.js'); let server, port, base, cookie;
const start = () => new Promise((r) => { server = createRegistry({ token: TOKEN }); server.listen(port || 0, '127.0.0.1', () => { port = server.address().port; base = `http://127.0.0.1:${port}`; r(); }); });
const machine = (p, d) => fetch(base + p, { method: 'POST', headers: { 'X-Mesh-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(d) }).then((r) => r.json());
const me = async (op, d) => { const r = await fetch(`${base}/office/chat/${op}`, { method: 'POST', headers: { Cookie: cookie, 'X-Mesh-Office': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(d) }); return { ...await r.json(), status: r.status }; };
const enter = () => machine('/register', { name: 'w', group: 'box', relay: 'box', sessionId: SID, version: '0.15.0' }), unlock = () => me('unlock', { password: PW }), prompts = async () => { await unlock(); return (await me('prompts', { who: 'box/w' })).prompts || []; };
const status = (s) => fs.writeFileSync(path.join(tmp, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, status: s }));

test('installed once, beside other hooks, and removed without touching them', () => {
  const f = path.join(tmp, 'settings.json'), theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo theirs' }] }; fs.writeFileSync(f, JSON.stringify({ model: 'x', hooks: { PermissionRequest: [theirs] } }));
  const env = { ...process.env, CLAUDE_SETTINGS: f, HOME: tmp, MESH_CONFIG_DIR: path.join(tmp, 'cfg') }, call = (fn) => execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(root, 'src/install.js'))}).${fn}()`], { env }), read = () => JSON.parse(fs.readFileSync(f, 'utf8'));
  call('install'); call('install'); const h = read().hooks.PermissionRequest; assert.strictEqual(h.length, 2); assert.deepStrictEqual(h[0], theirs); assert.match(h[1].hooks[0].command, /prompt\.js/); assert.ok(h[1].hooks[0].timeout > 3600);
  call('uninstall'); assert.deepStrictEqual(read().hooks.PermissionRequest, [theirs]); assert.strictEqual(read().model, 'x');
});

test('a password unlock ends by itself', async () => { assert.strictEqual((await unlock()).status, 200); assert.strictEqual((await me('prompts', { who: 'box/w' })).status, 200); await sleep(1000); assert.strictEqual((await me('prompts', { who: 'box/w' })).status, 423); });

test('a question nobody is holding any more goes stale', async () => { const id = 'c'.repeat(32); await machine('/chat/prompt', { id, session: SID, tool: 'Bash', kind: 'allow', input: { command: 'x' } }); assert.strictEqual((await prompts()).length, 1); await sleep(1700); assert.strictEqual((await prompts()).length, 0); assert.strictEqual((await me('answer', { id, decision: 'allow', password: PW })).status, 410); });

test('after a registry restart the question comes back, and is still answerable', async () => {
  status('waiting'); const p = spawn(process.execPath, [path.join(root, 'hooks/prompt.js')], { env: { ...process.env, HOME: tmp, MESH_REGISTRY: base, MESH_CONFIG_DIR: path.join(tmp, 'cfg') }, stdio: ['pipe', 'pipe', 'inherit'] }); let out = ''; p.stdout.on('data', (d) => { out += d; }); const over = new Promise((r) => p.on('close', r));
  p.stdin.end(JSON.stringify({ session_id: SID, tool_name: 'Bash', tool_input: { command: 'x' } })); await until(async () => (await prompts()).length, { what: 'the question' });
  server.closeAllConnections(); await new Promise((r) => server.close(r)); await sleep(300); await start(); await enter(); const q = await until(async () => (await prompts())[0], { timeout: 12_000, what: 'the question again' });
  assert.strictEqual((await me('answer', { id: q.id, decision: 'allow', password: PW })).status, 200); await over; assert.strictEqual(JSON.parse(out).hookSpecificOutput.decision.behavior, 'allow');
});

(async () => {
  fs.mkdirSync(path.join(tmp, 'sessions')); await start(); cookie = (await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'zak', password: PW }) })).headers.get('set-cookie').split(';')[0]; await enter();
  const bad = await run('the question hook'); server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
