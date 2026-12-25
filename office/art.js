/* Everything that is drawn. No state here: each function paints what it is told. */
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;
  const INK = '#1c2433', FONT = 'Ubuntu, ui-rounded, "Segoe UI", system-ui, sans-serif';
  const PODS = ['#a8432f', '#2f6b78', '#6a4a92', '#8f5f14', '#39733f', '#963c60', '#3c5a9a', '#6f5238'];   // white text is readable on all of them
  const SCARVES = ['#2f7fd0', '#3d9a5b', '#f0b429', '#8b5cc2', '#d6426b', '#18a0a0', '#f2f2f2', '#6b7a2e'];

  function hash(v) { let h = 2166136261; for (const ch of String(v)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 16; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

  function rr(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }
  function box(c, x, y, w, h, r, fill, lw = 2.4) { rr(c, x, y, w, h, r); c.fillStyle = fill; c.fill(); if (lw) { c.lineWidth = lw; c.strokeStyle = INK; c.stroke(); } }
  function poly(c, p, fill, lw = 2.4) { c.beginPath(); for (let i = 0; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); c.closePath(); c.fillStyle = fill; c.fill(); if (lw) { c.lineJoin = 'round'; c.lineWidth = lw; c.strokeStyle = INK; c.stroke(); } }
  function disc(c, x, y, r, fill, lw = 0) { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = fill; c.fill(); if (lw) { c.lineWidth = lw; c.strokeStyle = INK; c.stroke(); } }
  function oval(c, x, y, a, b, fill) { c.beginPath(); c.ellipse(x, y, a, b, 0, 0, TAU); c.fillStyle = fill; c.fill(); }
  function line(c, pts, w, col) { c.beginPath(); for (let i = 0; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]); c.lineCap = c.lineJoin = 'round'; c.lineWidth = w; c.strokeStyle = col; c.stroke(); }
  function text(c, s, x, y, size, col, o = {}) {
    c.font = `${o.weight || 600} ${size}px ${FONT}`; c.textAlign = o.align || 'center'; c.textBaseline = 'middle';
    if (o.halo) { c.lineJoin = 'round'; c.lineWidth = o.haloW || 5; c.strokeStyle = o.halo; c.strokeText(s, x, y); }
    c.fillStyle = col; c.fillText(s, x, y);
  }
  /** A slightly smaller size if that saves splitting a word. */
  function fitSize(c, s, width, size) {
    c.font = `600 ${size}px ${FONT}`; const w = Math.max(...String(s).split(/(?<=[-_. ])/).map((p) => c.measureText(p).width));
    return w > width && w * .72 <= width ? size * width / w * .99 : size;
  }
  /** Break a name into at most `max` lines at hyphens, ending in … if it does not fit. */
  function wrap(c, s, width, size, max = 2) {
    c.font = `600 ${size}px ${FONT}`;
    const fits = (t) => c.measureText(t).width <= width, out = [];
    let cur = '';
    const parts = String(s).split(/(?<=[-_. ])/).flatMap((p) => { const o = []; while (!fits(p)) { let n = p.length - 1; while (n > 1 && !fits(p.slice(0, n))) n--; o.push(p.slice(0, n)); p = p.slice(n); } return [...o, p]; });
    for (const part of parts) {
      if (!cur || fits(cur + part)) cur += part; else { out.push(cur); cur = part; }
    }
    out.push(cur);
    const lines = out.slice(0, max);
    if (out.length > max) lines[max - 1] = lines[max - 1].replace(/[-_. ]+$/, '') + '…';
    return lines.map((l) => { if (fits(l)) return l; let t = l.replace(/…$/, ''); while (t && !fits(t + '…')) t = t.slice(0, -1); return t + '…'; });
  }

  // ------------------------------------------------------------------ furniture
  /** A pod: a rug with a low partition behind it, in the project's colour. */
  function pod(c, x, y, w, h, k, col) {
    box(c, x, y + 20 * k, w, h - 20 * k, 12 * k, '#f4f6f4', 0); c.globalAlpha = .1; box(c, x, y + 20 * k, w, h - 20 * k, 12 * k, col, 0); c.globalAlpha = 1;
    box(c, x, y, w, 46 * k, 5 * k, col, 2.6); c.fillStyle = 'rgba(28,36,51,.18)'; c.fillRect(x + 2, y + 46 * k + 1, w - 4, 5 * k);
  }
  /** A desk and its chair. (x,y) is the middle of the floor in front. open: nobody's yet. */
  function desk(c, x, y, k, col, open) {
    c.save(); c.translate(x, y); c.scale(k, k); if (open) c.globalAlpha = .45;
    oval(c, 0, 0, 54, 6, 'rgba(28,36,51,.14)');
    line(c, [-34, -14, -34, -3], 4, INK); line(c, [-45, -2, -23, -2], 4, INK); box(c, -57, -45, 9, 33, 4, col); box(c, -54, -17, 38, 7, 3, col);
    box(c, 26, -24, 22, 23, 2, '#e8e2d2', 2.2); line(c, [33, -16, 41, -16], 2, INK); line(c, [33, -8, 41, -8], 2, INK); line(c, [-3, -24, -3, -1], 4, INK);
    box(c, -10, -31, 64, 8, 2, '#c99c68'); box(c, 21, -38, 8, 8, 0, '#8a95a0', 2); box(c, 3, -67, 44, 30, 3, '#2b3648', 2.6);
    if (open) { c.globalAlpha = 1; text(c, '?', 25, -51, 20, '#fff', { weight: 700 }); }
    c.restore();
  }
  /** What a desk's monitor shows while its owner works. */
  function screen(c, x, y, k, shell, t) {
    c.save(); c.translate(x, y); c.scale(k, k); box(c, 6, -64, 38, 24, 2, shell ? '#12301f' : '#fdfbf2', 0); const n = Math.floor(t * 2.5) % 5;
    if (shell) { line(c, [11, -58, 15, -54.5, 11, -51], 2.2, '#7cf29a'); if (n % 2) line(c, [19, -50.5, 27, -50.5], 2.4, '#7cf29a'); }
    else for (let i = 0; i <= n; i++) line(c, [10, -60 + i * 4, 18 + (i * 9) % 20, -60 + i * 4], 2, i % 2 ? '#dd7d5c' : '#5b7ba3');
    c.restore();
  }
  /** A bunk bed. (x,y) is the middle of its foot; mattresses are 22 and 92 up. */
  function bunk(c, x, y, k) {
    c.save(); c.translate(x, y); c.scale(k, k); oval(c, 0, 1, 80, 7, 'rgba(10,15,35,.35)');
    for (const m of [-92, -22]) { box(c, -66, m - 9, 132, 12, 4, '#f7f7f2', 2.2); box(c, -64, m - 17, 32, 13, 5, '#fff', 2); }
    for (const p of [-75, 67]) box(c, p, -118, 8, 118, 3, '#a8794c');
    for (const m of [-92, -22]) box(c, -73, m, 146, 22, 3, '#e2c9a0');
    for (const p of [50, 64]) line(c, [p, -96, p, -24], 3.4, '#6f4d2e'); for (let q = -62; q < -26; q += 12) line(c, [50, q, 64, q], 3.4, '#6f4d2e');
    c.restore();
  }
  function blanket(c, x, y, k, col) { c.save(); c.translate(x, y); c.scale(k, k); c.beginPath(); c.moveTo(-60, 0); c.quadraticCurveTo(-58, -12, -38, -12); c.quadraticCurveTo(-10, -13, 4, -9); c.lineTo(44, -9); c.quadraticCurveTo(48, -8, 48, 0); c.closePath(); c.fillStyle = col; c.fill(); c.lineWidth = 2.2; c.strokeStyle = INK; c.stroke(); c.restore(); }
  function plant(c, x, y, k) {
    c.save(); c.translate(x, y); c.scale(k, k); oval(c, 0, 0, 18, 4, 'rgba(28,36,51,.16)');
    for (const [a, b, l] of [[-17, -40, '#3d7a50'], [17, -42, '#3d7a50'], [-8, -54, '#4f9463'], [9, -56, '#4f9463'], [0, -46, '#5fa673']]) { c.beginPath(); c.moveTo(0, -18); c.quadraticCurveTo(a * 1.5, b * .6, a, b); c.quadraticCurveTo(a * .2, b * .8, 0, -18); c.fillStyle = l; c.fill(); c.lineWidth = 2; c.strokeStyle = INK; c.stroke(); }
    poly(c, [-13, -20, 13, -20, 9, 0, -9, 0], '#d9d4c6'); c.restore();
  }
  function counter(c, x, y) { oval(c, x, y, 98, 9, 'rgba(28,36,51,.16)'); box(c, x - 88, y - 44, 176, 44, 4, '#8a5f3b', 3); box(c, x - 96, y - 54, 192, 13, 4, '#c99c68', 3); box(c, x - 62, y - 68, 44, 14, 2, '#fffdf4', 2.2); box(c, x - 58, y - 73, 44, 14, 2, '#fffdf4', 2.2); box(c, x + 34, y - 62, 32, 9, 3, '#c2503d', 2.2); box(c, x + 46, y - 76, 8, 16, 3, '#5d3f2a', 2.2); }
  function corkboard(c, x, y, col) { oval(c, x, y, 70, 6, 'rgba(28,36,51,.16)'); for (const s of [-54, 54]) line(c, [x + s, y - 20, x + s, y - 1], 5, INK); box(c, x - 76, y - 104, 152, 86, 4, '#8a5f3b', 3); box(c, x - 68, y - 96, 136, 70, 2, col, 2); }
  function note(c, x, y, k, col) { c.save(); c.translate(x, y); c.scale(k, k); box(c, -9, -9, 18, 19, 1, col, 1.6); line(c, [-5, 0, 5, 0], 1.4, INK); line(c, [-5, 4, 3, 4], 1.4, INK); disc(c, 0, -7, 2.8, '#c2503d', 1.2); c.restore(); }
  function shelves(c, x, y) {
    oval(c, x, y, 136, 9, 'rgba(28,36,51,.16)'); box(c, x - 128, y - 102, 256, 102, 4, '#8a5f3b', 3);
    for (const s of [-94, -48]) { c.fillStyle = '#5d3f2a'; c.fillRect(x - 120, y + s, 240, 40); for (let i = 0, q = -118; q < 112; i++) { const w = 7 + hash('b' + i + s) * 7, h = 24 + hash('h' + i + s) * 13; if (hash('g' + i + s) > .1) box(c, x + q, y + s + 40 - h, w, h, 1, SCARVES[Math.floor(hash('c' + i + s) * SCARVES.length)], 1.4); q += w; } }
  }
  function pigeonholes(c, x, y) { oval(c, x, y, 104, 9, 'rgba(28,36,51,.16)'); box(c, x - 96, y - 98, 192, 98, 4, '#c2503d', 3); for (let r = 0; r < 3; r++) for (let q = 0; q < 6; q++) { box(c, x - 88 + q * 30, y - 90 + r * 29, 26, 24, 2, '#6f2a20', 1.8); if (hash('p' + r + q) > .5) letter(c, x - 75 + q * 30, y - 74 + r * 29, 1.05); } }
  function doorway(c, x, floor) { box(c, x - 62, floor - 26, 124, 24, 4, '#5f7780', 2.6); text(c, 'Way in', x, floor - 13, 16, '#fff', { weight: 700 }); for (const s of [-78, 78]) box(c, x + s - 8, floor - 74, 16, 74, 3, '#7f98a0', 3); }
  function pane(c, w, night, snow) {
    const g = c.createLinearGradient(0, w.y, 0, w.y + w.h); g.addColorStop(0, night > .5 ? '#14203f' : '#9fcbe4'); g.addColorStop(1, night > .5 ? '#2b3b66' : '#dcebf2'); box(c, w.x, w.y, w.w, w.h, 3, g, 0);
    c.save(); c.beginPath(); c.rect(w.x, w.y, w.w, w.h); c.clip(); for (let i = 0; i < 3; i++) oval(c, w.x + 30 + i * 74, w.y + w.h + 6, 62, 16 + hash(w.x + i) * 10, snow ? (night > .5 ? '#8c9bc0' : '#fff') : night > .5 ? '#22402f' : '#8dbb72'); c.restore();
    box(c, w.x, w.y, w.w, w.h, 3, 'rgba(0,0,0,0)', 5); line(c, [w.x + w.w / 2, w.y, w.x + w.w / 2, w.y + w.h], 4, INK);
  }
  function clockHands(c, x, y, date) {
    const m = date.getMinutes() / 60 * TAU, h = (date.getHours() % 12 + date.getMinutes() / 60) / 12 * TAU;
    line(c, [x, y, x + Math.sin(h) * 14, y - Math.cos(h) * 14], 4, INK); line(c, [x, y, x + Math.sin(m) * 22, y - Math.cos(m) * 22], 2.8, INK);
  }
  function bigTree(c, x, y) {
    oval(c, x, y, 66, 11, 'rgba(28,36,51,.18)'); box(c, x - 9, y - 26, 18, 26, 2, '#7c5a40');
    for (let i = 0; i < 4; i++) { const w = 72 - i * 15, b = y - 20 - i * 38; poly(c, [x - w, b, x, b - 66, x + w, b], ['#2f6247', '#376f50', '#407d5a', '#498a64'][i], 3); poly(c, [x - w * .32, b - 44, x, b - 67, x + w * .32, b - 44, x + 4, b - 49], '#fff', 0); }
    star(c, x, y - 204, 15, '#ffd257');
  }
  const TREE_LIGHTS = [[-46, -30], [-16, -36], [20, -30], [48, -34], [-32, -70], [4, -74], [36, -68], [-20, -108], [16, -106], [0, -142], [-10, -168]];
  function star(c, x, y, r, col) { const p = []; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * .46 : r; p.push(x + Math.cos(a) * q, y + Math.sin(a) * q); } poly(c, p, col, 2.2); }
  function sign(c, x, y, s, size = 18, bg = '#fbf4e4', col = INK) {
    c.font = `700 ${size}px ${FONT}`; const w = c.measureText(s).width + size * 1.3, h = size * 1.7;
    box(c, x - w / 2, y - h / 2, w, h, 5, bg, 2.6); text(c, s, x, y + 1, size, col, { weight: 700 });
  }

  // ------------------------------------------------------------------ residents
  /**
   * One resident. (x,y) is the ground under it. o: kind, scarf, pose, dir,
   * t (seconds), seed 0..1, carry ('letter' | 'book' | ''), guest, still.
   * pose: walk, sleep, desk, shell, call, stand.
   */
  function resident(c, x, y, k, o) {
    const t = o.still ? 0 : o.t, s = o.seed, walk = o.pose === 'walk', sleep = o.pose === 'sleep';
    const step = walk ? Math.sin(t * 10 + s * 9) : 0, breathe = sleep ? Math.sin(t * 1.4 + s * 9) * .9 : walk ? Math.abs(step) * 2 : Math.sin(t * 2.2 + s * 9) * .5;
    const blink = !sleep && (t * .31 + s * 7) % 1 > .965;
    c.save(); c.translate(x, y); c.scale(k, k); oval(c, 0, 0, 20, 4, 'rgba(28,36,51,.24)');
    if (o.faded) c.globalAlpha = .45;
    c.scale(o.dir < 0 ? -1 : 1, 1);
    const codex = o.kind === 'codex', body = codex ? '#7f9fc4' : '#dd7d5c', dark = codex ? '#5b7ba3' : '#b95f41';
    const lift = sleep ? 3 : 9;
    // legs
    if (!sleep) (codex ? [-8, 8] : [-12, -5, 5, 12]).forEach((lx, i) => box(c, lx - 2.6, -10 - Math.max(0, (i % 2 ? 1 : -1) * step) * 4, 5.2, 10, 1.5, dark, 1.8));
    c.translate(0, -lift - breathe);
    // the arm behind
    const wave = o.pose === 'call' ? Math.sin(t * 7) * 3 : 0;
    if (codex) box(c, -17, -25, 34, 25, 11, body); else { box(c, -23, -15, 7, 7, 2, body, 2); box(c, -17, -25, 34, 25, 4, body); }
    // face, looking the way it walks
    if (codex) {
      box(c, -11, -21, 25, 13, 5, '#1f2c44', 2);
      if (sleep || blink) line(c, [-4, -14, 9, -14], 2, '#8fe3ff'); else { line(c, [-5, -18, -1, -14.5, -5, -11], 2.1, '#8fe3ff'); line(c, [2, -11, 8, -11], 2.1, '#8fe3ff'); }
      line(c, [0, -25, 0, -31], 2.4, INK); disc(c, 0, -32, 3, '#ffd257', 1.8);
    } else if (sleep || blink) { line(c, [-7, -14, -2, -14], 2.4, INK); line(c, [7, -14, 12, -14], 2.4, INK); }
    else { box(c, -6, -20, 3.8, 9, 1, INK, 0); box(c, 8, -20, 3.8, 9, 1, INK, 0); }
    if (o.scarf) { box(c, -18, -8, 36, 5.5, 2.5, o.scarf, 1.9); if (!sleep) box(c, -13, -5, 7, 10, 2, o.scarf, 1.9); }
    if (o.guest) { box(c, 2, -6, 11, 8, 1.5, '#fff', 1.6); line(c, [4.5, -2, 10.5, -2], 1.4, INK); }
    if (sleep) { poly(c, [-15, -24, 14, -24, 4, -37, -19, -33], '#5a78b8', 2.2); disc(c, -20, -32, 4, '#fff', 1.8); }
    // the arm in front and whatever it holds
    if (o.pose === 'call') { line(c, [16, -16, 22 + wave, -33], 8.4, INK); line(c, [16, -16, 22 + wave, -33], 4.6, body); }
    else if (o.carry) { box(c, 14, -17, 11, 7, 2, body, 2); o.carry === 'book' ? book(c, 26, -15) : letter(c, 27, -16, 1); }
    else if (!codex) box(c, 16, -15 + (o.pose === 'desk' || o.pose === 'shell' ? Math.sin(t * 14 + s) * 1.6 : 0), 7, 7, 2, body, 2);
    c.restore();
  }
  function letter(c, x, y, k) { c.save(); c.translate(x, y); c.scale(k, k); box(c, -8, -6, 16, 12, 1, '#fffdf4', 1.9); line(c, [-7, -5, 0, 1.5, 7, -5], 1.6, INK); disc(c, 0, 1.5, 2.2, '#c2503d'); c.restore(); }
  function book(c, x, y) { box(c, x - 6, y - 8, 12, 15, 1.5, '#7a5aa0', 1.9); line(c, [x - 2.5, y - 7, x - 2.5, y + 6], 1.4, '#fff'); }
  function bubble(c, x, y, k, draw, w = 34, h = 28, bg = '#ffffff') {
    c.save(); c.translate(x, y); c.scale(k, k); poly(c, [-6, -8, 5, -8, 0, 1], bg, 2.4); box(c, -w / 2, -h - 7, w, h, 9, bg, 2.4); poly(c, [-4.6, -9, 3.6, -9, 0, -3], bg, 0);
    c.translate(0, -h / 2 - 7); draw(c); c.restore();
  }
  function zzz(c, x, y, k, t) { for (let i = 0; i < 2; i++) { const p = (t * .22 + i * .5) % 1; c.globalAlpha = Math.sin(p * Math.PI); text(c, 'z', x + (6 + p * 12) * k, y - (8 + p * 26) * k, (12 + p * 9) * k, '#fff', { weight: 700, halo: INK, haloW: 4 * k }); } c.globalAlpha = 1; }

  root.Art = { FONT, TAU, INK, PODS, SCARVES, hash, box, disc, line, text, wrap, fitSize, pod, desk, screen, bunk, blanket, plant, counter, corkboard, note, shelves,
    pigeonholes, doorway, pane, clockHands, bigTree, TREE_LIGHTS, sign, resident, letter, book, bubble, zzz };
})(window);
