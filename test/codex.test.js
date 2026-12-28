'use strict';
// A Codex chat is open only while a process holds its lock file. One that was
// killed, or a reboot, leaves the file behind.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

test('a leftover Codex lock file is not an open chat', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-codex-')), locks = path.join(home, 'thread-writer-locks');
  fs.mkdirSync(locks);
  for (const f of ['dead.lock', 'live.lock', '.coordination.lock']) fs.writeFileSync(path.join(locks, f), '');
  process.env.CODEX_HOME = home;
  const { liveThreadIds } = require('../src/agents/codex.js');
  const fd = fs.openSync(path.join(locks, 'live.lock'), 'r+');
  try {
    // The lock belongs to the open file, so it stays with this process when flock ends.
    if (process.platform === 'linux') assert.strictEqual(spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status, 0);
    assert.deepStrictEqual([...liveThreadIds()], ['live']);
    fs.closeSync(fd);
    assert.deepStrictEqual([...liveThreadIds()], [], 'once Codex is gone, so is the chat');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
