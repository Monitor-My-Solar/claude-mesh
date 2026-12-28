'use strict';
/**
 * transcript.js — read the end of a live session's own chat file, on its machine.
 *
 * Only for a session this machine sees running, found by its id: nobody can
 * ask for a path. Only what was said and which tools ran is passed on. What
 * the agent was thinking, tool output and Claude Code's own records are not.
 * Files here reach 180 MB, so a page is read backwards from a byte offset.
 */
const fs = require('fs');
const path = require('path');
const { SESSIONS } = require('./discover.js');
const { HOME: CODEX } = require('./agents/codex.js');

const CHUNK = 256 * 1024, MAX_READ = 6 * 1024 * 1024, ITEMS = 30, MAX_TEXT = 12_000, MAX_PAGE = 150_000;
const found = new Map();        // session id -> path

function fileOf(id, kind) {
  if (!/^[0-9a-zA-Z-]{8,80}$/.test(String(id))) return '';
  const had = found.get(id); if (had && fs.existsSync(had)) return had;
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  let hit = '';
  if (kind === 'codex') {
    const root = path.join(CODEX, 'sessions');
    walk: for (const y of ls(root).sort().reverse()) for (const m of ls(path.join(root, y)).sort().reverse()) for (const d of ls(path.join(root, y, m)).sort().reverse()) {
      const f = ls(path.join(root, y, m, d)).find((x) => x.endsWith(`-${id}.jsonl`));
      if (f) { hit = path.join(root, y, m, d, f); break walk; }
    }
  } else {
    const root = path.join(path.dirname(SESSIONS), 'projects');
    for (const d of ls(root)) { const f = path.join(root, d, `${id}.jsonl`); if (fs.existsSync(f)) { hit = f; break; } }
  }
  if (hit) found.set(id, hit);
  return hit;
}

const brief = (i) => { const v = i && typeof i === 'object' ? i.description || i.command || i.file_path || i.pattern || i.url || i.query || i.prompt || i.questions?.map((q) => q.question).join(' ') || '' : i; return String(v || '').replace(/\s+/g, ' ').slice(0, 300); };
const parts = (c, type) => (typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map((x) => (x.type === type || x.type === 'text' ? x.text : /image/.test(x.type) ? '[image]' : '')).filter(Boolean).join('\n'));

/** What a person or another agent said to this one: {who, text}, or null for Claude Code's own notes. */
function said(raw, meta) {
  let t = raw.replace(/<system-reminder[^>]*>[\s\S]*?<\/system-reminder[^>]*>/g, '').trim();
  // A mesh message to an idle chat sits inside a note of Claude Code's own; someone quoting one does not count.
  const x = (meta || t.startsWith('<cross-session-message')) && t.match(/<cross-session-message[^>]*>\n?([\s\S]*?)<\/cross-session-message>/);
  if (meta && !x) return null;
  if (x) {
    const cut = x[1].indexOf('\n\n'), head = x[1].slice(0, cut < 0 ? undefined : cut), body = cut < 0 ? x[1] : x[1].slice(cut + 2);
    if (head.trimStart().startsWith('FROM YOUR USER:')) return { who: 'you', text: body.trim() };
    return { who: 'mesh', from: (head.match(/^FROM: (.*)$/m)?.[1] || 'another agent').slice(0, 120), text: body.trim() };
  }
  if (/^FROM YOUR USER:/.test(t)) return { who: 'you', text: t.slice(t.indexOf('\n\n') + 2).trim() };      // Codex gets it bare
  if (/^FROM: .*\nINTENT: /.test(t)) return { who: 'mesh', from: t.match(/^FROM: (.*)$/m)[1].slice(0, 120), text: t.slice(t.indexOf('\n\n') + 2).trim() };
  if (!t || /^<(task-notification|command-|local-command|environment_context|user_instructions|bash-|agent-message)/.test(t) || /^# AGENTS\.md/.test(t)) return null;
  return { who: 'you', text: t };
}

function items(d) {
  const ts = Date.parse(d.timestamp) || 0, m = d.message, p = d.payload;
  // Typed or sent while the agent was busy.
  if (d.type === 'attachment' && d.attachment?.type === 'queued_command' && !d.isSidechain) { const s = said(parts(d.attachment.prompt, 'text'), !!d.attachment.isMeta); return s ? [{ ...s, ts }] : []; }
  if (d.type === 'user' && !d.isSidechain && m) { const s = said(parts(m.content, 'text'), !!d.isMeta); return s ? [{ ...s, ts }] : []; }
  if (d.type === 'assistant' && !d.isSidechain && Array.isArray(m?.content))
    return m.content.map((c) => (c.type === 'text' && c.text.trim() ? { who: 'agent', text: c.text, ts } : c.type === 'tool_use' ? { who: 'tool', tool: String(c.name).slice(0, 80), text: brief(c.input), ts } : null)).filter(Boolean);
  if (d.type === 'response_item' && p?.type === 'message') {
    if (p.role === 'assistant') { const t = parts(p.content, 'output_text').trim(); return t ? [{ who: 'agent', text: t, ts }] : []; }
    if (p.role === 'user') { const s = said(parts(p.content, 'input_text')); return s ? [{ ...s, ts }] : []; }
  }
  if (d.type === 'response_item' && /^(custom_tool_call|function_call)$/.test(p?.type)) return [{ who: 'tool', tool: String(p.name).slice(0, 80), text: brief(p.input || p.arguments), ts }];
  return [];
}

/** One page, oldest first. `before`: the cursor a page gave, for the one above it. `known`: a size already shown. */
function page({ id, kind }, { before, known } = {}) {
  const file = fileOf(id, kind);
  if (!file) return { items: [], before: 0, size: 0, none: true };
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, end = Number.isInteger(before) && before >= 0 ? Math.min(before, size) : size;
    if (before === undefined && known === size) return { same: true, size };
    let start = end, buf = Buffer.alloc(0), out = [], cursor = end;
    while (start > 0 && out.length < ITEMS && end - start < MAX_READ) {
      const n = Math.min(CHUNK, start), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, start - n); start -= n; buf = Buffer.concat([b, buf]);
      // Whole lines only: what comes before the first newline belongs to the next read.
      const nl = start === 0 ? -1 : buf.indexOf(10); if (start > 0 && nl < 0) { cursor = start; continue; }
      const got = [];
      for (let i = nl + 1; i < buf.length;) {
        const e = buf.indexOf(10, i), stop = e < 0 ? buf.length : e, at = start + i;
        try { const line = items(JSON.parse(buf.toString('utf8', i, stop))); if (line.length) got.push({ at, line }); } catch {}
        i = stop + 1;
      }
      out = [...got, ...out]; cursor = start + nl + 1; buf = buf.subarray(0, nl + 1);
    }
    for (const o of out) o.line = o.line.map((x) => (x.text.length > MAX_TEXT ? { ...x, text: x.text.slice(0, MAX_TEXT), cut: true } : x));
    // Too much for one page: stop at a line, and the page above starts from there.
    let total = 0, from = out.length;
    while (from > 0) { total += out[from - 1].line.reduce((n, x) => n + x.text.length + 100, 0); if (total > MAX_PAGE && from < out.length) break; from--; }
    return { items: out.slice(from).flatMap((o) => o.line), before: from ? out[from].at : cursor, size };
  } finally { fs.closeSync(fd); }
}

module.exports = { page, said, fileOf };
