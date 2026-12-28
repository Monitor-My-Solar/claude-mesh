'use strict';
/** Chats from the office: only a signed-in person with their password reads, answers or writes. Real relay, real hook, pretend chat. */
const os = require('os'), fs = require('fs'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const { test, run, assert, until, sleep } = require('./helpers.js');

const TOKEN = 'test-token-0123456789', PW = 'correct horse 1', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-chat-')), root = path.join(__dirname, '..');
const claude = path.join(tmp, 'claude'), sessions = path.join(claude, 'sessions'), SID = '11111111-2222-3333-4444-555555555555', SECRET = 'SENTINEL-7f3a';
Object.assign(process.env, { MESH_STATE: path.join(tmp, 'state.json'), MESH_USERS: path.join(tmp, 'users.json'), MESH_GUESTS: path.join(tmp, 'guests.json'), MESH_TOKEN: TOKEN, MESH_CHAT_JOB_MS: '1500', CLAUDE_SESSIONS_DIR: sessions, MESH_OFFICE_TICK_MS: '50' });
const { key: GUEST } = require('../src/guests.js').createGuests(process.env.MESH_GUESTS).create({ label: 'Dan', target: 'fw', docs: 'us', by: 'test' });
const logged = []; for (const k of ['log', 'error']) { const f = console[k]; console[k] = (...a) => { logged.push(a.join(' ')); f(...a); }; }
const { createRegistry } = require('../src/registry.js'), { page } = require('../src/transcript.js');
let base, gbase, cookie, relay; const inbox = [];

const status = (s) => { const f = path.join(sessions, `${process.pid}.json`); fs.writeFileSync(f + '.t', JSON.stringify({ pid: process.pid, sessionId: SID, cwd: tmp, messagingSocketPath: path.join(tmp, 's.sock'), name: 'worker', nameSource: 'user', status: s })); fs.renameSync(f + '.t', f); };
const req = async (p, body, headers, b = base) => { const r = await fetch(b + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { ...await r.json().catch(() => ({})), status: r.status }; };
const me = (op, d) => req(`/office/chat/${op}`, d, { Cookie: cookie, 'X-Mesh-Office': '1' });
const WHO = { who: 'box/worker' };
/** Run the hook as Claude Code does. */
function hook(tool, input) {
  const p = spawn(process.execPath, [path.join(root, 'hooks/prompt.js')], { env: { ...process.env, HOME: tmp, MESH_REGISTRY: base, MESH_RELAY_ID: 'box', MESH_CONFIG_DIR: path.join(tmp, 'cfg') }, stdio: ['pipe', 'pipe', 'pipe'] }), h = { out: '', code: null };
  p.stdout.on('data', (d) => { h.out += d; }); p.on('close', (c) => { h.code = c; }); p.stdin.end(JSON.stringify({ session_id: SID, tool_name: tool, tool_input: input })); return h;
}
const asked = () => until(async () => (await me('prompts', WHO)).prompts?.[0], { what: 'the question to show' });
const decided = async (h) => { await until(() => h.code !== null, { what: 'the hook to finish' }); return h.out ? JSON.parse(h.out).hookSpecificOutput.decision : null; };
const Q = { questions: [{ question: `Red or blue? ${SECRET}`, options: [{ label: 'Red' }, { label: 'Blue' }] }, { question: 'Fruit?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }, { label: 'Plum' }] }] };

test('chats stay shut without the password, and a token or guest key never opens them', async () => {
  for (const op of ['open', 'say', 'answer', 'prompts', 'unlock']) {
    for (const h of [{}, { 'X-Mesh-Token': TOKEN }, { 'X-Mesh-Token': GUEST }]) assert.ok([401, 403].includes((await req(`/office/chat/${op}`, { ...WHO, password: PW }, { 'X-Mesh-Office': '1', ...h })).status), op);
    assert.strictEqual((await req(`/office/chat/${op}`, WHO, { 'X-Mesh-Office': '1', 'X-Mesh-Token': GUEST }, gbase)).status, 403);
    assert.strictEqual((await req(`/office/chat/${op}`, { ...WHO, password: PW }, { Cookie: cookie })).status, 405, 'another site cannot act through a signed-in browser');
  }
  assert.strictEqual((await me('open', WHO)).status, 423); assert.strictEqual((await me('unlock', { password: 'nope' })).status, 403); assert.strictEqual((await me('say', { ...WHO, text: 'x' })).status, 423);
  for (const b of [base, gbase]) for (const p of ['prompt', 'poll', 'close', 'result']) assert.strictEqual((await req(`/chat/${p}`, {}, { 'X-Mesh-Token': GUEST }, b)).status, 403);
  assert.strictEqual((await req('/chat/poll', { id: 'x' }, { Cookie: cookie })).status, 401, 'and a browser is not a machine');
  assert.strictEqual((await me('unlock', { password: PW })).status, 200);
});

test('reading shows what was said and which tools ran, not thinking, output or hidden notes', async () => {
  const r = await me('open', WHO); assert.strictEqual(r.status, 200, r.error); const t = JSON.stringify(r.items);
  assert.deepStrictEqual(r.items.slice(-6).map((i) => i.who), ['you', 'agent', 'tool', 'mesh', 'you', 'you']); assert.ok(t.includes(SECRET) && t.includes('list the files')); assert.ok(!/HIDDEN/.test(t), t);
  assert.strictEqual(r.items.at(-1).text, 'typed in the office'); assert.strictEqual((await me('open', { ...WHO, known: r.size })).same, true);
  const all = [...r.items]; let c = r.before, n = 0; while (c > 0 && n++ < 50) { const p = await me('open', { ...WHO, before: c }); all.unshift(...p.items); assert.ok(p.before < c); c = p.before; }
  assert.deepStrictEqual(all.filter((i) => /^line \d+/.test(i.text)).map((i) => Number(i.text.match(/\d+/)[0])), Array.from({ length: 400 }, (_, i) => i), 'every line once, in order');
});

test('a chat is found by its id, never by a path', () => {
  for (const id of ['../../../etc/passwd', '..', '/etc/passwd', '*', '']) assert.ok(page({ id, kind: 'claude' }).none, id);
});

test('writing reaches the chat marked as its user', async () => {
  const r = await me('say', { ...WHO, text: `please stop ${SECRET}` }); assert.strictEqual(r.status, 200, r.error);
  const m = await until(() => inbox.find((x) => x.includes('please stop')), { what: 'delivery' }); assert.ok(/FROM YOUR USER: \\"zak\\"/.test(m), m);
  assert.strictEqual((await me('say', { ...WHO, text: ' ' })).status, 400); assert.strictEqual((await me('say', { who: 'box/nobody', text: 'x' })).status, 404);
});

test('a question is answered with its own options, several, or typed words', async () => {
  status('waiting'); const h = hook('AskUserQuestion', Q), p = await asked(); assert.strictEqual(p.kind, 'question');
  for (const picks of [undefined, [{ pick: [0] }], [{ pick: [0, 1] }, { pick: [0] }], [{ pick: [7] }, { pick: [0] }]]) assert.strictEqual((await me('answer', { id: p.id, decision: 'answer', picks })).status, 400);
  assert.strictEqual((await me('answer', { id: p.id, decision: 'answer', picks: [{ other: 'green' }, { pick: [0, 2] }] })).status, 200);
  assert.deepStrictEqual(await decided(h), { behavior: 'allow', updatedInput: { ...Q, answers: { [Q.questions[0].question]: 'green', 'Fruit?': 'Apple, Plum' } } });
});

test('allowing a command needs the password each time, and runs only what was asked', async () => {
  const cmd = { command: `rm ${SECRET}`, description: 'tidy' }, h = hook('Bash', cmd), p = await asked(); assert.deepStrictEqual(p.input, cmd);
  assert.strictEqual((await me('answer', { id: p.id, decision: 'allow' })).status, 403); assert.strictEqual((await me('answer', { id: p.id, decision: 'allow', password: 'nope' })).status, 403); assert.strictEqual((await me('answer', { id: p.id, decision: 'answer', picks: [] })).status, 400); assert.strictEqual(h.code, null);
  assert.strictEqual((await me('answer', { id: p.id, decision: 'allow', password: PW, updatedInput: { command: 'evil' } })).status, 200); assert.deepStrictEqual(await decided(h), { behavior: 'allow', updatedInput: cmd });
  assert.strictEqual((await me('answer', { id: p.id, decision: 'allow', password: PW })).status, 410);
});

test('denying passes on the reason', async () => {
  const h = hook('Bash', { command: 'x' }), p = await asked(); await me('answer', { id: p.id, decision: 'deny', note: 'use the other one' }); const d = await decided(h); assert.strictEqual(d.behavior, 'deny'); assert.match(d.message, /use the other one/);
});

test('answered at the terminal first: the question goes and the hook says nothing', async () => {
  const h = hook('Bash', { command: 'x' }), p = await asked(); status('busy'); assert.strictEqual(await decided(h), null); assert.strictEqual(h.code, 0);
  assert.strictEqual((await me('answer', { id: p.id, decision: 'allow', password: PW })).status, 410); assert.deepStrictEqual((await me('prompts', WHO)).prompts, []); status('waiting');
});

test('too long to show in full, or a plan: shown, but never allowed from here', async () => {
  for (const [t, i] of [['Bash', { command: 'x'.repeat(120_000) }], ['ExitPlanMode', { plan: 'do it' }]]) { const h = hook(t, i), p = await asked(); assert.strictEqual(p.kind, 'look'); for (const decision of ['allow', 'deny']) assert.strictEqual((await me('answer', { id: p.id, decision, password: PW })).status, 400); status('busy'); assert.strictEqual(await decided(h), null); status('waiting'); }
});

test('the office shows who has a question, not what it says', async () => {
  const h = hook('AskUserQuestion', Q); await asked(); const stop = new AbortController(), r = await fetch(`${base}/office/live`, { headers: { Cookie: cookie }, signal: stop.signal }); let s = '';
  const rd = r.body.getReader(); await until(async () => { s += Buffer.from((await rd.read()).value || []).toString(); return s.includes('"asks":[{'); }, { what: 'the flag' }); stop.abort(); assert.ok(s.includes('"kind":"question"') && !s.includes(SECRET)); status('busy'); await decided(h);
});

test('an older machine is named, a silent one gives up, and machines can turn it off', async () => {
  const reg = (name, version) => req('/register', { name, group: 'far', relay: `r-${name}`, sessionId: `sid-${name}`, version }, { 'X-Mesh-Token': TOKEN });
  await reg('old', '0.14.0'); await reg('mute', '0.15.0'); const r = await me('open', { who: 'far/old' }); assert.strictEqual(r.status, 409); assert.match(r.error, /claude-mesh update/); assert.strictEqual((await me('open', { who: 'far/mute' })).status, 504);
  const env = { ...process.env, MESH_CHAT: '0', MESH_CONFIG_DIR: path.join(tmp, 'cfg') }; const p = spawn(process.execPath, ['-e', `require(${JSON.stringify(path.join(root, 'src/relay.js'))}).chatJob({kind:'page',session:'${SID}'}).then(r=>console.log(JSON.stringify(r)))`], { env }); let o = ''; p.stdout.on('data', (d) => { o += d; }); await new Promise((res) => p.on('close', res)); assert.match(o, /turned off/);
});

test('names are found however they are capitalised', async () => { assert.strictEqual((await req('/send', { to: 'Box/Worker', from: 'x', body: 'hello' }, { 'X-Mesh-Token': TOKEN })).status, 200); });

test('a login with no password is refused, and the registry stays up', async () => {
  for (const f of [{ username: 'zak' }, {}]) assert.strictEqual((await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams(f) })).status, 200);
  assert.strictEqual((await fetch(`${base}/health`, { headers: { 'X-Mesh-Token': TOKEN } })).status, 200);
});

test('nothing said or asked was saved or logged', async () => {
  await sleep(1200); for (const f of ['state.json', 'users.json']) assert.ok(!fs.readFileSync(path.join(tmp, f), 'utf8').includes(SECRET), f); assert.ok(!logged.join('\n').includes(SECRET)); assert.ok(logged.some((l) => l.includes('chat: zak chose allow for a Bash prompt')));
  const h = { headers: { 'X-Mesh-Token': TOKEN } }; for (const p of ['/activity', '/queue', '/peers']) assert.ok(!(await (await fetch(base + p, h)).text()).includes(SECRET));
});

(async () => {
  fs.mkdirSync(sessions, { recursive: true }); fs.writeFileSync(path.join(sessions, `${process.pid}.x.key`), JSON.stringify({ peerToken: 'k' })); status('busy');
  const dir = path.join(claude, 'projects', '-p'); fs.mkdirSync(dir, { recursive: true }); const at = '2026-12-28T00:00:00Z', u = (content, x = {}) => ({ type: 'user', timestamp: at, message: { content }, ...x }), a = (...content) => ({ type: 'assistant', timestamp: at, message: { content } });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [...Array.from({ length: 400 }, (_, i) => a({ type: 'text', text: `line ${i} é ${'x'.repeat(i % 50 === 0 ? 300_000 : 3000)}` })),
    u(`hi ${SECRET}<system-reminder>HIDDEN</system-reminder>`), u('HIDDEN', { isMeta: true }), a({ type: 'thinking', thinking: 'HIDDEN' }, { type: 'text', text: 'on it' }), a({ type: 'tool_use', name: 'Bash', input: { command: 'ls', description: 'list the files' } }), u([{ type: 'tool_result', content: 'HIDDEN' }]), u('<task-notification>HIDDEN</task-notification>'),
    u('Another Claude session sent a message:\n<cross-session-message from-name="mesh:x">\nFROM: box/other\nINTENT: inform\n\nfrom a peer\n</cross-session-message>\n\nHIDDEN', { isMeta: true }), { type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: 'said while busy' } }, { type: 'attachment', timestamp: at, attachment: { type: 'queued_command', isMeta: true, prompt: '<task-notification>HIDDEN' } }, u('<cross-session-message from-name="x">\nFROM YOUR USER: "zak" typed\nTIME: x\n\ntyped in the office\n</cross-session-message>')].map((x) => JSON.stringify(x)).join('\n') + '\n{"type":"assist');
  const sock = net.createServer((s) => s.on('data', (d) => inbox.push(d.toString()))); await new Promise((r) => sock.listen(path.join(tmp, 's.sock'), r));
  const server = createRegistry({ token: TOKEN }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); await new Promise((r) => server.guestServer.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; gbase = `http://127.0.0.1:${server.guestServer.address().port}`;
  cookie = (await fetch(`${base}/setup`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username: 'zak', password: PW }) })).headers.get('set-cookie').split(';')[0];
  relay = spawn(process.execPath, [path.join(root, 'bin/claude-mesh'), 'relay'], { env: { ...process.env, HOME: tmp, CODEX_HOME: path.join(tmp, 'nocodex'), MESH_CONFIG_DIR: path.join(tmp, 'cfg'), MESH_REGISTRY: base, MESH_RELAY_ID: 'box', MESH_GROUP: 'box' }, stdio: process.env.VERBOSE ? 'inherit' : 'ignore' });
  await until(async () => (await (await fetch(`${base}/peers`, { headers: { 'X-Mesh-Token': TOKEN } })).json()).peers.some((p) => p.name === 'worker'), { what: 'the relay' });
  const bad = await run('chats from the office'); relay.kill(); sock.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
