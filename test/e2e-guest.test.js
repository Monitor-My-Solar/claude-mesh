'use strict';
/**
 * End-to-end as a guest: a real relay and CLI on the guest's machine, holding
 * only a guest key and talking to the guest listener. Both directions: the
 * guest asks the LAN agent, and a LAN agent asks the guest.
 */
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { test, run, assert, until } = require('./helpers.js');

const TOKEN = 'e2e-token-0123456789';
const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-e2eg-'));
const sessionsDir = path.join(tmp, 'sessions');
const socksDir = path.join(tmp, 'cc-socks');
const PID = process.pid;
const sockPath = path.join(socksDir, `${PID}.sock`);
const delivered = [];
process.env.MESH_STATE = path.join(tmp, 'state.json');
process.env.MESH_USERS = path.join(tmp, 'users.json');
process.env.MESH_GUESTS = path.join(tmp, 'guests.json');
process.env.MESH_TOKEN = TOKEN;
const { key: KEY } = require('../src/guests.js').createGuests(process.env.MESH_GUESTS)
  .create({ label: 'Dan', target: 'fw', docs: 'us', by: 'test' });

let base, gbase;
const lan = async (p, opts = {}) => (await fetch(base + p, {
  headers: { 'Content-Type': 'application/json', 'X-Mesh-Token': TOKEN }, ...opts })).json();
const guestEnv = () => ({ ...process.env, MESH_REGISTRY: gbase, MESH_TOKEN: KEY, MESH_RELAY_ID: 'danlaptop',
  MESH_GROUP: 'danlaptop', MESH_AUTO_UPDATE: '0', CLAUDE_SESSIONS_DIR: sessionsDir, HOME: tmp,
  MESH_CONFIG_DIR: path.join(tmp, 'cfg'), CLAUDE_CODE_MESSAGING_SOCKET: sockPath });
const cli = (args) => new Promise((resolve) => execFile(process.execPath, [path.join(root, 'bin', 'claude-mesh'), ...args],
  { env: guestEnv(), timeout: 30000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

test('the guest relay registers under the guest group and prefix', async () => {
  const peer = await until(async () => (await lan('/peers')).peers.find((p) => p.name === 'dan-worker-one'),
    { timeout: 15000, what: 'the guest relay to register' });
  assert.strictEqual(peer.group, 'guest-dan');
  assert.strictEqual(peer.role, null);
});

test('a LAN agent asks the guest; the guest answers with its REPLY command', async () => {
  delivered.length = 0;
  const q = await lan('/send', { method: 'POST', body: JSON.stringify({
    to: 'guest-dan/dan-worker-one', from: 'zakhome/fwagent', intent: 'reply-needed', body: 'which board rev?' }) });
  assert.ok(q.ok, JSON.stringify(q));
  const frames = await until(() => delivered.length >= 2 && delivered.slice(), { timeout: 15000, what: 'delivery to the guest session' });
  const content = JSON.parse(frames[1]).message.content;
  assert.ok(content.includes('which board rev?'));
  const line = content.split('\n').find((l) => l.startsWith('REPLY:'));
  const args = line.replace(/^REPLY: \S+ /, '').match(/--to (\S+) --re (\S+)/);
  assert.ok(args, line);
  const waiting = lan(`/await?id=${q.id}&wait=15`);
  const r = await cli(['send', '--to', args[1], '--re', args[2], '--body', 'rev C']);
  assert.strictEqual(r.code, 0, r.stderr);
  const got = (await waiting).reply?.body || '';
  assert.ok(got.endsWith('rev C'), got);
  assert.ok(got.startsWith('[EXTERNAL GUEST'), 'the answer is stamped too: the asker must know it came from outside');
});

test('the guest asks its target and gets the answer', async () => {
  const asking = cli(['ask', '--to', 'fw', '--body', 'what does code 7 mean?', '--wait', '20']);
  const m = await until(async () => {
    const { messages } = await lan('/inbox?relay=lanrelay&wait=1');
    return (messages || []).find((x) => x.body.includes('what does code 7 mean?'));
  }, { timeout: 15000, what: 'the question to reach the LAN agent' });
  assert.ok(m.body.startsWith('[EXTERNAL GUEST'));
  assert.strictEqual(m.fromAddr, 'guest-dan/dan-worker-one');
  await lan('/ack', { method: 'POST', body: JSON.stringify({ ids: [m.id] }) });
  await lan('/send', { method: 'POST', body: JSON.stringify({ to: m.fromAddr, from: 'zakhome/fwagent', re: m.id, body: 'overvoltage' }) });
  const r = await asking;
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('overvoltage'), r.stdout);
});

test('the guest CLI reports its scope, and needs no registry', async () => {
  const r = await cli(['status']);
  assert.ok(r.stdout.includes('GUEST key "Dan"'), r.stdout);
  assert.ok(r.stdout.includes('no registry of your own'), r.stdout);
  assert.ok(/relay\s+running/.test(r.stdout), r.stdout);
});

let relay;
(async () => {
  const { createRegistry } = require('../src/registry.js');
  const server = createRegistry().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  server.guestServer.listen(0, '127.0.0.1');
  await new Promise((r) => server.guestServer.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  gbase = `http://127.0.0.1:${server.guestServer.address().port}`;
  // The LAN agent the guest may talk to (no relay: the test reads its inbox).
  await lan('/register', { method: 'POST', body: JSON.stringify({ name: 'fwagent', group: 'zakhome', relay: 'lanrelay',
    role: { role: 'fw', owns: 'firmware', autonomy: 'questions' } }) });

  fs.mkdirSync(socksDir, { recursive: true });
  const fake = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) !== -1) { delivered.push(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
  });
  await new Promise((r) => fake.listen(sockPath, r));
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(path.join(sessionsDir, `${PID}.json`), JSON.stringify({
    pid: String(PID), sessionId: 'sess-g', cwd: '/work', version: '2.1.251', kind: 'interactive',
    messagingSocketPath: sockPath, name: 'worker-one', nameSource: 'user', status: 'idle', updatedAt: Date.now() }));
  fs.writeFileSync(path.join(sessionsDir, `${PID}.abc.key`), JSON.stringify({ peerToken: 'peer-inbox-token' }));

  relay = spawn(process.execPath, [path.join(root, 'bin', 'claude-mesh'), 'relay'],
    { env: guestEnv(), stdio: process.env.VERBOSE ? 'inherit' : 'ignore' });

  const failed = await run('end-to-end as a guest (guest relay + CLI)');
  relay.kill(); fake.close(); server.close(); server.guestServer.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
