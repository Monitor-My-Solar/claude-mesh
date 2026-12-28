'use strict';
/**
 * qr.js — a QR code small enough to need no library: bytes only, correction
 * level L, up to 106 characters (versions 1 to 5, which are all one block).
 */
const DATA = [0, 19, 34, 55, 80, 108], CHECK = [0, 7, 10, 15, 20, 26];        // codewords per version
const EXP = [], LOG = []; for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
const MASKS = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3), (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2];

/** Rows of 0 and 1 (1 is dark), without the white border it needs around it. */
function matrix(text) {
  const bytes = [...Buffer.from(text)], v = DATA.findIndex((n, i) => i && bytes.length + 2 <= n); if (v < 1) throw new Error('too long for a QR code');
  const n = 17 + 4 * v, bits = []; const put = (x, len) => { for (let i = len - 1; i >= 0; i--) bits.push((x >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, DATA[v] * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let p = 0; data.length < DATA[v]; p ^= 1) data.push(p ? 0x11 : 0xec);
  let gen = [1]; for (let i = 0; i < CHECK[v]; i++) { const g = [...gen, 0]; gen.forEach((x, j) => { g[j + 1] ^= mul(x, EXP[i]); }); gen = g; }
  const rem = [...data, ...Array(CHECK[v]).fill(0)]; for (let i = 0; i < data.length; i++) { const f = rem[i]; gen.forEach((g, j) => { rem[i + j] ^= mul(g, f); }); }
  const stream = [...data, ...rem.slice(data.length)].flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1));

  const m = Array.from({ length: n }, () => Array(n).fill(0)), fixed = Array.from({ length: n }, () => Array(n).fill(false));
  const set = (r, c, x) => { if (r >= 0 && c >= 0 && r < n && c < n) { m[r][c] = x ? 1 : 0; fixed[r][c] = true; } };
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(r + y, c + x, d !== 2 && d !== 4); }
  if (v > 1) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(n - 7 + y, n - 7 + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  const format = (mask) => {
    const d = 8 | mask; let e = d << 10; for (let i = 14; i >= 10; i--) if (e & (1 << i)) e ^= 0x537 << (i - 10); const f = ((d << 10) | e) ^ 0x5412, b = (i) => (f >> i) & 1;
    for (let i = 0; i <= 5; i++) set(i, 8, b(i)); set(7, 8, b(6)); set(8, 8, b(7)); set(8, 7, b(8)); for (let i = 9; i < 15; i++) set(8, 14 - i, b(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, b(i)); for (let i = 8; i < 15; i++) set(n - 15 + i, 8, b(i)); set(n - 8, 8, 1);
  };
  format(0);
  let at = 0; for (let right = n - 1; right > 0; right -= 2) { if (right === 6) right = 5; for (let k = 0; k < n; k++) for (const c of [right, right - 1]) { const up = ((right + 1) & 2) === 0, r = up ? n - 1 - k : k; if (!fixed[r][c]) m[r][c] = stream[at++] || 0; } }
  // The mask that leaves the fewest patterns a camera could trip over.
  const score = (q) => {
    let s = 0; const lines = [...q, ...q.map((_, i) => q.map((r) => r[i]))];
    for (const l of lines) { const t = l.join(''); for (const run of t.match(/0{5,}|1{5,}/g) || []) s += run.length - 2; for (let i = 0; i + 11 <= n; i++) if (['10111010000', '00001011101'].includes(t.slice(i, i + 11))) s += 40; }
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (q[r][c] === q[r][c + 1] && q[r][c] === q[r + 1][c] && q[r][c] === q[r + 1][c + 1]) s += 3;
    return s + 10 * Math.floor(Math.abs((q.flat().reduce((a, b) => a + b, 0) * 20) / (n * n) - 10));
  };
  let best = null; for (let k = 0; k < 8; k++) { format(k); const q = m.map((row, r) => row.map((x, c) => (fixed[r][c] ? x : x ^ (MASKS[k](r, c) === 0 ? 1 : 0)))), s = score(q); if (!best || s < best.s) best = { s, q }; }
  return best.q;
}
const framed = (text) => { const q = matrix(text), w = q.length + 8, blank = () => Array(w).fill(0); return [...Array.from({ length: 4 }, blank), ...q.map((r) => [0, 0, 0, 0, ...r, 0, 0, 0, 0]), ...Array.from({ length: 4 }, blank)]; };
/**
 * For a terminal, always black on white whatever its colours are. Many leave a
 * gap between lines, and only a cell's background reaches into it. So with room
 * to spare every module is plain background; otherwise two rows share a line,
 * and the characters are used only where the two differ.
 */
function terminal(text, { rows = 0, columns = 0 } = {}) {
  const q = framed(text), paint = (fg, bg) => `\x1b[38;5;${fg ? 16 : 231};48;5;${bg ? 16 : 231}m`, out = [];
  if (rows >= q.length + 6 && columns >= q.length * 2) return q.map((r) => `${r.map((x) => `${paint(x, x)}  `).join('')}\x1b[0m`).join('\n');
  for (let r = 0; r < q.length; r += 2) out.push(`${q[r].map((x, c) => { const low = q[r + 1]?.[c] || 0; return `${paint(low, x)}${x === low ? ' ' : '▄'}`; }).join('')}\x1b[0m`);
  return out.join('\n');
}
function svg(text) { const q = framed(text); return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${q.length} ${q.length}" width="260" height="260" role="img" aria-label="QR code to pair a phone" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="${q.flatMap((row, r) => row.flatMap((x, c) => (x ? [`M${c} ${r}h1v1h-1z`] : []))).join('')}"/></svg>`; }
module.exports = { matrix, terminal, svg };
