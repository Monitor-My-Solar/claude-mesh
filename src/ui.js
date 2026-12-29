'use strict';
/**
 * ui.js — a read-only dashboard served by the registry.
 *
 * Deliberately a single self-contained page with no build step and no
 * dependencies: it exists to answer "who is online and what is out of date"
 * at a glance, which is otherwise an ssh-and-compare-checksums job.
 */
const qr = require('./qr.js');
const SHELL_CSS = `
  :root{--bg:#0f1115;--card:#171a21;--line:#252a34;--fg:#e6e8ec;--dim:#8b93a3;
        --ok:#3fb950;--warn:#d29922;--bad:#f85149;--acc:#58a6ff;color-scheme:dark}
  @media(prefers-color-scheme:light){:root{--bg:#f6f7f9;--card:#fff;--line:#e3e6ea;
        --fg:#1c2024;--dim:#606a76;color-scheme:light}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
       font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}`;

/** Login, or first-run account creation when no users exist yet. */
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function loginPage({ setup = false, error = '', next = '' } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>claude-mesh</title><style>${SHELL_CSS}
  .wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
  form{background:var(--card);border:1px solid var(--line);border-radius:10px;
       padding:26px;width:100%;max-width:340px}
  h1{font-size:15px;margin:0 0 4px}
  p{color:var(--dim);font-size:12px;margin:0 0 18px}
  label{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;
        color:var(--dim);margin:12px 0 4px}
  input{width:100%;padding:8px 10px;background:var(--bg);color:var(--fg);
        border:1px solid var(--line);border-radius:6px;font:inherit}
  input:focus{outline:2px solid var(--acc);outline-offset:-1px}
  button{width:100%;margin-top:18px;padding:9px;background:var(--acc);color:#04121f;
         border:0;border-radius:6px;font:inherit;font-weight:600;cursor:pointer}
  .err{color:var(--bad);font-size:12px;margin-top:12px}
</style></head><body><div class="wrap">
<form method="POST" action="${setup ? 'setup' : 'login'}">
  ${next ? `<input type="hidden" name="next" value="${escHtml(next)}">` : ''}
  <h1>claude-mesh</h1>
  <p>${setup ? 'Create the first account. It will be the admin.' : 'Sign in to view the mesh.'}</p>
  <label for="u">username</label>
  <input id="u" name="username" autocomplete="username" autofocus required>
  <label for="p">password</label>
  <input id="p" name="password" type="password"
         autocomplete="${setup ? 'new-password' : 'current-password'}" required
         ${setup ? 'minlength="8"' : ''}>
  <button type="submit">${setup ? 'Create account' : 'Sign in'}</button>
  ${error ? `<div class="err">${error}</div>` : ''}
</form></div></body></html>`;
}

/**
 * One held request, shown to the signed-in user to approve or reject. The
 * password is asked again on purpose: an agent driving a browser that already
 * holds the session cookie must still not be able to approve its own request.
 */
function approvePage({ h, user, error = '', done = '' }) {
  const age = h ? Math.round((Date.now() - h.msg.ts) / 60_000) : 0;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Approve request</title><style>${SHELL_CSS}
  .wrap{max-width:760px;margin:0 auto;padding:24px 16px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:22px;margin-top:14px}
  h1{font-size:16px;margin:0 0 6px} .dim{color:var(--dim);font-size:12px}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;margin:14px 0;font-size:13px}
  dt{color:var(--dim)} dd{margin:0;word-break:break-word}
  pre{white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--line);
      border-radius:6px;padding:12px;font-size:12.5px;max-height:50vh;overflow:auto}
  label{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:14px 0 4px}
  input{width:100%;max-width:320px;padding:8px 10px;background:var(--bg);color:var(--fg);
        border:1px solid var(--line);border-radius:6px;font:inherit}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
  button{padding:9px 18px;border:0;border-radius:6px;font:inherit;font-weight:600;cursor:pointer}
  .yes{background:var(--ok);color:#04121f} .no{background:transparent;color:var(--bad);border:1px solid var(--bad)}
  .err{color:var(--bad);font-size:13px;margin-top:12px} .ok{color:var(--ok);font-size:14px}
  a{color:var(--acc)}
</style></head><body><div class="wrap">
<a class="dim" href=".">&larr; office</a>
<div class="card">
${done ? `<h1 class="ok">${escHtml(done)}</h1>` : !h ? '<h1>No such request</h1><p class="dim">It was already decided, or expired.</p>' : `
  ${h.notice ? '<h1>An agent wants your attention</h1><p class="dim">There is nothing to approve here. The agent wrote the text below.</p>' : h.self ? `<h1>May this agent go ahead?</h1>
  <p class="dim">It wants to do this itself and is waiting. The agent wrote the text below. Your yes covers only that; its permission settings still apply.</p>` : `<h1>Approve this request?</h1>
  <p class="dim">An agent asked to send this on your behalf. If you approve, the recipient is told
  <b>you</b> authorised it (verified by the registry) and can act without stopping to ask you.
  Its own permission settings still apply.</p>`}
  <dl>
    <dt>from</dt><dd>${escHtml(h.msg.fromAddr || h.msg.from)}${h.msg.fromRole ? ` (role ${escHtml(h.msg.fromRole)})` : ''}${h.msg.unverified ? ' <b class="err">Not verified: its machine cannot yet prove who sent this. It needs claude-mesh update.</b>' : ''}</dd>
    ${h.notice || h.self ? '' : `<dt>to</dt><dd>${escHtml(h.toLabel)}</dd>`}
    <dt>asked</dt><dd>${age} min ago</dd>
    ${h.msg.docRef ? `<dt>shared doc</dt><dd>${escHtml(h.msg.docRef.name)} at v${Number(h.msg.docRef.version)} - you approve that version; <a href="docs/view?name=${encodeURIComponent(h.msg.docRef.name)}&v=${Number(h.msg.docRef.version)}" target="_blank">read it</a></dd>` : ''}
  </dl>
  <pre>${escHtml(h.msg.body)}</pre>
  <form method="POST" action="approve">
    <input type="hidden" name="id" value="${escHtml(h.msg.id)}">
    ${h.notice ? '<div class="row"><button class="yes" name="decision" value="seen">Done</button></div>' : `<label for="p">your password (${escHtml(user)}) - required to approve</label>
    <input id="p" name="password" type="password" autocomplete="current-password">
    <div class="row">
      <button class="yes" name="decision" value="approve">${h.self ? 'Approve' : 'Approve &amp; deliver'}</button>
      <button class="no" name="decision" value="reject" formnovalidate>Reject</button>
    </div>`}
    ${error ? `<div class="err">${escHtml(error)}</div>` : ''}
  </form>`}
</div></div></body></html>`;
}

const { stamp, span } = require('./time.js');
const BOARD_CSS = `${SHELL_CSS}
  a{color:var(--acc)} .dim{color:var(--dim);font-size:12px} .wrap{max-width:1240px;margin:0 auto;padding:20px 16px 60px}
  .top{display:flex;gap:16px;align-items:baseline;flex-wrap:wrap} h1{font-size:18px;margin:0} h2{font-size:14px;margin:0 0 10px}
  .cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:18px;align-items:start}
  .pin{display:block;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:11px 13px;margin-bottom:9px;color:inherit;text-decoration:none;overflow-wrap:anywhere}
  .pin:hover,.pin:focus-visible{border-color:var(--acc)} .pin b{display:block;font-weight:600;margin-bottom:3px} .rev .pin{border-color:var(--warn)} .high{color:var(--bad)}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px;margin-top:16px;overflow-wrap:anywhere}
  label{display:block;font-size:12px;color:var(--dim);margin:12px 0 4px} label.tick{display:inline-flex;gap:7px;align-items:center;margin-right:18px;color:var(--fg);font-size:13px}
  input:not([type=checkbox],[type=radio]),textarea{width:100%;padding:9px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px;font:inherit} textarea{min-height:110px;resize:vertical}
  .two{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:0 16px} .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
  button{padding:9px 16px;border-radius:6px;font:inherit;font-weight:600;cursor:pointer;background:transparent;color:var(--fg);border:1px solid var(--line)}
  .yes{background:var(--ok);color:#04121f;border-color:var(--ok)} .no{color:var(--bad);border-color:var(--bad)} .err{color:var(--bad);margin-top:12px}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:12px;margin:8px 0;font:inherit;font-size:13px}
  ol{padding-left:18px;margin:8px 0} li{margin-bottom:8px} summary{cursor:pointer;font-weight:600}`;
const agoText = (ts) => { const m = Math.round((Date.now() - ts) / 60_000); return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const shell = (title, body, refresh = false) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title><style>${BOARD_CSS}</style></head><body><div class="wrap">${body}</div>${refresh ? `<script>
// Refresh the lists, but never while someone is writing a pin.
setInterval(async () => { if (document.hidden || document.querySelector('details[open]')) return;
  try { const t = await (await fetch('board')).text(), n = new DOMParser().parseFromString(t, 'text/html').querySelector('.cols'); if (n) document.querySelector('.cols').replaceWith(n); } catch {} }, 8000);
</script>` : ''}</body></html>`;

const pinWait = (p) => (p.state !== 'open' ? '' : !p.online ? (p.outdated ? `, but ${p.outdated === 1 ? 'the agent it is for needs' : `the ${p.outdated} agents it is for need`} claude-mesh update` : ', nobody it is for is online')
  : p.asked ? `, asked ${p.asked} time${p.asked === 1 ? '' : 's'}, not taken yet` : '');

/** The pin board and the review board, side by side. */
function boardPage({ pins, user, held = 0, targets, error = '', form = {} }) {
  const at = (p) => (p.lead ? 'lead' : p.state), card = (p) => `<a class="pin" href="pin?id=${escHtml(p.id)}"><b>${p.state === 'new' ? 'New report: ' : ''}${p.high ? '<span class="high">High: </span>' : ''}${escHtml(p.title)}</b>
    <span class="dim">${escHtml(p.id)}, for ${escHtml(p.to)}${p.lead ? `, by ${escHtml(p.holder)}, waiting for ${escHtml(p.lead)}` : p.holder ? `, with ${escHtml(p.holder)}` : pinWait(p)}. ${['done', 'closed'].includes(p.state) ? `Ended ${agoText(p.updated)}` : `Pinned ${agoText(p.created)}, ${{ new: 'waiting for you', open: 'waiting', claimed: 'worked on', review: p.lead ? 'with the leader' : 'waiting for you' }[p.state]} for ${span(Date.now() - (p.since || p.updated))}`}</span></a>`;
  const col = (name, states, empty, cls = '', max = 100) => { const l = pins.filter((p) => states.includes(at(p))); return `<section class="${cls}"><h2>${name}${l.length ? ` (${l.length})` : ''}</h2>${l.slice(0, max).map(card).join('') || `<p class="dim">${empty}</p>`}</section>`; };
  const opt = (l) => l.map((v) => `<option value="${escHtml(v)}">`).join('');
  return shell('Pin board', `<div class="top"><h1>Pin board</h1><a class="dim" href=".">Office</a><a class="dim" href="teams">Teams</a><a class="dim" href="feeds">Feeds</a>${held ? `<a class="dim" href=".">${held} message${held === 1 ? '' : 's'} also waiting for approval</a>` : ''}</div>
<details class="card" ${error ? 'open' : ''}><summary>Pin something new</summary>
<form method="POST" action="board">
  <div class="two"><div><label for="to">Who is it for? A role, a machine, or machine/agent</label><input id="to" name="to" list="who" required value="${escHtml(form.to)}">
    <datalist id="who">${opt(targets.roles)}${opt(targets.groups)}${opt(targets.agents)}</datalist></div>
  <div><label for="t">Title</label><input id="t" name="title" maxlength="140" required value="${escHtml(form.title)}"></div></div>
  <label for="b">What needs doing</label><textarea id="b" name="body" maxlength="6000">${escHtml(form.body)}</textarea>
  <label for="l">Link (optional)</label><input id="l" name="link" type="url" value="${escHtml(form.link)}">
  <p><label class="tick"><input type="checkbox" name="high" ${form.high ? 'checked' : ''}> High priority</label><label class="tick"><input type="checkbox" name="noReview" ${form.noReview ? 'checked' : ''}> No review needed when it is done</label></p>
  <label for="p">Your password (${escHtml(user)}). The agent is told this came from you</label><input id="p" name="password" type="password" autocomplete="current-password" required>
  <div class="row"><button class="yes">Pin it</button></div>${error ? `<div class="err" role="alert">${escHtml(error)}</div>` : ''}
</form></details>
<div class="cols">${col('Needs you', ['new', 'review'], 'Nothing to check or review.', 'rev')}${col('Waiting for an agent', ['open'], 'Nothing pinned.')}${col('Being worked on', ['claimed'], 'Nobody has a pin right now.')}${pins.some((p) => p.lead) ? col('With a team leader', ['lead'], '') : ''}${col('Finished', ['done', 'closed'], 'Nothing yet.', '', 12)}</div>`, true);
}

/** One pin: what was asked, what came back, and the decision. */
function pinPage({ pin: p, user, error = '', form = {} }) {
  if (!p) return shell('No such pin', '<h1>No such pin</h1><p class="dim">It may have been finished more than 30 days ago.</p><a href="board">Pin board</a>');
  const STATE = { new: 'New, waiting for you to pass it on', open: 'Waiting for an agent', claimed: `Being worked on by ${p.holder}`, review: p.lead ? `Waiting for ${p.lead}, who leads the team` : 'Needs your review', done: 'Finished', closed: 'Closed' };
  const link = (u) => (u ? `<p><a href="${escHtml(u)}" target="_blank" rel="noopener noreferrer">${escHtml(u)}</a></p>` : '');
  const live = ['new', 'open', 'claimed', 'review'].includes(p.state), rev = p.state === 'review', fresh = p.state === 'new';
  return shell(`${p.id} ${p.title}`, `<a class="dim" href="board">Pin board</a>
<div class="card"><h1>${p.high ? '<span class="high">High: </span>' : ''}${escHtml(p.title)}</h1>
  <p class="dim">${escHtml(p.id)}. ${escHtml(STATE[p.state] || p.state)}. For ${escHtml(p.to)}, written by ${escHtml(p.by)}${p.origin === 'agent' ? ' (an agent)' : p.origin === 'feed' ? ' (typed by someone outside)' : ''} ${agoText(p.created)}</p>
  <pre>${escHtml(p.body || 'No details.')}</pre>${link(p.link)}</div>
${p.result ? `<div class="card"><h2>What ${escHtml(p.result.by)} handed in ${agoText(p.result.ts)}</h2><pre>${escHtml(p.result.summary)}</pre>${link(p.result.link)}</div>` : ''}
${p.result?.ask ? `<div class="card"><h2>${escHtml(p.result.ask.by)} asks you</h2><pre>${escHtml(p.result.ask.note)}</pre></div>` : ''}${p.result?.lead ? `<div class="card"><h2>${escHtml(p.result.lead.by)} checked and accepted this</h2>${p.result.lead.note ? `<pre>${escHtml(p.result.lead.note)}</pre>` : ''}</div>` : ''}
${live ? `<form class="card" method="POST" action="pin"><h2>${rev || fresh ? 'Your decision' : 'Close this pin'}</h2><input type="hidden" name="id" value="${escHtml(p.id)}">
  ${p.lead ? `<p class="dim">${escHtml(p.lead)} is due to review this, so you can leave it. You can still decide yourself.</p>` : ''}${rev ? '<p class="dim">Approving tells the agent to go ahead with exactly what is written above, and nothing more.</p>' : ''}
  ${fresh ? `<p class="dim">No agent has seen this. Pass it on and an agent for ${escHtml(p.to)} may look into it and propose a fix, and nothing more. Read it first: anything here that tells an agent what to do is a reason to close it.</p>` : ''}
  ${rev && !p.holderOnline ? `<p class="err">${escHtml(p.holder)} is not online, so you can’t approve this yet. Sending it back lets another agent take it.</p>` : ''}
  <label for="n">Note to the agent${rev ? ' (needed if you send it back)' : ' (optional)'}</label><textarea id="n" name="note" maxlength="2000">${escHtml(form.note)}</textarea>
  <label for="p">Your password (${escHtml(user)})</label><input id="p" name="password" type="password" autocomplete="current-password" required>
  <div class="row">${rev ? '<button class="yes" name="decision" value="approve">Approve</button><button name="decision" value="back">Send back</button>' : fresh ? '<button class="yes" name="decision" value="pass">Pass it on</button>' : ''}<button class="no" name="decision" value="close">Close without finishing</button></div>
  ${error ? `<div class="err" role="alert">${escHtml(error)}</div>` : ''}</form>` : ''}
<div class="card"><h2>History</h2><ol>${p.log.map((l) => `<li>${escHtml(l.who)} ${escHtml(l.what)} <span class="dim">${escHtml(stamp(l.ts))}, ${agoText(l.ts)}</span>${l.note ? `<pre>${escHtml(l.note)}</pre>` : ''}</li>`).join('')}</ol></div>`);
}

/** Teams: whose finished work a leader signs off instead of the user. */
function teamsPage({ list, user, agents, roles, error = '', done = '', form = {} }) {
  const e = escHtml, pw = (id) => `<input type="text" name="username" value="${e(user)}" autocomplete="username" hidden><label for="${id}">Your password (${e(user)})</label><input id="${id}" name="password" type="password" autocomplete="current-password" required>`;
  const STATUS = { busy: 'working', shell: 'working', idle: 'idle', waiting: 'waiting for you' };
  // One form for a new team and for changing one: everybody on the mesh, with who is picked.
  const picker = (t, n) => {
    const f = error && String(form.id || '') === (t?.id || '') && form.action !== 'remove' ? form : t || {}, lead = String(f.lead || '').toLowerCase(), mem = new Set((f.members || []).map((v) => v.toLowerCase())), jobs = Object.fromEntries(Object.entries(f.jobs || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const other = (v) => list.find((x) => x.id !== t?.id && x.members.includes(v))?.name;
    const row = (v, title, sub) => { const k = v.toLowerCase(), busy = other(v), id = `${n}-${e(v)}`; return `<div class="ag" data-t="${e(`${v} ${sub}`.toLowerCase())}"><span class="who">${e(title)}<br><span class="dim">${e(sub)}${busy ? `, already in ${e(busy)}` : ''}</span></span>
      <label class="tick"><input type="radio" name="lead" value="${e(v)}" ${lead === k ? 'checked' : ''} required> Leader<span class="sr"> ${e(title)}</span></label>
      <label class="tick"><input type="checkbox" name="m:${e(v)}" ${mem.has(k) ? 'checked' : ''} ${busy ? 'disabled' : ''}> Member<span class="sr"> ${e(title)}</span></label>
      <span class="job"><label for="${id}">What ${e(title)} does in this team (optional)</label><input id="${id}" name="j:${e(v)}" maxlength="200" autocomplete="off" value="${e(jobs[k])}"></span></div>`; };
    const groups = [...new Set(agents.map((a) => a.group))].sort(), known = new Set([...agents.map((a) => a.addr), ...roles.map((r) => r.role)].map((v) => v.toLowerCase()));
    const away = [...new Set([f.lead, ...(f.members || [])].filter((v) => v && !known.has(String(v).toLowerCase())))];
    const holders = (r) => agents.filter((a) => a.role === r).map((a) => a.addr), roleOn = roles.some((r) => lead === r.role || mem.has(r.role));
    return `<form method="POST" action="teams">${t ? `<input type="hidden" name="id" value="${e(t.id)}">` : ''}
  <div class="two"><div><label for="n${n}">Team name</label><input id="n${n}" name="name" maxlength="60" required autocomplete="off" value="${e(f.name)}"></div>
  <div><label for="s${n}">Find an agent</label><input id="s${n}" type="search" class="find" autocomplete="off" placeholder="Name, machine or role"></div></div>
  <p class="dim">Pick one leader and tick the members.</p>
  <div class="ags">${away.length ? `<h3>Not online</h3>${away.map((v) => row(v, v, 'not online right now')).join('')}` : ''}
  ${groups.map((g) => `<h3>${e(g)}</h3>${agents.filter((a) => a.group === g).sort((a, b) => !!b.role - !!a.role || b.named - a.named || a.name.localeCompare(b.name)).map((a) => row(a.addr, a.name, [a.role || 'no role', a.kind === 'codex' ? 'Codex' : '', STATUS[a.status] || '', a.named ? '' : 'unnamed, so its name can change'].filter(Boolean).join(', '))).join('')}`).join('')}
  <details ${roleOn ? 'open' : ''}><summary>Or pick a role, meaning whichever agent holds it</summary>${roles.slice().sort((a, b) => a.role.localeCompare(b.role)).map((r) => row(r.role, r.role, holders(r.role).length ? `now: ${holders(r.role).slice(0, 4).join(', ')}${holders(r.role).length > 4 ? ` and ${holders(r.role).length - 4} more` : ''}` : 'nobody holds it right now')).join('')}</details></div>
  <label for="a${n}">What the team is for (optional). Every agent in it is sent this</label><textarea id="a${n}" name="about" maxlength="1500">${e(f.about)}</textarea>
  <input type="hidden" name="seen" value="${e(roles.flatMap((r) => agents.filter((a) => a.role === r.role).slice(0, 4)).map((a) => a.uuid).filter(Boolean).join(' '))}">
  ${pw(`p${n}`)}${error && f === form ? `<div class="err" role="alert">${e(error)}</div>` : ''}<div class="row"><button class="yes" name="action" value="save">${t ? 'Save changes' : 'Add team'}</button></div></form>`;
  };
  const mine = (t) => error && form.id === t.id, say = (t, v) => `${e(v)}${t.jobs[v] ? ` <span class="dim">(${e(t.jobs[v])})</span>` : ''}`;
  return shell('Teams', `<style>.ags{border:1px solid var(--line);border-radius:6px;max-height:440px;overflow:auto;padding:0 12px 10px} .ags h3{font-size:12px;color:var(--acc);margin:14px 0 2px} .ags summary{margin-top:14px}
  .ag{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:4px 6px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line)} .ag[hidden]{display:none} .ag label.tick{margin:0 0 0 8px;min-height:32px;cursor:pointer}
  .ag .job{display:none;grid-column:1/-1} .ag:has(input:checked) .job{display:block} .ag:has(input:checked) .who{color:var(--ok)} .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}</style>
<div class="top"><h1>Teams</h1><a class="dim" href="board">Pin board</a></div>
<p class="dim">A leader hands pins to its team and signs off their work, so it does not come to you. You still get what the leader passes up, pins you wrote yourself, and reports from outside.</p>
${done ? `<div class="card" role="status">${e(done)}</div>` : ''}
${list.map((t, i) => `<div class="card"><h2>${e(t.name)}</h2>
  <p>Leader: ${say(t, t.lead)}<br>Members: ${t.members.map((m) => say(t, m)).join(', ')}${t.waiting ? `<br>${t.waiting} waiting for the leader` : ''}</p>${t.about ? `<pre>${e(t.about)}</pre>` : ''}
  ${!t.online ? '<p class="err">The leader is not online, so finished work waits until it is. You can decide on it from the board.</p>' : t.old ? '<p class="err">The leader’s machine needs claude-mesh update before it can sign off work.</p>' : ''}
  ${(t.asking || []).map((a, k) => `<form method="POST" action="teams"><p class="err" role="alert">${e(a.name)} says it holds the role ${e(t.lead)}, which leads this team. It cannot act as leader until you confirm it.</p><input type="hidden" name="id" value="${e(t.id)}"><input type="hidden" name="uuid" value="${e(a.uuid)}">${pw(`c${i}-${k}`)}<div class="row"><button class="yes" name="action" value="leader">Let it lead</button></div></form>`).join('')}
  <details ${mine(t) && form.action !== 'remove' ? 'open' : ''}><summary>Change this team</summary>${picker(t, i + 1)}</details>
  <details ${mine(t) && form.action === 'remove' ? 'open' : ''}><summary>Remove this team</summary><form method="POST" action="teams"><input type="hidden" name="id" value="${e(t.id)}"><p class="dim">Its finished work comes to you again.</p>${pw(`r${i}`)}${mine(t) && form.action === 'remove' ? `<div class="err" role="alert">${e(error)}</div>` : ''}<div class="row"><button class="no" name="action" value="remove">Remove team</button></div></form></details></div>`).join('')}
<details class="card" ${(error && !form.id) || !list.length ? 'open' : ''}><summary>Add a team</summary>${picker(null, 0)}</details>
<script>document.addEventListener('input', (ev) => { if (!ev.target.matches('.find')) return; const q = ev.target.value.trim().toLowerCase(), box = ev.target.form.querySelector('.ags');
  if (q) box.querySelectorAll('details').forEach((d) => { d.open = true; });
  for (const r of box.querySelectorAll('.ag')) r.hidden = !!q && !r.dataset.t.includes(q) && !r.querySelector('input:checked');
  for (const h of box.querySelectorAll('h3')) { let n = h.nextElementSibling, any = false; while (n && n.matches('.ag')) { any ||= !n.hidden; n = n.nextElementSibling; } h.hidden = !any; } });</script>`);
}

/** Feeds: what puts outside reports on the board, and how to stop it. */
function feedsPage({ list, user, targets, error = '', done = '', form = {}, key = '', base = '' }) {
  const pw = (id) => `<label for="${id}">Your password (${escHtml(user)})</label><input id="${id}" name="password" type="password" autocomplete="current-password" required>`;
  return shell('Feeds', `<div class="top"><h1>Feeds</h1><a class="dim" href="board">Pin board</a></div>
<p class="dim">A feed puts reports from outside on the pin board by itself.</p>
${done ? `<div class="card" role="status">${escHtml(done)}</div>` : ''}
${key ? `<div class="card"><h2>Its key, shown only this once</h2><pre>${escHtml(key)}</pre><p class="dim">It can add pins for this feed and nothing else. Send it like this:</p>
<pre>curl ${escHtml(base)}/feeds/pin -H 'X-Mesh-Token: THE_KEY' -H 'Content-Type: application/json' \\
  -d '{"key":"report-123","title":"...","body":"...","link":"https://..."}'</pre><p class="dim">The same "key" value is never pinned twice.</p></div>` : ''}
${list.map((f) => `<form class="card" method="POST" action="feeds"><h2>${escHtml(f.label)}</h2><input type="hidden" name="id" value="${escHtml(f.id)}">
  <p>${f.kind === 'github' ? `New issues in ${escHtml(f.repo)}` : 'Reports sent with a feed key'}, for ${escHtml(f.to)}. ${f.ask ? 'You check each one before an agent sees it.' : '<b>Agents see each one straight away.</b>'}</p>
  <p class="dim">${f.count} pinned so far${f.last ? `, last ${agoText(f.last)}` : ''}.${f.kind === 'github' && f.checked ? ` Checked ${agoText(f.checked)}.` : ''}</p>${f.nobody ? `<p class="err">No agent online is ${escHtml(f.to)}. Its pins wait until one is. Check the spelling if you expected one.</p>` : ''}${f.error ? `<p class="err">${escHtml(f.error)}</p>` : ''}
  <details><summary>Change or stop</summary>${pw(`p${escHtml(f.id)}`)}<input type="hidden" name="to" value="${f.ask ? 'off' : 'on'}">
  <div class="row"><button name="action" value="ask">${f.ask ? 'Send straight to agents' : 'Check each one first'}</button><button class="no" name="action" value="remove">Stop this feed</button></div></details></form>`).join('') || '<div class="card">No feeds yet.</div>'}
<details class="card" ${(error && !form.id) || !list.length ? 'open' : ''}><summary>Add a feed</summary><form method="POST" action="feeds">
  <div class="two"><div><label for="l">Name</label><input id="l" name="label" maxlength="60" required value="${escHtml(form.label)}"></div>
  <div><label for="to">Who are its pins for? A role or a machine</label><input id="to" name="to" list="who" required value="${escHtml(form.id ? '' : form.to)}"><datalist id="who">${[...targets.roles, ...targets.groups].map((v) => `<option value="${escHtml(v)}">`).join('')}</datalist></div></div>
  <p><label class="tick"><input type="radio" name="kind" value="github" ${form.kind === 'key' ? '' : 'checked'}> Issues in a public GitHub repository</label><label class="tick"><input type="radio" name="kind" value="key" ${form.kind === 'key' ? 'checked' : ''}> A program of mine, using a key</label></p>
  <label for="r">GitHub repository (owner/name), if it is one</label><input id="r" name="repo" value="${escHtml(form.repo)}">
  <p><label class="tick"><input type="checkbox" name="existing" ${form.existing ? 'checked' : ''}> Include issues that are already open</label><label class="tick"><input type="checkbox" name="ask" ${form.label && !form.ask ? '' : 'checked'}> Let me check each one before an agent sees it</label></p>
  ${pw('p')}<div class="row"><button class="yes" name="action" value="add">Add feed</button></div></form></details>
${error ? `<div class="card err" role="alert">${escHtml(error)}</div>` : ''}`);
}

/** Machines: whose key is whose, and what to do when one changes. */
function machinesPage({ list, old, user, error = '', done = '' }) {
  const e = escHtml, pw = (id) => `<input type="text" name="username" value="${e(user)}" autocomplete="username" hidden><label for="${id}">Your password (${e(user)})</label><input id="${id}" name="password" type="password" autocomplete="current-password" required>`;
  return shell('Machines', `<div class="top"><h1>Machines</h1></div>
<p class="dim">Each machine signs what it sends with its own key, so an agent on one cannot pose as an agent on another. The mesh remembers the first key it sees.</p>
${done ? `<div class="card" role="status">${e(done)}</div>` : ''}${error ? `<div class="card err" role="alert">${e(error)}</div>` : ''}
${old.length ? `<div class="card"><h2>Not verified yet</h2><p>${old.map(e).join(', ')}</p><p class="dim">Run claude-mesh update on ${old.length === 1 ? 'it' : 'each'}. Until then its agents can send messages, marked as not verified, but cannot lead a team.</p></div>` : ''}
${list.map((m, i) => `<div class="card"><h2>${e(m.name)}</h2><p class="dim">${m.agents} agent${m.agents === 1 ? '' : 's'} online. Known ${agoText(m.since)}, last heard ${agoText(m.seen)}. Key ${e(m.print)}</p>
  ${m.waiting.length ? `<p class="err" role="alert">${m.waiting.length === 1 ? 'A different key' : `${m.waiting.length} different keys`} turned up and ${m.waiting.length === 1 ? 'is' : 'are'} being refused.</p><p>Accept one only if you have just reinstalled ${e(m.name)} or cleared its mesh settings, and it matches what <b>claude-mesh fingerprint</b> prints there. Otherwise something is posing as it.</p>
  ${m.waiting.map((w, k) => `<form method="POST" action="machines"><h3>${e(w.print)}</h3><p class="dim">First seen ${agoText(w.at)}</p><input type="hidden" name="name" value="${e(m.name)}"><input type="hidden" name="print" value="${e(w.print)}">${pw(`a${i}-${k}`)}<div class="row"><button class="yes" name="action" value="accept">Accept this key</button>${k ? '' : '<button class="no" name="action" value="refuse">Refuse all</button>'}</div></form>`).join('')}` : ''}
  <details><summary>Accept a key by typing it</summary><form method="POST" action="machines"><p class="dim">After reinstalling ${e(m.name)}: type what <b>claude-mesh fingerprint</b> prints there.</p><input type="hidden" name="name" value="${e(m.name)}"><label for="t${i}">Key</label><input id="t${i}" name="print" maxlength="20" autocomplete="off" required>${pw(`q${i}`)}<div class="row"><button class="yes" name="action" value="accept">Accept this key</button></div></form></details>
  <details><summary>Forget this machine</summary><form method="POST" action="machines"><p class="dim">For a machine you no longer use, or one going back to an older claude-mesh. The next key it shows will be believed.</p><input type="hidden" name="name" value="${e(m.name)}">${pw(`f${i}`)}<div class="row"><button class="no" name="action" value="forget">Forget it</button></div></form></details></div>`).join('') || '<div class="card">No machine has shown its key yet.</div>'}`);
}

function phonesPage({ list, user, on, code = '', link = '', error = '', done = '' }) {
  const pw = (id) => `<label for="${id}">Your password (${escHtml(user)})</label><input id="${id}" name="password" type="password" autocomplete="current-password" required>`;
  return shell('Phones', `<div class="top"><h1>Phones</h1></div>
<p class="dim">A paired phone can read your agents' chats. To allow a command, answer or write to an agent, it asks for Face ID each time.</p>
${on ? '' : '<div class="card err">The entrance for the app is not switched on, so a phone cannot pair yet.</div>'}
${done ? `<div class="card" role="status">${escHtml(done)}</div>` : ''}${error ? `<div class="card err" role="alert">${escHtml(error)}</div>` : ''}
${code ? `<div class="card"><h2>${link ? 'Scan this with your iPhone\'s camera' : 'Type this code into the app'}</h2>${link ? `${qr.svg(link)}<p>Or type this into the app:</p>` : ''}<pre>${escHtml(code)}</pre><p class="dim">It works once, for 10 minutes, and only on your home network.</p></div>` : ''}
${list.map((d) => `<form class="card" method="POST" action="phones"><h2>${escHtml(d.name)}</h2><input type="hidden" name="id" value="${escHtml(d.id)}">
  <p class="dim">${d.platform === 'android' ? 'Android' : 'iPhone'}, paired by ${escHtml(d.user)} ${agoText(d.created)}, last used ${agoText(d.seen)}. Alerts ${d.push ? 'on' : 'off'}.</p>${d.ended ? '<p class="dim"><b>No longer works:</b> the password it was paired with has changed. Pair it again to use it.</p>' : ''}
  <details><summary>Lost it, or finished with it?</summary>${pw(`p${escHtml(d.id)}`)}<div class="row"><button class="no" name="action" value="remove">Remove this phone</button></div></details></form>`).join('') || '<div class="card">No phone is paired.</div>'}
<details class="card" ${list.length || code ? '' : 'open'}><summary>Pair a phone</summary><form method="POST" action="phones">${pw('p')}<div class="row"><button class="yes" name="action" value="code">Get a code</button></div></form></details>`);
}

function page(token) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>claude-mesh</title>
<style>
  :root{--bg:#0f1115;--card:#171a21;--line:#252a34;--fg:#e6e8ec;--dim:#8b93a3;
        --ok:#3fb950;--warn:#d29922;--bad:#f85149;--acc:#58a6ff;color-scheme:dark}
  @media(prefers-color-scheme:light){:root{--bg:#f6f7f9;--card:#fff;--line:#e3e6ea;
        --fg:#1c2024;--dim:#606a76;color-scheme:light}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
       font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
  header{padding:18px 22px;border-bottom:1px solid var(--line);display:flex;
         align-items:baseline;gap:14px;flex-wrap:wrap}
  h1{font-size:15px;margin:0;letter-spacing:.02em}
  .dim{color:var(--dim)}
  main{padding:18px 22px;max-width:1100px}
  .grp{margin-bottom:22px}
  .grp h2{font-size:13px;margin:0 0 8px;color:var(--acc);font-weight:600}
  table{width:100%;border-collapse:collapse;background:var(--card);
        border:1px solid var(--line);border-radius:8px;overflow:hidden}
  th,td{text-align:left;padding:7px 11px;border-bottom:1px solid var(--line);
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);font-weight:600}
  tr:last-child td{border-bottom:0}
  .pill{display:inline-block;padding:1px 7px;border-radius:20px;font-size:11px}
  .idle{background:#3fb95022;color:var(--ok)}
  .busy{background:#58a6ff22;color:var(--acc)}
  .waiting{background:#d2992222;color:var(--warn)}
  .stale{background:#f8514922;color:var(--bad)}
  .old{color:var(--warn)}
  .cur{color:var(--dim)}
  .named::after{content:"*";color:var(--acc);margin-left:3px}
  .cwd{color:var(--dim);max-width:340px}
  .empty{color:var(--dim);padding:26px;text-align:center;
         border:1px dashed var(--line);border-radius:8px}
</style></head><body>
<header>
  <h1>claude-mesh</h1>
  <span class="dim" id="meta">loading…</span>
  <span style="margin-left:auto"><a class="dim" href="office/">back to the office</a> · <a class="dim" href="board">pin board<span id="nrev"></span></a> · <a class="dim" href="guests">guest keys</a> · <a class="dim" href="logout">sign out</a></span>
</header>
<main id="out"></main>
<script>
const TOKEN = '';   // authenticated by the session cookie
const ago = ms => { const s = Math.round(ms/1000);
  return s < 60 ? s+'s' : s < 3600 ? Math.round(s/60)+'m' : Math.round(s/3600)+'h'; };

async function load(){
  const h = {};       // cookie is sent automatically
  let peers = [], health = {}, docs = [], approvals = [];
  try {
    [peers, health, docs] = await Promise.all([
      fetch('peers', {headers:h}).then(r=>r.json()).then(d=>d.peers||[]),
      fetch('health', {headers:h}).then(r=>r.json()),
      fetch('docs', {headers:h}).then(r=>r.json()).then(d=>d.docs||[]).catch(()=>[]),
    ]);
    approvals = await fetch('approvals', {headers:h}).then(r=>r.json()).then(d=>d.held||[]).catch(()=>[]);
    const nr = await fetch('pins', {headers:h}).then(r=>r.json()).then(d=>(d.pins||[]).filter(p=>p.state==='review'&&!p.lead).length).catch(()=>0);
    document.getElementById('nrev').textContent = nr ? ' (' + nr + ' to review)' : '';
  } catch(e){ document.getElementById('meta').textContent = 'registry unreachable'; return; }

  // The newest version anyone reports is treated as current, so machines that
  // are behind stand out without hardcoding a release number here.
  const versions = peers.map(p=>p.version).filter(Boolean).concat(health.version||[]);
  const newest = versions.sort().pop() || '';

  document.getElementById('meta').textContent =
    'registry ' + (health.version||'?') + ' · ' + peers.length + ' session' +
    (peers.length===1?'':'s') + ' · ' +
    new Set(peers.map(p=>p.group)).size + ' machine(s)';

  const groups = {};
  for (const p of peers) (groups[p.group] ||= []).push(p);

  const out = document.getElementById('out');
  if (!peers.length){ out.innerHTML = '<div class="empty">No sessions registered.<br>' +
      'Check that each machine is running <code>claude-mesh service</code>.</div>'; return; }

  const pend = approvals.length ? '<section class="grp"><h2>waiting for your approval</h2><table>' +
    '<tr><th>from</th><th>to</th><th>request</th><th></th></tr>' +
    approvals.map(a => '<tr><td>'+esc(a.from)+'</td><td>'+esc(a.to)+'</td><td class="cwd">'+esc(a.preview)+'</td>' +
      '<td><a href="approve?id='+encodeURIComponent(a.id)+'">review</a></td></tr>').join('') +
    '</table></section>' : '';
  out.innerHTML = pend + Object.keys(groups).sort().map(g => {
    const rows = groups[g]
      .sort((a,b)=> (b.named-a.named) || (b.seen-a.seen))
      .map(p => {
        const age = Date.now() - p.seen;
        const stale = age > 60000;
        const st = stale ? 'stale' : /^[a-z-]{1,20}$/.test(p.status||'') ? p.status : 'idle';
        const behind = p.version && newest && p.version !== newest;
        return '<tr>' +
          '<td class="'+(p.named?'named':'')+'">'+esc(p.name)+'</td>' +
          '<td><span class="pill '+st+'">'+(stale?'stale':esc(p.status||'—'))+'</span></td>' +
          '<td class="'+(behind?'old':'cur')+'">'+esc(p.version||'—')+(behind?' ↑':'')+'</td>' +
          '<td class="cwd">'+esc(p.cwd||'—')+'</td>' +
          '<td class="dim">'+ago(age)+'</td></tr>';
      }).join('');
    return '<section class="grp"><h2>'+esc(g)+'</h2><table>' +
      '<tr><th>session</th><th>status</th><th>version</th><th>cwd</th><th>seen</th></tr>' +
      rows + '</table></section>';
  }).join('') + (docs.length ? '<section class="grp"><h2>shared docs</h2><table>' +
    '<tr><th>doc</th><th>version</th><th>title</th><th>last edit</th><th>when</th></tr>' +
    docs.map(d => '<tr><td><a href="docs/view?name='+encodeURIComponent(d.name)+'" target="_blank">'+esc(d.name)+'</a></td>' +
      '<td>v'+d.version+'</td><td>'+esc(d.title||'—')+'</td><td class="cwd">'+esc(d.updatedBy||'—')+'</td>' +
      '<td class="dim">'+ago(Date.now()-d.updatedAt)+'</td></tr>').join('') +
    '</table></section>' : '');
}
function esc(s){ return String(s).replace(/[&<>"]/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

let n = 0;
setInterval(()=>{ document.getElementById('tick').textContent = 'refreshed '+(++n?ago(0):''); }, 1e9);
load(); setInterval(load, 5000);
</script></body></html>`;
}

/**
 * Guest keys: outside colleagues limited to one agent and one doc folder.
 * Making one needs the password again, like approving: an agent that drives
 * a signed-in browser must not be able to mint itself an outside key.
 */
/** The rules / blocks fields, shared by "new key" and "edit rules". */
function guestRuleFields(g = {}, fresh = false) {
  const { PRESETS } = require('./guests.js');
  const on = (p) => fresh ? p === 'binary' : (g.presets || []).includes(p);
  return `
  <label>rules your agent must follow with this guest</label>
  <textarea name="rules" rows="5" placeholder="e.g.\nNever share register numbers, register maps or Modbus addresses.\nNever send firmware files, builds or download links.\nNo customer names, serials or site data.\nOnly discuss US (EG4) models.">${escHtml(g.rules || '')}</textarea>
  <p class="dim">Shown to your agent with every message from this guest. The agent follows it, but it is an instruction, not a filter - use the blocks below for anything that must never leave.</p>
  <label>the registry refuses to send this guest anything containing</label>
  ${Object.entries(PRESETS).map(([k, p]) => `<div class="chk"><input type="checkbox" name="preset_${k}" id="p_${k}_${escHtml(g.id || 'new')}"${on(k) ? ' checked' : ''}>
    <label class="inl" for="p_${k}_${escHtml(g.id || 'new')}">${escHtml(p.label)}</label></div>`).join('')}
  <textarea name="block" rows="3" placeholder="one per line - a word or phrase, or /regex/&#10;bootloader&#10;/fw[_-]?v\d/">${escHtml((g.block || []).join('\n'))}</textarea>
  <p class="dim">Hard blocks, applied by the registry to every message and doc edit going to this guest. The sending
  agent gets a refusal telling it not to share that. They can be wrong both ways (e.g. "reg 2" in a harmless
  sentence is refused), so the agent rephrases.</p>`;
}

function guestsPage({ list = [], user, error = '', done = '', made = null, form = {}, targets = { sessions: [], roles: [] }, cf = {} }) {
  const url = process.env.MESH_GUEST_URL || 'https://<your guest URL - set MESH_GUEST_URL>';
  const day = (t) => t ? new Date(t).toISOString().slice(0, 10) : '—';
  const cfArgs = cf.id && cf.secret ? ` \\\n    --cf-access-id ${cf.id} --cf-access-secret ${cf.secret}` : '';
  const install = made ? `curl -fsSL https://raw.githubusercontent.com/Monitor-My-Solar/claude-mesh/main/install.sh \\
  | bash -s -- --registry ${url} --token ${made.key}${cfArgs}` : '';
  const steps = made ? `Hi - here is your access to our Claude agent mesh. You do NOT need to run a registry
or any server: your machine connects to ours, and a small background relay delivers
answers into your Claude Code sessions.

1. Needs: Node 18+, git, Claude Code (macOS or Linux).
2. Install and connect (this key is personal - don't share it or commit it):

${install}

${cfArgs ? '' : `   (If we gave you Cloudflare Access credentials, add:
     --cf-access-id <id> --cf-access-secret <secret>)

`}3. Open a new Claude Code session. It is told who it can talk to:
   ${made.guest.target}. Just ask it, e.g.
   "ask ${made.guest.target} on the mesh how X works".
   Or from a shell:  claude-mesh ask --to ${made.guest.target} --body "<question>"
4. Shared notes: docs under ${made.guest.docs}/ (claude-mesh doc put ${made.guest.docs}/plan --file plan.md).
5. Check it: claude-mesh status

The key expires ${day(made.guest.expires)}.` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Guest keys</title><style>${SHELL_CSS}
  .wrap{max-width:900px;margin:0 auto;padding:24px 16px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:22px;margin-top:14px}
  h1{font-size:16px;margin:0 0 6px} h2{font-size:14px;margin:0 0 8px} .dim{color:var(--dim);font-size:12px}
  table{width:100%;border-collapse:collapse;font-size:13px} th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
  th{font-size:11px;text-transform:uppercase;color:var(--dim)}
  label{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:12px 0 4px}
  textarea{width:100%;max-width:560px;padding:8px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px;font:inherit}
  .chk{display:flex;gap:8px;align-items:center;margin:4px 0} .chk input{width:auto} label.inl{display:inline;text-transform:none;letter-spacing:0;font-size:13px;color:var(--fg);margin:0}
  details{margin-top:6px} summary{cursor:pointer;color:var(--acc);font-size:12px}
  input,select{width:100%;max-width:560px;padding:8px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px;font:inherit}
  button{padding:8px 16px;border:0;border-radius:6px;font:inherit;font-weight:600;cursor:pointer;background:var(--acc);color:#04121f;margin-top:14px}
  .rev{background:transparent;color:var(--bad);border:1px solid var(--bad);padding:3px 10px;margin:0}
  pre{white-space:pre-wrap;word-break:break-all;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:12px;font-size:12.5px}
  .err{color:var(--bad);font-size:13px;margin-top:12px} .ok{color:var(--ok)} .warn{color:var(--warn)} a{color:var(--acc)}
</style></head><body><div class="wrap">
<a class="dim" href=".">&larr; office</a>
<div class="card">
  <h1>Guest keys</h1>
  <p class="dim">For people outside this network. A guest can message one agent (a role, or one session),
  reply to anyone who messages them, and read/write shared docs in one folder - nothing else: no roster,
  no other docs, no dashboard, no approvals. Your agents see their messages marked EXTERNAL GUEST and will
  not make changes for them unasked. Guests connect through the guest listener (${escHtml(url)}).</p>
  ${done ? `<p class="ok">${escHtml(done)}</p>` : ''}
</div>
${made ? `<div class="card"><h2 class="ok">Key made for ${escHtml(made.guest.label)} - copy it now, it is not shown again</h2>
  <pre>${escHtml(made.key)}</pre>
  <h2>Send them this</h2><pre>${escHtml(steps)}</pre>
  <p class="dim">Send the key privately (not in a shared channel). Revoke it below at any time.</p></div>` : ''}
<div class="card"><h2>Existing keys</h2>
${list.length ? `<table><tr><th>guest</th><th>may message</th><th>docs</th><th>expires</th><th>last seen</th><th></th></tr>
${list.map((g) => `<tr><td>${escHtml(g.label)} <span class="dim">(${escHtml(g.id)}${g.createdBy ? `, made by ${escHtml(g.createdBy)}` : ''})</span></td><td>${escHtml(g.target)}</td>
  <td>${escHtml(g.docs)}/</td><td>${day(g.expires)}</td><td class="dim">${g.lastSeen ? day(g.lastSeen) : 'never'}</td>
  <td>${g.active ? `<form method="POST" action="guests" style="margin:0"><input type="hidden" name="action" value="revoke">
  <input type="hidden" name="id" value="${escHtml(g.id)}"><button class="rev">revoke</button></form>`
  : `<span class="warn">${g.revoked ? 'revoked' : 'expired'}</span>`}</td></tr>
  ${g.active ? `<tr><td colspan="6"><details><summary>rules &amp; blocks for ${escHtml(g.label)} (${(g.presets || []).length + (g.block || []).length} block(s)${g.rules ? ', has rules' : ''})</summary>
  <form method="POST" action="guests"><input type="hidden" name="action" value="rules"><input type="hidden" name="id" value="${escHtml(g.id)}">
  ${guestRuleFields(g)}
  <label>your password - required to change rules</label><input name="password" type="password" autocomplete="current-password">
  <div><button>Save rules</button></div></form></details></td></tr>` : ''}`).join('')}</table>`
  : '<p class="dim">None yet.</p>'}
</div>
<div class="card"><h2>New guest key</h2>
<form method="POST" action="guests">
  <input type="hidden" name="action" value="create">
  <label for="l">their name</label><input id="l" name="label" required value="${escHtml(form.label || '')}" placeholder="Alex (field support)">
  <label for="t">may message</label>
  <select id="t" name="target" required>
    <option value="">- pick the agent they may talk to -</option>
    <optgroup label="one session (recommended: start a session for them and /rename it first)">
    ${targets.sessions.map((s) => `<option value="${escHtml(s.addr)}"${form.target === s.addr ? ' selected' : ''}>${escHtml(s.addr)}${s.named ? '' : ' (unnamed)'}${s.role ? ` - role ${escHtml(s.role)}` : ''} - ${escHtml(s.cwd)}</option>`).join('')}
    </optgroup>
    <optgroup label="a role (whichever session holds it at the time)">
    ${targets.roles.map((r) => `<option value="${escHtml(r.role)}"${form.target === r.role ? ' selected' : ''}>${escHtml(r.role)} - ${r.holders} session(s) now${r.owns ? ` - ${escHtml(r.owns.slice(0, 60))}` : ''}</option>`).join('')}
    </optgroup>
  </select>
  <p class="dim">A session key is pinned to that exact name: if the session ends, open a new one and /rename it
  to the same name. Unnamed sessions (zak-3f style) change name, so name it first.</p>
  <label for="d">doc folder</label><input id="d" name="docs" value="${escHtml(form.docs || '')}" placeholder="partner">
  ${guestRuleFields(form.label ? { rules: form.rules, block: String(form.block || '').split('\n'), presets: Object.keys(form).filter((k) => k.startsWith('preset_')).map((k) => k.slice(7)) } : {}, !form.label)}
  <label for="ci">Cloudflare Access client ID (optional)</label><input id="ci" name="cfId" autocomplete="off" placeholder="xxxxxxxx.access">
  <label for="cs">Cloudflare Access client secret (optional)</label><input id="cs" name="cfSecret" type="password" autocomplete="off">
  <p class="dim">The service token from Zero Trust, if the guest URL is behind Access. Only written into the setup
  message shown once below - not stored by the mesh.</p>
  <label for="x">valid for (days)</label><input id="x" name="days" value="${escHtml(form.days || '90')}">
  <label for="p">your password (${escHtml(user)}) - required</label><input id="p" name="password" type="password" autocomplete="current-password">
  <div><button>Make key</button></div>
  ${error ? `<div class="err">${escHtml(error)}</div>` : ''}
</form></div>
</div></body></html>`;
}

module.exports = { page, loginPage, approvePage, guestsPage, boardPage, teamsPage, feedsPage, phonesPage, machinesPage, pinPage };
