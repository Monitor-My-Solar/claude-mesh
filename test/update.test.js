'use strict';
/** An update must reach the relay that is running, whatever shell it was run from. */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { test, run, assert } = require('./helpers.js');
const ROOT = path.join(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-update-')), app = path.join(tmp, 'app');
const node = (code, env = {}) => { const r = spawnSync(process.execPath, ['-e', code], { cwd: app, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp, MESH_CONFIG_DIR: path.join(tmp, 'cfg'), ...env } }); return { out: r.stdout.trim(), err: r.stderr }; };

test('a running relay notices that its files were replaced, once they have settled, and only where it is started again', () => {
  const code = `const fs=require('fs'),r=require('./src/relay.js'),set=(v)=>fs.writeFileSync('package.json',JSON.stringify({version:v})),o=[];
    o.push(r.replaced(),r.replaced());set('9.0.0');o.push(r.replaced());set('9.0.1');o.push(r.replaced(),r.replaced());console.log(o.join())`;
  assert.strictEqual(node(code, { XPC_SERVICE_NAME: 'dev.claude-mesh.relay' }).out, 'false,false,false,false,true');
  assert.strictEqual(node(code, { SYSTEMD_EXEC_PID: '1' }).out, 'false,false,false,false,false', 'started by hand: nothing would bring it back');
});

if (process.platform === 'linux') test('restarting finds the user\'s services from a bare shell, and says so when it cannot', () => {
  const bin = path.join(tmp, 'bin'), seen = path.join(tmp, 'seen'); fs.mkdirSync(bin); const fake = (code) => fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$XDG_RUNTIME_DIR $*" >> ${seen}\n${code}\n`, { mode: 0o755 });
  const go = () => node("const r=require('./src/install.js').applyService();console.log(r.ok)", { PATH: `${bin}:${process.env.PATH}` });
  fake('exit 0'); let r = go(); assert.strictEqual(r.out, 'true', r.err); assert.ok(fs.readFileSync(seen, 'utf8').trim().split('\n').every((l) => l.startsWith(`/run/user/${process.getuid()} --user`)));
  fake('echo "Failed to connect to bus" >&2; exit 1'); r = go(); assert.strictEqual(r.out, 'false'); assert.match(r.err, /NOT RESTARTED/); assert.match(r.err, /Failed to connect to bus/);
});

(async () => { fs.mkdirSync(app); for (const d of ['src', 'bin', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(app, d), { recursive: true }); const bad = await run('updating'); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(bad ? 1 : 0); })();
