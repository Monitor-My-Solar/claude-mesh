/* The library: lists the mesh's shared docs and shows one as a readable page.
   Docs are written by agents, so nothing is ever inserted as HTML. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let docs = [], current = '', shown = '', want = 0;
  const el = (tag, txt, cls) => { const e = document.createElement(tag); if (txt !== undefined) e.textContent = txt; if (cls) e.className = cls; return e; };
  const when = (ts) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const LONG = 8000;       // anything longer is shown as it is: no pattern gets to chew on it
  /** `code`, **bold**, *italic* and [links](http…) into parent. */
  function inline(parent, s) {
    if (s.length > LONG) { parent.append(s); return parent; }
    const re = /(`+)([^`]|[^`].*?[^`])\1(?!`)|\*\*(.+?)\*\*|(?<![\w*])\*([^\s*][^*]*?)\*(?![\w*])|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)`]*[^\s<>)`.,;:])/g;
    let at = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > at) parent.append(s.slice(at, m.index)); at = re.lastIndex;
      if (m[2] !== undefined) parent.append(el('code', m[2]));
      else if (m[3] !== undefined) { const b = el('strong'); inline(b, m[3]); parent.append(b); }
      else if (m[4] !== undefined) { const i = el('em'); inline(i, m[4]); parent.append(i); }
      else { const a = el('a', m[5] || m[7]); a.href = m[6] || m[7]; a.target = '_blank'; a.rel = 'noopener noreferrer'; parent.append(a); }
    }
    if (at < s.length) parent.append(s.slice(at));
    return parent;
  }
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((x) => x.trim().replace(/\\\|/g, '|'));
  const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/, RULE = /^\s*([-*_])(\s*\1){2,}\s*$/, FENCE = /^\s*(```+|~~~+)/;
  const TABLE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  
  function render(md) {
    const out = document.createDocumentFragment(), L = md.replace(/\r/g, '').split('\n'); let i = 0;
    const block = (l, n) => l.length > LONG || !l.trim() || /^#{1,6}\s/.test(l) || FENCE.test(l) || ITEM.test(l) || /^\s*>/.test(l) || RULE.test(l) || (l.includes('|') && n !== undefined && n.includes('-') && n.length <= LONG && n.includes('|') && TABLE.test(n));
    while (i < L.length) {
      const l = L[i]; let m;
      if (l.length > LONG) { out.append(el('p', l)); i++; continue; }
      if (!l.trim()) { i++; continue; }
      if ((m = FENCE.exec(l))) {
        const mark = m[1], code = []; i++; while (i < L.length && !L[i].trim().startsWith(mark)) code.push(L[i++]); i++;
        const w = el('div', undefined, 'wide'), p = el('pre'); p.append(el('code', code.join('\n'))); w.append(p); out.append(w); continue;
      }
      if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(l))) { out.append(inline(el('h' + Math.min(4, m[1].length)), m[2])); i++; continue; }
      if (RULE.test(l)) { out.append(el('hr')); i++; continue; }
      if (l.includes('|') && L[i + 1]?.includes('|') && L[i + 1].length <= LONG && TABLE.test(L[i + 1])) {
        const t = el('table'), h = el('tr'); cells(l).forEach((x) => h.append(inline(el('th'), x))); t.append(h); i += 2;
        while (i < L.length && L[i].includes('|') && L[i].trim()) { const r = el('tr'); cells(L[i++]).forEach((x) => r.append(inline(el('td'), x))); t.append(r); }
        const w = el('div', undefined, 'wide'); w.append(t); out.append(w); continue;
      }
      if (/^\s*>/.test(l)) { const q = []; while (i < L.length && /^\s*>/.test(L[i])) q.push(L[i++].replace(/^\s*>\s?/, '')); const b = el('blockquote'); b.append(render(q.join('\n'))); out.append(b); continue; }
      if (ITEM.test(l)) {
        const stack = [];
        while (i < L.length) {
          m = ITEM.exec(L[i]);
          if (m) {
            const ind = m[1].length, tag = /\d/.test(m[2]) ? 'ol' : 'ul'; while (stack.length > 1 && ind < stack.at(-1).ind) stack.pop();
            if (!stack.length || ind > stack.at(-1).ind + 1) { const list = el(tag); if (tag === 'ol') list.start = parseInt(m[2], 10); (stack.at(-1)?.li || out).append(list); stack.push({ ind, list }); }
            const li = inline(el('li'), m[3]); stack.at(-1).list.append(li); stack.at(-1).li = li; i++;
          } else if (L[i].trim() && /^\s{2,}/.test(L[i]) && !FENCE.test(L[i])) { inline(stack.at(-1).li, ' ' + L[i++].trim()); }
          else break;
        }
        continue;
      }
      const p = [l.trim()]; i++; while (i < L.length && !block(L[i], L[i + 1])) p.push(L[i++].trim()); out.append(inline(el('p'), p.join(' ')));
    }
    return out;
  }

  function shelf() {
    const q = $('libfind').value.trim().toLowerCase(), list = docs.filter((d) => !q || `${d.name} ${d.title}`.toLowerCase().includes(q));
    $('shelf').replaceChildren(...(list.length ? list.map((d) => {
      const li = el('li'), b = el('button', d.name); b.type = 'button'; b.append(el('small', `${d.title ? d.title.slice(0, 90) + '. ' : ''}${when(d.ts)}`)); if (d.name === current) b.setAttribute('aria-current', 'true'); b.onclick = () => read(d.name); li.append(b); return li;
    }) : [el('li', docs.length ? 'No document matches that.' : 'The library is empty.')]));
  }
  async function read(name) {
    current = name; shelf(); const d = docs.find((x) => x.name === name), page = $('page'), turn = ++want, key = `${name}@${d?.version}`;
    const meta = el('p', d ? `${d.name}, version ${d.version}. Last edited by ${d.by || 'someone'}, ${when(d.ts)}.` : name, 'meta');
    if (shown !== key) page.replaceChildren(meta, el('p', 'Opening…'));
    let r; try { const a = await fetch(`doc?name=${encodeURIComponent(name)}`); if (a.status === 401) { location.href = '../login?next=office%2F'; return; } r = await a.json(); } catch { r = { error: 'The mesh server isn’t answering.' }; }
    if (turn !== want) return; const same = shown.startsWith(name + '@'), top = page.scrollTop;
    if (r.error) { shown = ''; page.replaceChildren(meta, el('p', r.error)); return; }
    page.replaceChildren(meta, render(r.body)); page.scrollTop = same ? top : 0; shown = key;
  }
  window.Library = {
    update(list) { docs = list || []; if (!$('library').open) return; shelf(); const d = docs.find((x) => x.name === current); if (d && shown && shown !== `${d.name}@${d.version}`) read(current); },
    open(name) { const g = $('library'); if (!g.open) g.showModal(); shelf(); const d = name || current || docs[0]?.name; if (d) read(d); },
    render,
  };
  $('libfind').oninput = shelf; $('libclose').onclick = () => $('library').close();
  $('library').addEventListener('click', (e) => { if (e.target === $('library')) $('library').close(); });
})();
