/* A chat window: read what an agent has been doing, answer its question, write to it. */
window.Chat = (function () {
  const $ = (id) => document.getElementById(id), EVERY = 4000;
  let who = null, items = [], cursor = 0, known, timer = null, shown = '', turn = 0;
  const el = (t, text, cls) => { const e = document.createElement(t); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const button = (text, fn, cls) => { const b = el('button', text, cls); b.type = 'button'; b.onclick = fn; return b; };
  const clock = (ts) => { const d = new Date(ts), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`; };
  async function call(op, d) {
    try {
      const r = await fetch(`chat/${op}`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Mesh-Office': '1' }, body: JSON.stringify(d) }), b = await r.json().catch(() => ({}));
      if (r.status === 401) location.href = '../login?next=office%2F';
      return { ...b, code: r.status, ...(r.ok || b.error ? {} : { error: 'The mesh server did not answer.' }) };
    } catch { return { code: 0, error: 'The mesh server did not answer.' }; }
  }
  const note = (text, bad) => { $('chatnote').textContent = text || ''; $('chatnote').hidden = !text; $('chatnote').className = bad ? 'bad' : ''; };

  function line(m) {
    const d = el('div', undefined, `say ${m.who}`);
    if (m.who === 'tool') { d.append(el('b', m.tool), ` ${m.text}`); return d; }
    d.append(el('small', `${m.who === 'you' ? 'You' : m.who === 'agent' ? $('chattitle').textContent : m.from}${m.ts ? `, ${clock(m.ts)}` : ''}`), el('p', m.text + (m.cut ? '\n(cut short here: the rest is at the terminal)' : '')));
    return d;
  }
  function draw(stick) {
    const box = $('chatlog'), foot = box.scrollHeight - box.scrollTop;
    box.replaceChildren(...(cursor > 0 ? [button('Show earlier', earlier)] : []), ...(items.length ? items.map(line) : [el('p', 'Nothing said here yet.')]));
    box.scrollTop = stick ? box.scrollHeight : box.scrollHeight - foot;
  }
  const same = (a, b) => a.ts === b.ts && a.who === b.who && a.text === b.text;
  function add(page) {
    const last = items.at(-1); let at = -1; if (last) for (let i = page.items.length - 1; i >= 0; i--) if (same(page.items[i], last)) { at = i; break; }
    if (at >= 0) items = [...items, ...page.items.slice(at + 1)]; else { items = page.items; cursor = page.before; }     // too much went by: start from here
  }

  /** One open question. Rebuilt only when it changes, so nothing being typed is lost. */
  function ask(p) {
    const f = el('form', undefined, 'ask'), msg = el('p', '', 'bad'); msg.hidden = true; msg.setAttribute('role', 'alert');
    const send = async (d) => {
      f.querySelectorAll('button').forEach((b) => { b.disabled = true; }); const r = await call('answer', { id: p.id, ...d });
      if (r.code === 423) return lock(); if (r.error) { msg.textContent = r.error; msg.hidden = false; f.querySelectorAll('button').forEach((b) => { b.disabled = false; }); return; }
      f.replaceChildren(el('p', 'Sent. The agent carries on in a moment.')); setTimeout(tick, 1200);
    };
    if (p.answered) { f.append(el('p', 'Sent. Waiting for the agent to pick it up.')); return f; }
    if (p.kind === 'question') {
      const qs = p.input.questions.map((q, i) => {
        const s = el('fieldset'), boxes = (q.options || []).map((o) => { const l = el('label'), c = el('input'); c.type = q.multiSelect ? 'checkbox' : 'radio'; c.name = `q${i}`; const t = el('span', o.label); if (o.description && o.description !== o.label) t.append(el('small', o.description)); l.append(c, t); s.append(l); return c; });
        s.prepend(el('legend', q.question)); const other = el('input'); other.placeholder = q.multiSelect ? 'Something else as well' : 'Or type your own answer'; other.setAttribute('aria-label', other.placeholder); other.maxLength = 2000; s.append(other);
        if (!q.multiSelect) { other.oninput = () => { if (other.value) boxes.forEach((b) => { b.checked = false; }); }; boxes.forEach((b) => { b.onchange = () => { other.value = ''; }; }); }
        f.append(s); return () => ({ pick: boxes.flatMap((b, n) => (b.checked ? [n] : [])), other: other.value.trim() });
      });
      f.append(msg, el('button', 'Send answer', 'go')); f.onsubmit = (e) => { e.preventDefault(); send({ decision: 'answer', picks: qs.map((q) => q()) }); };
      return f;
    }
    f.append(el('h3', p.kind === 'look' ? `Wants to use ${p.tool}` : `Allow ${p.tool}?`));
    if (p.input?.description) f.append(el('p', p.input.description));
    f.append(el('pre', p.input?.command || p.input?.plan || p.input?.cut || Object.entries(p.input || {}).filter(([k]) => k !== 'description').map(([k, v]) => `${k}:\n${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`).join('\n\n')));
    // Anything else the command carries (a longer timeout, no sandbox) is part of what is being allowed.
    const more = p.input?.command ? Object.entries(p.input).filter(([k]) => !['command', 'description'].includes(k)) : []; if (more.length) f.append(el('p', more.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')));
    if (p.kind === 'look') { f.append(el('p', 'This one has to be answered at its terminal.')); return f; }
    const why = el('input'), pw = el('input'); why.placeholder = 'If denying: what should it do instead?'; why.setAttribute('aria-label', why.placeholder); why.maxLength = 1000; pw.type = 'password'; pw.autocomplete = 'current-password'; pw.placeholder = 'Your password, to allow it'; pw.setAttribute('aria-label', pw.placeholder);
    const row = el('div', undefined, 'row'); row.append(el('button', 'Allow once', 'go'), button('Deny', () => send({ decision: 'deny', note: why.value })));
    f.append(why, pw, msg, row); f.onsubmit = (e) => { e.preventDefault(); if (!pw.value) { pw.focus(); return; } const password = pw.value; pw.value = ''; send({ decision: 'allow', password }); };
    return f;
  }
  function asks(r) {
    const key = JSON.stringify((r.prompts || []).map((p) => [p.id, p.answered])) + (r.status === 'waiting'); if (key === shown) return; shown = key;
    const box = $('chatask'); box.replaceChildren(...(r.prompts || []).map(ask));
    if (!r.prompts?.length && r.status === 'waiting') box.append(el('p', 'It is waiting for an answer that can only be given at its terminal.'));
    box.hidden = !box.childNodes.length;
  }

  function lock() { stop(); $('chatmain').hidden = true; $('chatlock').hidden = false; $('chatpw').value = ''; $('chatpw').focus(); }
  const stop = () => { clearTimeout(timer); timer = null; };
  async function tick(first) {
    stop(); if (!who) return; const me = who, mine = ++turn, r = await call('open', { who: me, known }); if (who !== me || mine !== turn) return;
    if (r.code === 423) return lock();
    if (r.error) note(r.error, true);
    else {
      note(''); $('chatlock').hidden = true; $('chatmain').hidden = false; asks(r); const box = $('chatlog'), stick = first === true || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      if (!r.same) { known = r.size; add(r); draw(stick); }
    }
    if ($('chat').open) timer = setTimeout(tick, document.hidden ? EVERY * 4 : EVERY);
  }
  async function earlier() { const me = who, r = await call('open', { who: me, before: cursor }); if (who !== me) return; if (r.code === 423) return lock(); if (r.error) return note(r.error, true); items = [...r.items, ...items]; cursor = r.before; draw(false); }
  function open(addr) {
    who = addr; items = []; cursor = 0; known = undefined; shown = ''; note(''); $('chattitle').textContent = addr.split('/').slice(1).join('/'); $('chatlog').replaceChildren(el('p', 'Opening the chat…')); $('chatask').replaceChildren(); $('chatask').hidden = true; $('chatlock').hidden = true; $('chatmain').hidden = false; $('chattext').value = '';
    if (!$('chat').open) $('chat').showModal(); tick(true);
  }
  $('chatclose').onclick = () => $('chat').close(); $('chat').addEventListener('close', () => { stop(); who = null; items = []; $('chatlog').replaceChildren(); $('chatask').replaceChildren(); });
  $('chatlock').onsubmit = async (e) => { e.preventDefault(); const password = $('chatpw').value; $('chatpw').value = ''; const r = await call('unlock', { password }); if (r.error) { note(r.error, true); $('chatpw').focus(); } else tick(true); };
  $('chatform').onsubmit = async (e) => {
    e.preventDefault(); const t = $('chattext'), text = t.value.trim(); if (!text) return; const b = $('chatsend'); b.disabled = true; const r = await call('say', { who, text }); b.disabled = false;
    if (r.code === 423) return lock(); if (r.error) return note(`Not sent: ${r.error}`, true); t.value = ''; note('Sent. A busy agent reads it at its next step.'); setTimeout(() => tick(true), 1500);
  };
  $('chattext').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chatform').requestSubmit(); } });
  return { open };
}());
