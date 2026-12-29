'use strict';
/**
 * install.js — wire the mesh hooks into Claude Code's global settings.
 *
 * Adds SessionStart / SessionEnd entries to ~/.claude/settings.json, preserving
 * any hooks already configured there. Idempotent: re-running replaces only the
 * mesh's own entries, which are tagged by their command path.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SETTINGS = process.env.CLAUDE_SETTINGS
  || path.join(os.homedir(), '.claude', 'settings.json');
const HOOK_DIR = path.join(__dirname, '..', 'hooks');
const MARK = 'claude-mesh';

const entry = (script) => ({
  hooks: [{ type: 'command', command: `node ${path.join(HOOK_DIR, script)}`, timeout: 10 }],
});
// Runs after every tool call, so it must cost nothing while the board is empty:
// node only starts when the relay has written a list for this machine.
const pinEntry = () => ({
  hooks: [{ type: 'command', timeout: 10,
    // Both files must exist: after a downgrade the script is gone but a list may be left.
    command: ((list, script) => `if [ -s "${list}" ] && [ -f "${script}" ]; then node "${script}"; fi`)(path.join(require('./config.js').DIR, 'pins.json'), path.join(HOOK_DIR, 'pin-check.js')) }],
});
// The time of day. No node and no network: a shell script, silent for ten minutes at a stretch during work.
const timeEntry = (event) => ({
  hooks: [{ type: 'command', timeout: 5,
    command: ((script, notes) => `if [ -f "${script}" ]; then sh "${script}" "${notes}" ${event}; fi`)(path.join(HOOK_DIR, 'time.sh'), path.join(require('./config.js').DIR, 'time')) }],
});
// Waits as long as the question is open. Claude Code only: Codex has not been tried.
const promptEntry = () => ({
  hooks: [{ type: 'command', timeout: 86_400,
    command: ((script) => `if [ -f "${script}" ]; then node "${script}"; fi`)(path.join(HOOK_DIR, 'prompt.js')) }],
});
/** Every hook the mesh installs, for Claude Code and Codex alike. */
const HOOKS = [
  ['SessionStart', () => entry('session-start.js')], ['SessionEnd', () => entry('session-end.js')],
  ['PostToolUse', () => [pinEntry(), timeEntry('PostToolUse')]], ['UserPromptSubmit', () => [pinEntry(), timeEntry('UserPromptSubmit')]],
];

const CLAUDE_HOOKS = [...HOOKS, ['PermissionRequest', promptEntry]];

// A mesh hook from an older install method (an npm git checkout under
// ~/.npm/_cacache/tmp/git-clone*) does not carry the mark, and once npm cleans
// that directory the hook fails on every session start. Treat a mesh hook
// script whose file is gone as ours, so install() replaces it.
const deadMeshHook = (cmd) => {
  const m = String(cmd || '').match(/^node\s+(\S+\/hooks\/session-(?:start|end)\.js)\s*$/);
  return !!m && !fs.existsSync(m[1]);
};

const isMesh = (e) =>
  JSON.stringify(e).includes(MARK) ||
  (e.hooks || []).some((h) => String(h.command || '').includes(MARK) || String(h.command || '').includes(HOOK_DIR) || deadMeshHook(h.command));

/**
 * Make sure `claude-mesh` runs from a non-interactive shell. Every hook context
 * and REPLY line tells agents to run it, and when it is "command not found"
 * they conclude the peer cannot be replied to. Writes ~/.local/bin/claude-mesh
 * unless a working one is already on PATH.
 */
function ensureLauncher({ dryRun = false } = {}) {
  const cli = path.resolve(__dirname, '..', 'bin', 'claude-mesh');
  const onPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .map((d) => path.join(d, 'claude-mesh'))
    .find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });
  if (onPath) return { launcher: onPath, created: false };
  const dir = path.join(os.homedir(), '.local', 'bin');
  const file = path.join(dir, 'claude-mesh');
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    // A dangling symlink (an uninstalled npm global) blocks the write.
    try { if (fs.lstatSync(file).isSymbolicLink()) fs.unlinkSync(file); } catch {}
    fs.writeFileSync(file, `#!/usr/bin/env bash\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  }
  return { launcher: file, created: true };
}

function install({ dryRun = false, acceptInbound = false } = {}) {
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch {}

  // Without this, some permission modes HOLD an inbound peer message for the
  // user to approve instead of delivering it, so a mesh message can sit unseen
  // in an idle session. Opt-in, because it lets any peer start a turn here.
  if (acceptInbound) settings.crossSessionInbound = 'accept';

  settings.hooks ||= {};
  for (const [event, make] of CLAUDE_HOOKS) {
    const existing = (settings.hooks[event] || []).filter((e) => !isMesh(e));
    settings.hooks[event] = [...existing, ...[make()].flat()];
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
    if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, SETTINGS + '.mesh-backup');
    fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  }
  const launcher = dryRun ? null : ensureLauncher();
  return { settingsPath: SETTINGS, hooks: Object.keys(settings.hooks), launcher,
           crossSessionInbound: settings.crossSessionInbound || '(unset)' };
}

function uninstall() {
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return { removed: 0 }; }
  let removed = 0;
  for (const [event] of CLAUDE_HOOKS) {
    const before = (settings.hooks?.[event] || []).length;
    if (settings.hooks?.[event]) {
      settings.hooks[event] = settings.hooks[event].filter((e) => !isMesh(e));
      removed += before - settings.hooks[event].length;
      if (!settings.hooks[event].length) delete settings.hooks[event];
    }
  }
  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  return { removed, settingsPath: SETTINGS };
}

/**
 * Install the relay as a user service so a machine stays reachable across
 * reboots. Without this the relay is a terminal someone has to remember to
 * start, and a machine silently drops off the mesh when it is closed.
 */
/**
 * Link the mesh skill into ~/.claude/skills so sessions learn the conventions
 * (naming, intents, etiquette) without any of it sitting in CLAUDE.md. A skill
 * costs nothing until it is invoked.
 */
function installSkill({ dryRun = false } = {}) {
  const installed = [];

  // Claude Code, and Codex when it is present: same skill content, worded for
  // each client's naming. A Codex session that cannot see the mesh commands
  // can be delivered TO but can never reply or start a conversation.
  const targets = [
    { home: path.join(os.homedir(), '.claude'), src: path.join(__dirname, '..', 'skills', 'mesh') },
    { home: codexHome(), src: path.join(__dirname, '..', 'skills-codex', 'mesh'), optional: true },
  ];

  for (const t of targets) {
    if (t.optional && !fs.existsSync(t.home)) continue;
    if (!fs.existsSync(t.src)) continue;
    const dst = path.join(t.home, 'skills', 'mesh');
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      try { fs.rmSync(dst, { recursive: true, force: true }); } catch {}
      fs.cpSync(t.src, dst, { recursive: true });
    }
    installed.push(dst);
  }
  return { installed, dst: installed[0] };
}

function codexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/**
 * Register the mesh hooks with Codex. Codex uses the same hook events and the
 * same stdin-JSON contract as Claude Code, so the hook scripts are shared; only
 * the config file differs. Existing hooks are preserved.
 */
function installCodexHooks({ dryRun = false } = {}) {
  const home = codexHome();
  if (!fs.existsSync(home)) return { skipped: 'codex not installed' };

  const file = path.join(home, 'hooks.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  cfg.hooks ||= {};

  for (const [event, make] of HOOKS) {
    const kept = (cfg.hooks[event] || []).filter((e) => !isMesh(e));
    cfg.hooks[event] = [...kept, ...[make()].flat()];
  }

  if (!dryRun) {
    if (fs.existsSync(file)) fs.copyFileSync(file, file + '.mesh-backup');
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  }
  // Codex trusts hooks by hash and skips changed ones until re-trusted, so an
  // update needs the user to approve them again in Codex.
  return { file, events: HOOKS.map(([e]) => e), note: 'codex may ask you to re-trust these hooks' };
}

function installService({ dryRun = false } = {}) {
  const bin = path.join(__dirname, '..', 'bin', 'claude-mesh');
  const node = process.execPath;

  if (process.platform === 'darwin') {
    const label = 'dev.claude-mesh.relay';
    const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
    const file = path.join(dir, `${label}.plist`);
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${node}</string><string>${bin}</string><string>relay</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${path.join(os.homedir(), 'Library/Logs/claude-mesh-relay.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(os.homedir(), 'Library/Logs/claude-mesh-relay.log')}</string>
</dict></plist>
`;
    if (!dryRun) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, plist);
    }
    return { platform: 'darwin', file, label,
             reload: [`launchctl unload ${file} 2>/dev/null || true`,
                      `launchctl load -w ${file}`] };
  }

  const dir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const file = path.join(dir, 'claude-mesh-relay.service');
  const unit = `[Unit]
Description=claude-mesh relay
After=network-online.target

[Service]
Type=simple
ExecStart=${node} ${bin} relay
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
`;
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, unit);
  }
  return { platform: 'linux', file,
           reload: ['systemctl --user daemon-reload',
                    'systemctl --user enable --now claude-mesh-relay',
                    'systemctl --user restart claude-mesh-relay'] };
}

/** Write the service file and (re)start it, so an upgrade needs no ceremony. */
function applyService() {
  const r = installService();
  const { execSync } = require('child_process');
  const ran = [], env = { ...process.env };
  // Under su, sudo, cron or some agents this is missing, and systemctl --user then cannot find the user's services.
  if (r.platform === 'linux' && !env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
  for (const cmd of r.reload || []) {
    try { execSync(cmd, { stdio: ['ignore', 'ignore', 'pipe'], env }); ran.push(cmd); }
    catch (e) { console.error(`claude-mesh: "${cmd}" failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`); }
  }
  if (ran.length !== (r.reload || []).length) console.error(`claude-mesh: THE RELAY WAS NOT RESTARTED, so this machine is still running the old version. In a normal terminal, as this user, run:\n  ${r.reload.join('\n  ')}`);
  return { ...r, ran, ok: ran.length === (r.reload || []).length };
}

module.exports = { install, uninstall, ensureLauncher, installService, applyService, installSkill, installCodexHooks, codexHome, SETTINGS };
