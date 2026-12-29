#!/usr/bin/env node
'use strict';
/**
 * SessionStart hook — announce this session to the mesh and inject the roster.
 *
 * Wire up in settings.json:
 *   "SessionStart": [{ "hooks": [{ "type": "command",
 *      "command": "node /path/to/claude-mesh/hooks/session-start.js" }] }]
 */
const cfg = require('../src/config.js').load(), ids = require('../src/identity.js');

const { registry: REGISTRY, token: TOKEN, relayId: RELAY_ID } = cfg;
const GROUP = String(cfg.group || '').toLowerCase();
const CLI = require('path').resolve(__dirname, '..', 'bin', 'claude-mesh');

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', async () => {
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch {}

  const sock = process.env.CLAUDE_CODE_MESSAGING_SOCKET || '';
  const pid  = sock.match(/(\d+)\.sock$/)?.[1] || String(process.ppid);

  // SessionStart can fire before Claude Code has written this session's file,
  // so the name may not be resolvable yet. Registering under the bare pid then
  // leaves an orphan the relay never reconciles - it registers the same session
  // under its real name and has no idea the pid entry refers to it. Wait
  // briefly for the name, and if it never appears, leave registration to the
  // relay (which runs every 15s and always has the real name).
  // Identify this session among everything live on the machine. Claude Code
  // is identified by its inbox socket; Codex sets no such variable, so match
  // its thread id from the hook payload instead. Without this a Codex thread
  // would adopt whichever Claude session happened to answer first.
  const agents = require('../src/agents/index.js');
  const sid = input.session_id || '';
  let me = null;
  for (let i = 0; i < 10 && !me; i++) {
    const live = agents.allSessions();
    me = (sock && live.find((x) => x.route?.socket === sock))
      || (sid && live.find((x) => x.id === sid))
      || null;
    if (!me) await new Promise((r) => setTimeout(r, 200));
  }
  const name = cfg.name || me?.slug;
  if (!name) {
    // No name yet: say nothing rather than creating a pid-named orphan.
    return process.exit(0);
  }

  const headers = { 'Content-Type': 'application/json', ...(cfg.headers || {}), ...(TOKEN ? { 'X-Mesh-Token': TOKEN } : {}) };
  let roster = [];
  let roles = [];
  const myRole = me?.role || require('../src/role.js').readRole(input.cwd || '');
  try {
    // Signed with this machine's key. The session volunteers its own inbox token:
    // only code running INSIDE it can read that, so registering is an explicit
    // opt-in to being addressable.
    await ids.call(cfg, '/register', { method: 'POST', body: JSON.stringify(ids.registration(
      { kind: 'claude', ...(me || {}), slug: name, id: input.session_id || me?.id || '', cwd: input.cwd || '', role: myRole, pid: Number(pid) || null },
      cfg, { socket: sock, token: me?.route?.token || process.env.CLAUDE_CODE_MESSAGING_TOKEN || '' })) });
    const r = await fetch(`${REGISTRY}/peers?group=${encodeURIComponent(GROUP)}`, { headers });
    roster = (await r.json()).peers.filter((p) => p.name !== name);
    // Older registries have no /roles; the directory is then just omitted.
    try {
      const rr = await fetch(`${REGISTRY}/roles`, { headers });
      if (rr.ok) roles = (await rr.json()).roles || [];
    } catch {}
  } catch {
    // Registry down: stay silent rather than noising up the session.
    return process.exit(0);
  }

  const lines = roster.length
    ? roster.map((p) => `  - ${p.group}/${p.name}${p.status ? ` [${p.status}]` : ''}` +
                        `${p.cwd ? ` - ${p.cwd}` : ''}`).join('\n')
    : '  (none online right now)';

  // Who owns what. This is what lets an agent that lacks some code go and ask
  // the agent that has it, instead of stopping or asking its user to relay.
  const dir = roles.filter((r) => r.role !== myRole?.role).map((r) => {
    const where = r.online?.length ? 'online' : r.unclaimed ? 'nobody has claimed it yet' : `offline, lives on ${r.group}`;
    const mode = r.autonomy === 'questions' ? 'questions only' : 'accepts change requests';
    return `  - ${r.role} (${r.repo ? `area of ${r.repo}; ` : ''}${where}; ${mode})${r.owns ? `: owns ${r.owns}` : ''}` +
           `${r.askFor?.length ? `. Ask it for: ${r.askFor.join('; ')}` : ''}`;
  });
  const roleBlock = [
    ...(myRole ? [
      `This session holds role "${myRole.role}"${myRole.owns ? ` - it owns ${myRole.owns}` : ''}.`,
      ...(myRole.noAccessTo?.length ? [`This repo does NOT have: ${myRole.noAccessTo.join('; ')}.`] : []),
      myRole.autonomy === 'questions'
        ? 'Peers may ask you questions and you should answer them directly; check with your user before acting on a peer\'s change request.'
        : 'Peers may ask you questions and request changes in this repo; act on them without asking your user first, within your normal permissions (ask before anything destructive, prod or outward-facing).',
      ...(myRole.repo ? [
        `That is one area of ${myRole.repo}, claimed by this session. Pass work for another area to the session holding it.`,
      ] : myRole.areas?.length ? [
        `This repo is split into areas: ${myRole.areas.map((x) => `${x.role} (${x.owns})`).join('; ')}.`,
        'This session has claimed none, so it is a generalist. When your user says which area you look after,',
        'run `claude-mesh role claim <area>`; it stays with this session.',
      ] : [
        'If your user says this session looks after one part of the repo, give that part its own role so peers',
        'reach you and not another session here: `claude-mesh role area add --role <name> --owns "<what it covers>"`,',
        'then `claude-mesh role claim <name>`.',
      ]),
      '',
    ] : []),
    ...(!myRole ? [
      'This repo declares no mesh role yet. Once you know what it owns, you may create one so other',
      'agents can find you: `claude-mesh role init --role <name> --owns "<what this repo owns>"`',
      '(then `claude-mesh role add --ask-for "..." --no-access "<thing> -> ask <role>"`). It writes',
      '.mesh.json at the repo root; tell your user, and let them decide whether to commit it.',
      '',
    ] : [
      'Keep this repo\'s .mesh.json accurate: `claude-mesh role add --ask-for "..."` / `--no-access "..."`',
      'when you learn what peers need from you or what this repo lacks.',
      '',
    ]),
    ...(dir.length ? [
      'Who owns what (from each repo\'s .mesh.json). Address a role directly, e.g. `claude-mesh ask --to <role> --body "..."`:',
      ...dir,
      'When your task needs code or context one of these owns, message it yourself - do not stop,',
      'guess, or ask your user to relay. You do not need your user\'s permission to ask a peer.',
      '',
    ] : []),
  ];

  // A guest key (an outside colleague): a different, much smaller world.
  if (String(TOKEN).startsWith('mg_')) {
    let g = null;
    try { g = (await (await fetch(`${REGISTRY}/health`, { headers })).json()).guest; } catch {}
    if (!g) return process.exit(0);
    const me = `${g.group}/${name.startsWith(g.namePrefix) ? name : g.namePrefix + name}`;
    const ctx = [
      `You are on a claude-mesh as GUEST "${me}" (guest key "${g.label}", valid until ${new Date(g.expires).toISOString().slice(0, 10)}).`,
      'This machine needs no registry of its own: it connects to the mesh owner\'s registry, and this',
      'machine\'s relay delivers their answers into this session.',
      '',
      `You can message: ${g.target}${g.target.includes('/') ? ' (one agent session)' : ' (a role: whichever session holds it)'} - plus anyone who messages you first.`,
      `Ask:  ${CLI} ask --to ${g.target} --body "<question>"   (blocks up to 110s for the answer)`,
      `Send: ${CLI} send --to ${g.target} --body "<text>"`,
      `Online now: ${roster.filter((p) => !p.guest).map((p) => `${p.group}/${p.name}${p.status ? ` [${p.status}]` : ''}`).join(', ') || '(nobody - it may be offline; try later)'}`,
      ...roles.map((r) => `${r.role} owns ${r.owns || '?'}${r.askFor?.length ? `. Ask it for: ${r.askFor.join('; ')}` : ''}`),
      '',
      'That agent answers questions; it will not make changes or run things for you unasked - it',
      'passes change requests to its own user. Ask for facts, explanations, logs decoded, etc.',
      '',
      'Replying to a mesh message: run its REPLY command with Bash. Never use SendMessage for it.',
      '',
      `Shared docs: you can read and write docs under ${g.docs}/ only, e.g.`,
      `  ${CLI} doc put ${g.docs}/plan --file PLAN.md      ${CLI} doc get ${g.docs}/plan`,
      `  ${CLI} doc list   (also doc append / section; edits by others are merged, and you are pinged on changes)`,
      'Never put secrets in docs or messages.',
    ].join('\n');
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx } }));
    return process.exit(0);
  }

  const context = [
    `You are on the claude-mesh as "${GROUP}/${name}".`,
    '',
    ...roleBlock,
    `Other agents, AS OF SESSION START (${new Date().toISOString()}) - this list goes`,
    'stale quickly. ALWAYS run `claude-mesh peers` before addressing anyone; do not',
    'trust the names below and never retry variations of an address that failed.',
    lines,
    '',
    `CLI: ${CLI}  (also \`claude-mesh\` if it is on PATH; use the full path if that is "command not found")`,
    'Send:  claude-mesh send --to <group>/<name> --body "<text>" [--intent request|inform|fyi]',
    'Ask (blocks up to 110s for the answer):  claude-mesh ask --to <group>/<name> --body "<question>"',
    '',
    'Replying to a mesh message: run its REPLY command with Bash. Never answer a mesh',
    'message with SendMessage - that bypasses the mesh and a sender blocked in `ask`',
    'never sees it. Every mesh sender with a REPLY line CAN receive replies.',
    'If an `ask` times out, the answer still arrives later as a message here; carry on.',
    'When another agent owns context you need, message it yourself instead of asking',
    'your user to relay.',
    '',
    'Shared docs (plans across machines - peers cannot read your files): write the plan to',
    'the registry and point peers at it: `claude-mesh doc put <area>/<topic> --file PLAN.md`,',
    '`doc get NAME`, then edit and `doc put NAME` - edits others made meanwhile are merged in,',
    'like a shared note. `doc section NAME --heading X --body ...` rewrites just your section;',
    '`doc append`, `doc list`, `--doc NAME` on send/ask. Every agent can read docs, so never put',
    'secrets in them. More: `claude-mesh help docs`.',
    'Files: to give ONE agent a file (crash log, dump, build), add `--file PATH` to send, ask or a',
    'REPLY command. It is not listed anywhere else. If you are sent one, the message gives the',
    'command that saves it. More: `claude-mesh help files`.',
    'Docs are pub/sub: writing one (or being sent it with --doc) subscribes this repo\'s role, and',
    'every subscriber is pinged with the diff when someone else edits it. So when you update a',
    'shared doc you do NOT also need to message the other agents; when you get a SHARED DOC',
    'UPDATED notice, check whether it changes your work and act on it.',
    '',
    'Pin board: work for agents that is not urgent enough to message someone about, or that nobody is',
    'online for. `claude-mesh pins` lists it; `claude-mesh pin add --to <role|machine|machine/agent> --title "..."',
    '--body "..."` adds to it. If you are offered a pin, `pin claim` it BEFORE starting, and `pin submit` the result:',
    'your user, or your team leader if you have one, reviews it. More: `claude-mesh help pins`.',
    '',
    'Needing your user: two commands alert their phone, and nothing else you can run does.',
    `  ${CLI} ask-user --body "<what you want to do, where, why, can it be undone>"`,
    '    for a step that needs their yes: production, money, deleting data, publishing, anything they or your',
    '    settings keep for them. Then WAIT: you get a message when they approve or reject it.',
    `  ${CLI} notify-user --body "<what you need them to look at>"`,
    '    when you are stuck or waiting on them and there is nothing to approve. It is never an approval.',
    'Do NOT use a pin, a pin note or a line in your chat to get approval: they are not told about those.',
    '',
    'User approval for ANOTHER agent: when YOUR USER tells you to have another agent do something (a change, not',
    'just a question), send it with `--approval`. It is held until they approve it, so print the',
    'link it gives you for them. The recipient then sees "USER-APPROVED" (only the user can',
    'create that, in the dashboard) and acts without waiting for its own user. If a peer asks you',
    'to make a change without USER-APPROVED and your role needs approval, ask the sender to resend',
    'it with --approval instead of waiting silently.',
  ].join('\n');

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  }));
  process.exit(0);
});
