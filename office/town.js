/* The office: where everything stands, who walks where, and the panel. */
(function () {
  'use strict';
  const A = window.Art, $ = (id) => document.getElementById(id), params = new URLSearchParams(location.search);
  const W = 2600, H = 1540, WALL = 104, FLOOR = { x: 34, y: 128, w: 1540, h: 1384 };
  const DORM = { x: 1650, y: 392, w: 916, h: 850 };
  const SPEED = 270, NAP = 25, STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const YOU = { x: 1800, y: 222 }, PINS = { x: 1993, y: 214, visit: { x: 1993, y: 244 } }, REVIEW = { x: 2170, y: 214, visit: { x: 2170, y: 244 } }, LIB = { x: 2390, y: 232, visit: { x: 2390, y: 262 } }, POST = { x: 1800, y: 1420 }, TREE = { x: 2290, y: 1478 }, GATE = { x: 2476, y: H - 34 };
  const canvas = $('town'), ctx = canvas.getContext('2d');

  const town = { peers: [], held: [], docs: [], roles: {}, areas: [], feed: null, queue: null, pins: null, online: false, error: '', ready: false };
  let demo = false, light = params.get('light') || 'clock', selected = null, hover = null;
  let folk = new Map();                                    // addr -> resident
  let desks = new Map(), beds = new Map(), pods = [], bunks = [];
  let events = [];                                         // newest last, for the panel
  const now = () => performance.now() / 1000;
  const month = new Date().getMonth(), snow = month === 11 || month < 2;

  // -------------------------------------------------------------------- layout
  const order = new Map();       // list name -> [entry or null], so nobody changes desk while you watch
  function assign(key, names) {
    const list = order.get(key) || [], want = new Set(names);
    list.forEach((a, i) => { if (a && !want.has(a)) list[i] = null; });
    for (const n of names) if (!list.includes(n)) { const gap = list.indexOf(null); if (gap < 0) list.push(n); else list[gap] = n; }
    while (list.length && !list[list.length - 1]) list.pop();
    order.set(key, list); return list;
  }
  /** The project a session works on: its repo's role, else its folder. */
  function project(p) {
    if (p.repo || p.role) return p.repo || p.role;
    if (!p.cwd || /^\/(home|Users)\/[^/]+\/?$|^\/root\/?$/.test(p.cwd)) return 'home folder';
    return p.cwd.replace(/\/+$/, '').split('/').pop();
  }
  /** "mms-energy" in the mms-web repo reads as "energy". */
  function areaName(role, repo) { const pre = repo.split('-')[0] + '-'; return role.startsWith(pre) && role.length > pre.length ? role.slice(pre.length) : role; }

  /** Sessions nobody named are called after their folder, which the pod already says. */
  const tagOf = (p) => { const m = !p.named && /-([0-9a-f]{2})$/.exec(p.name); return m ? `unnamed ${m[1]}` : p.name; };

  const CW = 134, CH = 142, HEAD = 50, PAD = 8, GAP = 26, seats = new Map();   // pod -> desks it has room for
  let layoutKey = '';
  function layout() {
    const key = town.peers.map((p) => [p.addr, project(p), p.role].join(' ')).join('|') + '#' + town.areas.map((a) => a.role + a.group).join('|');
    if (key === layoutKey) return false;
    layoutKey = key;
    const by = new Map();
    for (const p of town.peers) { const id = `${p.group}\n${project(p)}`; if (!by.has(id)) by.set(id, []); by.get(id).push(p); }
    const ids = assign('pods', [...by.keys()].sort((a, b) => by.get(b).length - by.get(a).length || a.localeCompare(b))).filter(Boolean);
    const plan = ids.map((id) => {
      const [group, name] = id.split('\n'), people = by.get(id), held = new Set(people.filter((p) => p.repo).map((p) => p.role));
      // Named sessions sit in front, the others behind them.
      const cells = [...assign(id, [...people].sort((a, b) => b.named - a.named || a.name.localeCompare(b.name)).map((p) => p.addr))].map((addr) => ({ addr }));
      for (const a of town.areas) if (a.repo === name && a.group === group && !held.has(a.role)) cells.push({ area: areaName(a.role, name) });
      const n = Math.max(cells.length, seats.get(id) || 0), cols = n < 4 ? n : Math.ceil(Math.sqrt(n * 1.3)), rows = Math.ceil(n / cols);
      seats.set(id, n);                                    // a pod keeps its size when someone leaves
      return { id, group, name, cells, cols, rows, w: cols * CW + PAD * 2, h: HEAD + rows * CH + PAD };
    });
    const pack = (k) => {
      const done = [], xs = [0], ys = [0], g = GAP;
      for (const p of plan) {
        const w = p.w * k, h = p.h * k; let best = null;
        for (const y of ys) for (const x of xs) {
          if (x + w > FLOOR.w || y + h > FLOOR.h || (best && (y > best.y || (y === best.y && x >= best.x)))) continue;
          if (!done.some((d) => x < d.x + d.w + g && d.x < x + w + g && y < d.y + d.h + g && d.y < y + h + g)) best = { x, y };
        }
        if (!best) return null;
        done.push({ ...best, w, h }); xs.push(best.x + w + g); ys.push(best.y + h + g);
      }
      return done;
    };
    let k = 1.3, spots = null; for (; k > .25 && !(spots = pack(k)); k -= .02);
    desks = new Map(); beds = new Map(); bunks = [];
    pods = (spots ? plan : []).map((p, i) => {
      const s = spots[i], pod = { ...p, k, x: FLOOR.x + s.x, y: FLOOR.y + s.y, w: s.w, h: s.h, col: A.PODS[Math.floor(A.hash(p.name) * A.PODS.length)], desks: [], open: [], spare: [] };
      const near = pods0(spots, i, plan).map((q) => q.col); if (near.includes(pod.col)) pod.col = A.PODS.find((c) => !near.includes(c)) || pod.col;
      plan[i].col = pod.col;
      for (let n = 0; n < p.cols * p.rows; n++) {
        const x = pod.x + (PAD + (n % p.cols + .5) * CW) * k, y = pod.y + (HEAD + Math.floor(n / p.cols) * CH + 97) * k, c = p.cells[n];
        if (c?.addr) { const d = { x: x - 32 * k, y: y - 9 * k, dx: x, dy: y, k, pod, addr: c.addr, door: { x: x - 32 * k, y: y + 15 * k }, visit: { x: x + 6 * k, y: y + 17 * k } }; desks.set(c.addr, d); pod.desks.push(d); }
        else (c?.area ? pod.open : pod.spare).push({ x, y, name: c?.area });
      }
      return pod;
    });
    // One bed each, kept for good, in the order of the pods so each project's blankets are together.
    const sleepers = assign('beds', pods.flatMap((p) => p.desks.map((d) => d.addr))), units = Math.ceil(sleepers.length / 2), top = 62;
    let q = 1.2, cols = 1; for (; q > .3; q -= .02) { cols = Math.floor((DORM.w - 24) / (162 * q)); if (Math.ceil(units / cols) * 170 * q <= DORM.h - top - 14) break; }
    const bw = (DORM.w - 24) / cols, bh = Math.min(190 * q, (DORM.h - top - 14) / Math.max(1, Math.ceil(units / cols)));
    for (let u = 0; u < units; u++) {
      const b = { x: DORM.x + 12 + (u % cols + .5) * bw, y: DORM.y + top + Math.floor(u / cols) * bh + 136 * q, k: q }; bunks.push(b);
      for (const tier of [0, 1]) {
        const addr = sleepers[u * 2 + tier]; if (!addr) continue;
        beds.set(addr, { x: b.x - 38 * q, y: b.y - (tier ? 22 : 92) * q, bx: b.x, k: q, bed: true, col: desks.get(addr).pod.col, door: { x: b.x + 57 * q, y: b.y + 18 * q }, visit: { x: b.x + 8 * q, y: b.y + 20 * q } });
      }
    }
    floorPlan(); return true;
  }
  /** Pods placed before this one that sit close to it. */
  function pods0(spots, i, plan) { const s = spots[i], g = GAP * 2; return plan.slice(0, i).filter((_, j) => { const d = spots[j]; return s.x < d.x + d.w + g && d.x < s.x + s.w + g && s.y < d.y + d.h + g && d.y < s.y + s.h + g; }); }

  // ------------------------------------------------------------------- walking
  const G = 20, GW = W / G, GH = Math.ceil(H / G); let cost = new Float32Array(GW * GH);
  const cellOf = (x, y) => Math.min(GH - 1, Math.max(0, Math.floor(y / G))) * GW + Math.min(GW - 1, Math.max(0, Math.floor(x / G)));
  /** What each patch of floor costs to cross: furniture a lot, the space inside a pod a little. */
  function floorPlan() {
    cost.fill(1);
    const mark = (x, y, w, h, v) => { for (let b = Math.max(0, Math.floor(y / G)); b < Math.min(GH, (y + h) / G); b++) for (let a = Math.max(0, Math.floor(x / G)); a < Math.min(GW, (x + w) / G); a++) cost[b * GW + a] = Math.max(cost[b * GW + a], v); };
    mark(0, 0, W, WALL + 6, 90);
    for (const p of pods) { mark(p.x, p.y, p.w, p.h, 2.2); mark(p.x, p.y + 4, p.w, HEAD * p.k * .7, 60); }
    for (const p of pods) for (const d of [...p.desks.map((q) => ({ x: q.dx, y: q.dy })), ...p.open, ...p.spare]) mark(d.x - 48 * p.k, d.y - 44 * p.k, 96 * p.k, 40 * p.k, 60);
    for (const b of bunks) mark(b.x - 70 * b.k, b.y - 80 * b.k, 140 * b.k, 76 * b.k, 60);
    // The bunk room's walls, with one doorway on its left and one below.
    mark(DORM.x - 10, DORM.y - 14, DORM.w + 24, 14, 90); mark(DORM.x + DORM.w, DORM.y, 14, DORM.h, 90);
    for (const [y, h] of [[DORM.y, DOOR.y - DORM.y], [DOOR.y + DOOR.h, DORM.y + DORM.h - DOOR.y - DOOR.h]]) mark(DORM.x - 10, y, 12, h, 90);
    for (const [x, w] of [[DORM.x, DOOR.x - DORM.x], [DOOR.x + DOOR.w, DORM.x + DORM.w - DOOR.x - DOOR.w]]) mark(x, DORM.y + DORM.h, w, 12, 90);
    mark(YOU.x - 90, YOU.y - 50, 180, 50, 60); mark(LIB.x - 130, LIB.y - 80, 260, 80, 60); mark(PINS.x - 78, PINS.y - 30, 334, 30, 60); mark(POST.x - 100, POST.y - 50, 200, 50, 60); mark(TREE.x - 60, TREE.y - 30, 120, 30, 60);
  }
  const DOOR = { y: DORM.y + 330, h: 130, x: DORM.x + 390, w: 130 };
  /** The cheapest way across the floor (A* over a coarse grid). */
  function walkway(a, b) {
    const s = cellOf(a.x, a.y), e = cellOf(b.x, b.y), ex = e % GW, ey = Math.floor(e / GW); if (s === e) return [];
    const best = new Float32Array(GW * GH).fill(Infinity), from = new Int32Array(GW * GH).fill(-1), heap = [[0, s]]; best[s] = 0;
    const push = (n) => { let i = heap.push(n) - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; for (let i = 0; ;) { let m = i; for (const c of [i * 2 + 1, i * 2 + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return r; };
    const guess = (x, y) => { const dx = Math.abs(x - ex), dy = Math.abs(y - ey); return Math.max(dx, dy) + .41 * Math.min(dx, dy); }, shut = new Uint8Array(GW * GH);
    while (heap.length) {
      const c = pop()[1]; if (c === e) break; if (shut[c]) continue; shut[c] = 1; const x = c % GW, y = Math.floor(c / GW);
      for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) {
        const nx = x + dx, ny = y + dy; if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
        const n = ny * GW + nx; let step = cost[n]; if (dx && dy) step = Math.max(step, cost[y * GW + nx], cost[ny * GW + x]) * 1.41;   // no cutting corners
        if (best[c] + step < best[n]) { best[n] = best[c] + step; from[n] = c; push([best[n] + guess(nx, ny), n]); }
      }
    }
    const cells = []; for (let c = from[e]; c !== s && c >= 0; c = from[c]) cells.unshift({ x: (c % GW + .5) * G, y: (Math.floor(c / GW) + .5) * G });
    return cells.filter((q, i) => { const p = cells[i - 1], n = cells[i + 1]; return !p || !n || (q.x - p.x) * (n.y - q.y) !== (q.y - p.y) * (n.x - q.x); });
  }
  const steps = (p) => (p.door ? (p.bed ? [p, { x: p.door.x, y: p.y }, p.door] : [p, p.door]) : [p]);   // off the chair, or down the ladder
  function route(from, to, lane) {
    const a = steps(from), b = steps(to).reverse(), mid = walkway(a.at(-1), b[0]).map((q) => ({ x: q.x + lane, y: q.y + lane * .5 }));
    return [...a, ...mid, ...b].map((q) => ({ x: q.x, y: q.y }));
  }

  // -------------------------------------------------------------------- agents
  function queueSpot(i) { return { x: YOU.x - 100 + (i % 9) * 42, y: YOU.y + 50 + Math.floor(i / 9) * 32 }; }
  /** Agents standing at your desk: one place each, oldest request first. */
  function yourQueue() { return [...new Set([...town.held].sort((a, b) => a.ts - b.ts).map((h) => h.from))].filter((a) => folk.has(a)); }
  const bedtime = (r) => r.p.status === 'idle' && now() - r.idleAt > NAP;
  /** Where an agent belongs right now: your desk, its bed or its own desk. */
  function base(r) { const i = yourQueue().indexOf(r.addr); return i >= 0 ? queueSpot(i) : bedtime(r) ? r.bed : r.desk; }

  function syncPeople(first) {
    const moved = layout(), live = new Set(town.peers.map((p) => p.addr));
    for (const p of town.peers) {
      let r = folk.get(p.addr);
      if (!r) { r = { addr: p.addr, seed: A.hash(p.addr), jobs: [], path: null, dir: 1, awake: 0, idleAt: 0 }; folk.set(p.addr, r); if (!first) { r.at = GATE; r.x = GATE.x; r.y = GATE.y; } }
      r.p = p; r.leaving = false; r.scarf = p.role ? A.SCARVES[Math.floor(A.hash(p.role + 'x') * A.SCARVES.length)] : '';
      if (p.status !== 'idle') r.idleAt = 0; else if (!r.idleAt) r.idleAt = first ? -1e6 : now();
      const was = r.at && !r.path ? (r.at === r.desk ? 'desk' : r.at === r.bed ? 'bed' : '') : '';
      r.desk = desks.get(p.addr); r.bed = beds.get(p.addr);
      if (was) { r.at = r[was]; r.x = r.at.x; r.y = r.at.y; }
      if (moved && r.path) { r.path = null; if (r.job) { r.jobs.unshift(r.job); r.job = null; } r.at = { x: r.x, y: r.y }; }
    }
    for (const [a, r] of folk) if (!live.has(a) && !r.leaving) { r.leaving = true; r.jobs = []; }
    if (first) for (const r of folk.values()) { r.at = base(r); r.x = r.at.x; r.y = r.at.y; }
  }
  const same = (a, b) => a && b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
  const inBed = (r) => !r.path && same(r.at, r.bed), atDesk = (r) => !r.path && same(r.at, r.desk);

  function setOff(r, place, job) {
    r.path = route(r.at, place, (r.seed - .5) * 14); r.leg = 1; r.place = place; r.job = job; r.x = r.path[0].x; r.y = r.path[0].y;
    if (STILL) { r.path = r.path.slice(-2); r.x = place.x; r.y = place.y; }
  }
  function errand(e) {
    const r = folk.get(e.from); if (!r || r.leaving) return;
    if (e.type === 'doc') { r.jobs.push({ kind: 'book', place: LIB.visit, n: 1 }); return; }
    if (e.type === 'pin' || e.type === 'pin-claim') { r.jobs.push({ kind: 'pin', place: PINS.visit, n: 1 }); return; }
    if (e.type === 'pin-review') { r.jobs.push({ kind: 'pin', place: REVIEW.visit, n: 1 }); return; }
    if (e.type !== 'message' && e.type !== 'approved') return;        // held requests are shown by the queue at your desk
    if (!e.to || e.to === e.from) return;
    const again = r.jobs.find((j) => j.to === e.to); if (again) { again.n++; return; }   // one trip, several letters
    r.jobs.push({ kind: 'letter', to: e.to, n: 1 });
  }
  function placeFor(job) { if (job.place) return job.place; const t = folk.get(job.to); if (!t || !t.desk) return null; const b = base(t); return b.visit || { x: b.x + 30, y: b.y + 6 }; }
  function step(dt, t) {
    for (const [addr, r] of folk) {
      if (r.pause > t) continue;
      if (r.path) {
        let left = SPEED * (1 + Math.min(1, r.jobs.length * .2)) * dt;
        while (left > 0 && r.path) {
          const q = r.path[r.leg], dx = q.x - r.x, dy = q.y - r.y, d = Math.hypot(dx, dy); if (Math.abs(dx) > 1) r.dir = dx < 0 ? -1 : 1;
          if (d > left) { r.x += dx / d * left; r.y += dy / d * left; break; }
          r.x = q.x; r.y = q.y; left -= d; if (++r.leg >= r.path.length) { r.path = null; r.at = r.place; arrive(r, t); }
        }
        continue;
      }
      if (r.jobs.length) { const j = r.jobs.shift(), pl = placeFor(j); if (pl) setOff(r, pl, j); continue; }
      if (r.leaving) { if (r.at === GATE) { folk.delete(addr); if (selected === addr) select(null); } else setOff(r, GATE, null); continue; }
      const b = base(r); if (!same(r.at, b)) setOff(r, b, null); else r.dir = 1;
    }
  }
  function arrive(r, t) {
    const j = r.job; r.job = null; if (!j) return;
    r.pause = t + 2.6;
    if (j.kind !== 'letter') { r.say = { kind: j.kind, until: t + 2.6 }; return; }
    r.dir = -1; const to = folk.get(j.to); if (to) { to.awake = t + 9; to.say = { kind: 'letter', n: j.n, until: t + 5 }; }
  }
  function pose(r, t) {
    if (r.path) return 'walk'; if (r.pause > t) return 'stand';
    if (inBed(r)) return r.awake > t ? 'stand' : 'sleep';
    if (r.p.status === 'waiting') return 'call'; if (!atDesk(r)) return 'stand';
    return { busy: 'desk', shell: 'shell' }[r.p.status] || 'stand';
  }

  // ------------------------------------------------------------------- painting
  let view = { x: W / 2, y: H / 2, s: 1 }, fitted = true, size = { w: 1, h: 1, d: 1 }, under = null, over = null, paintedAt = 0, stale = true, overKey = '';
  function dark() {
    if (light === 'day') return 0; if (light === 'night') return 1;
    const d = new Date(), h = d.getHours() + d.getMinutes() / 60, up = snow ? 7.5 : 6, down = snow ? 16 : 20;
    return Math.min(1, Math.max(0, h < 12 ? up + .75 - h : h - down + .25));
  }
  function layer() { const s = Math.min(1.7, Math.max(.35, view.s * size.d)), c = document.createElement('canvas'); c.width = W * s; c.height = H * s; const g = c.getContext('2d'); g.scale(s, s); return [c, g]; }
  const WINDOWS = [60, 320, 580, 1000, 1260, 1720, 1980, 2240].map((x) => ({ x, y: 16, w: 200, h: 66 })), CLOCK = { x: 890, y: 48 };

  function paintUnder() {
    const [cv, c] = layer(); under = cv;
    c.fillStyle = '#cfd8d8'; c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(28,36,51,.055)'; c.lineWidth = 2; for (let x = 0; x < W; x += 80) { c.beginPath(); c.moveTo(x, WALL); c.lineTo(x, H); c.stroke(); } for (let y = WALL; y < H; y += 80) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
    c.fillStyle = '#7f98a0'; c.fillRect(0, 0, W, WALL); c.fillStyle = '#5f7780'; c.fillRect(0, WALL - 9, W, 9); A.line(c, [0, WALL, W, WALL], 3, A.INK);
    A.disc(c, CLOCK.x, CLOCK.y, 30, '#fffdf4', 3);
    // The bunk room is darker than the office, day and night.
    A.box(c, DORM.x - 8, DORM.y - 10, DORM.w + 16, DORM.h + 18, 10, '#34456b', 5);
    c.fillStyle = '#cfd8d8'; c.fillRect(DORM.x - 13, DOOR.y, 9, DOOR.h); c.fillRect(DOOR.x, DORM.y + DORM.h + 3, DOOR.w, 9);
    for (const p of pods) A.pod(c, p.x, p.y, p.w, p.h, p.k, p.col);
    for (const p of pods) {
      for (const d of p.desks) A.desk(c, d.dx, d.dy, p.k, p.col);
      for (const d of p.open) A.desk(c, d.x, d.y, p.k, p.col, true);
      for (const d of p.spare) A.plant(c, d.x, d.y, p.k);
    }
    for (const b of bunks) A.bunk(c, b.x, b.y, b.k);
    A.corkboard(c, PINS.x, PINS.y, '#c99c68'); A.corkboard(c, REVIEW.x, REVIEW.y, '#7fa08c'); A.counter(c, YOU.x, YOU.y); A.shelves(c, LIB.x, LIB.y); A.pigeonholes(c, POST.x, POST.y); A.doorway(c, GATE.x, H);
    if (month === 11) A.bigTree(c, TREE.x, TREE.y); else A.plant(c, TREE.x, TREE.y, 1.9);
    for (const [x, y] of [[1625, 150], [2548, 1330], [1660, 1500], [2560, 330]]) A.plant(c, x, y, 1.15);
  }

  /** The sky, night, the lights in it, and the signs, which stay readable on top. */
  function paintOver() {
    const [cv, c] = layer(), n = dark(); over = cv;
    if (n) {
      c.fillStyle = `rgba(17,26,66,${.45 * n})`; c.fillRect(0, 0, W, H);
      const glow = (x, y, r, a = 1) => {
        const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(0,0,0,${.9 * a})`); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalCompositeOperation = 'destination-out'; c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2); c.globalCompositeOperation = 'source-over';
        const w = c.createRadialGradient(x, y, 0, x, y, r); w.addColorStop(0, `rgba(255,206,120,${.26 * a * n})`); w.addColorStop(1, 'rgba(255,206,120,0)'); c.fillStyle = w; c.fillRect(x - r, y - r, r * 2, r * 2);
      };
      for (const p of pods) for (const d of p.desks) { const r = folk.get(d.addr); if (r && ['busy', 'shell', 'waiting'].includes(r.p.status)) glow(d.dx, d.dy - 34 * p.k, 105 * p.k); }
      glow(YOU.x, YOU.y - 30, 180, .8); glow(LIB.x, LIB.y - 50, 190, .8); glow(PINS.x + 88, PINS.y - 50, 190, .8); glow(POST.x, POST.y - 40, 170, .8); glow(GATE.x, H - 60, 120, .7); if (month === 11) glow(TREE.x, TREE.y - 90, 150, .7);
    }
    for (const w of WINDOWS) A.pane(c, w, n, snow);
    if (month === 11) for (let i = 0; i < 52; i++) A.disc(c, 25 + i * 50, 5 + Math.abs(Math.sin(i * .9)) * 7, 5, ['#ffd257', '#e0533f', '#5fb7e6', '#56a86a'][i % 4], 1.5);
    const halo = n > .5 ? '#1c2645' : '#f4f6f4', col = n > .5 ? '#fff' : A.INK, quiet = n > .5 ? '#c3cbe0' : '#59636f';
    for (const p of pods) {
      const w = p.w - 26 * p.k, one = (s, size) => { let f = size; c.font = `700 ${f}px ${A.FONT}`; const m = c.measureText(s).width; if (m > w) f = Math.max(size * .76, size * w / m * .98); return [A.wrap(c, s, w, f, 1)[0], f]; };
      const [t1, f1] = one(p.name, 20 * p.k), [t2, f2] = one(p.group, 14 * p.k);
      A.text(c, t1, p.x + 13 * p.k, p.y + 16 * p.k, f1, '#fff', { align: 'left', weight: 700 }); A.text(c, t2, p.x + 13 * p.k, p.y + 34 * p.k, f2, '#fff', { align: 'left', weight: 400 });
      const k = p.k, label = (s, d, c1) => { const fs = A.fitSize(c, s, (CW - 8) * k, 17 * k); A.wrap(c, s, (CW - 8) * k, fs).forEach((l, i) => A.text(c, l, d.dx ?? d.x, (d.dy ?? d.y) + (16 + i * 17) * k, fs, c1, { halo, haloW: 5 * k })); };
      for (const d of p.desks) { const q = folk.get(d.addr)?.p; if (!q) continue; if (q.repo) A.sign(c, d.dx + 25 * k, d.dy - 80 * k, A.wrap(c, areaName(q.role, q.repo), 74 * k, 14 * k, 1)[0], 14 * k, '#ffe39a'); label(tagOf(q), d, q.status === 'idle' ? quiet : col); }
      for (const d of p.open) { label(d.name, d, col); A.text(c, 'nobody yet', d.x, d.y + 33 * k, 14 * k, quiet, { halo, haloW: 5 * k, weight: 400 }); }
    }
    const on = (states) => (town.pins || []).filter((p) => states.includes(p.state)), wait = on(['open']), rev = on(['new', 'review']).filter((p) => !p.lead);
    for (const [b, list] of [[PINS, wait], [REVIEW, rev]]) list.slice(0, 10).forEach((p, i) => A.note(c, b.x - 48 + (i % 5) * 24, b.y - 76 + Math.floor(i / 5) * 25, 1, p.high ? '#ff9d86' : ['#ffe39a', '#fffdf4', '#bfe0f0'][i % 3]));
    A.sign(c, PINS.x, PINS.y - 116, wait.length ? `Pin board: ${wait.length}` : 'Pin board', 17); A.sign(c, REVIEW.x, REVIEW.y - 116, rev.length ? `Needs you: ${rev.length}` : 'Review', 17, rev.length ? '#ffb38f' : undefined);
    A.sign(c, DORM.x + 82, DORM.y + 26, 'Bunk room', 20); A.sign(c, YOU.x, YOU.y - 72, 'Your desk', 20); if (town.held.length) A.sign(c, YOU.x, YOU.y - 22, `${town.held.length} for you`, 18, '#ffb38f');
    A.sign(c, LIB.x, LIB.y - 122, 'Library', 20); A.sign(c, POST.x, POST.y - 118, 'Post room', 20); if (town.queue) A.sign(c, POST.x + 155, POST.y - 118, `${town.queue} on the way`, 16);
  }

  function resize() {
    const b = canvas.getBoundingClientRect(); size = { w: b.width, h: b.height, d: Math.min(2, devicePixelRatio || 1) };
    canvas.width = size.w * size.d; canvas.height = size.h * size.d; if (fitted) fit(); else clampView();
  }
  function fit() { fitted = true; const s = Math.min(size.w / W, size.h / H); if (s < .3) { view = { x: 0, y: 0, s: .42 }; clampView(); } else view = { x: W / 2, y: H / 2, s }; stale = true; }
  function clampView() {
    const min = Math.min(size.w / W, size.h / H); view.s = Math.min(2.6, Math.max(min, view.s)); const hw = size.w / 2 / view.s, hh = size.h / 2 / view.s;
    view.x = hw * 2 >= W ? W / 2 : Math.min(W - hw, Math.max(hw, view.x)); view.y = hh * 2 >= H ? H / 2 : Math.min(H - hh, Math.max(hh, view.y)); stale = true;
  }
  const toWorld = (px, py) => ({ x: (px - size.w / 2) / view.s + view.x, y: (py - size.h / 2) / view.s + view.y });
  function lookAt(r) { fitted = false; view = { x: r.x, y: r.y - 20, s: Math.max(view.s, 1.15) }; clampView(); }

  const flakes = Array.from({ length: 96 }, (_, i) => ({ w: WINDOWS[i % WINDOWS.length], x: A.hash('fx' + i), y: A.hash('fy' + i), v: .12 + A.hash('fv' + i) * .12, r: 1.4 + A.hash('fr' + i) * 1.8 }));
  let last = now(), lastFrame = 0;
  function frame() {
    requestAnimationFrame(frame);
    const t = now(); if (t - lastFrame < 1 / 32) return; lastFrame = t;    // ~30 a second is plenty, and light on the machine
    const dt = Math.min(.1, t - last); last = t; if (demo) practise(t); step(dt, t);
    const key = [Math.round(dark() * 20), town.held.length, town.queue, (town.pins || []).map((p) => p.id + p.state).join(), [...folk.values()].map((r) => r.p.status).join()].join('|');
    if (stale && t - paintedAt > .15) { paintUnder(); paintOver(); paintedAt = t; stale = false; overKey = key; } else if (key !== overKey) { paintOver(); overKey = key; }
    const c = ctx, k = view.s * size.d; c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = dark() > .5 ? '#18233c' : '#5f7780'; c.fillRect(0, 0, canvas.width, canvas.height);
    c.setTransform(k, 0, 0, k, canvas.width / 2 - view.x * k, canvas.height / 2 - view.y * k); if (!under) return;
    c.drawImage(under, 0, 0, W, H); A.clockHands(c, CLOCK.x, CLOCK.y, new Date());
    const all = [...folk.values()].sort((a, b) => a.y - b.y);
    for (const r of all) {
      r.pose = pose(r, t); const lying = inBed(r); r.k = lying ? r.bed.k : r.desk ? r.desk.k : 1;
      if (r.pose === 'desk' || r.pose === 'shell') A.screen(c, r.desk.dx, r.desk.dy, r.desk.k, r.pose === 'shell', STILL ? 1 : t + r.seed * 9);
      const carry = r.path && r.job ? (r.job.kind === 'letter' ? 'letter' : '') : r.path && r.wasBook ? 'book' : '';
      if (r.job && r.job.kind === 'book') r.wasBook = true; else if (!r.path && !(r.pause > t)) r.wasBook = false;
      A.resident(c, r.x, r.y, r.k, { kind: r.p.kind, scarf: r.scarf, pose: r.pose, dir: r.dir, t, seed: r.seed, carry, guest: r.p.guest, faded: r.p.quiet || !town.online, still: STILL });
      if (lying) {
        const b = r.bed; A.blanket(c, b.bx, b.y, b.k, b.col); const id = r.p.name + b.k; if (r.tagId !== id) { r.tagId = id; r.tag = A.wrap(c, tagOf(r.p), 136 * b.k, 17 * b.k, 1)[0]; }
        A.text(c, r.tag, b.bx, b.y + 12 * b.k, 17 * b.k, A.INK);
      }
    }
    c.drawImage(over, 0, 0, W, H);
    if (month === 11) A.TREE_LIGHTS.forEach(([x, y], i) => A.disc(c, TREE.x + x, TREE.y + y, 4.4, STILL || Math.sin(t * 2 + i * 2) > -.3 ? ['#ffd257', '#ff6f5e', '#7fd6ff'][i % 3] : '#5a6a5a', 1.4));
    if (snow && !STILL) { c.fillStyle = '#fff'; for (const f of flakes) { const y = (f.y + t * f.v) % 1, x = (f.x + Math.sin(t * .5 + f.y * 9) * .03 + 1) % 1; c.beginPath(); c.arc(f.w.x + 5 + x * (f.w.w - 10), f.w.y + 5 + y * (f.w.h - 10), f.r, 0, A.TAU); c.fill(); } }
    for (const r of all) {
      const top = r.y - 42 * r.k;
      if (r.say && r.say.until > t) A.bubble(c, r.x, top, r.k * 1.1, (g) => { if (r.say.kind === 'book') A.book(g, 0, 0); else if (r.say.kind === 'pin') A.note(g, 0, 0, 1.2, '#ffe39a'); else { A.letter(g, r.say.n > 1 ? -9 : 0, 0, 1.1); if (r.say.n > 1) A.text(g, '×' + r.say.n, 11, 1, 14, A.INK); } }, r.say.n > 1 ? 50 : 34);
      else if (r.pose === 'call') A.bubble(c, r.x, top - (STILL ? 0 : Math.abs(Math.sin(t * 3)) * 4), r.k * 1.1, (g) => A.text(g, '?', 0, 1, 20, '#fff', { weight: 700 }), 28, 26, '#c2503d');
      else if (r.pose === 'sleep' && !STILL) A.zzz(c, r.x + 14 * r.k, top + 22 * r.k, r.k * .9, t + r.seed * 20);
      if (r.addr === selected || r.addr === hover) {
        c.beginPath(); c.ellipse(r.x, r.y, 27 * r.k, 8 * r.k, 0, 0, A.TAU); c.lineWidth = 3.5; c.strokeStyle = '#ffd257'; c.stroke();
        if (r.addr === hover || r.path || inBed(r)) A.sign(c, r.x, r.y + 24, r.p.name.length > 34 ? r.p.name.slice(0, 33) + '…' : r.p.name, Math.max(15, 13 / view.s), '#ffd257');
      }
    }
  }

  // --------------------------------------------------------------- practice walks
  let nextPractice = 0;
  function practise(t) {
    if (t < nextPractice) return; nextPractice = t + 2.5 + Math.random() * 3;
    const all = town.peers; if (all.length < 2) return; const a = all[Math.floor(Math.random() * all.length)];
    if (Math.random() < .12) return take([{ id: 'p' + t, type: 'doc', from: a.addr, doc: 'made/up', ts: Date.now(), fresh: true, demo: true }]);
    const near = Math.random() < .5 ? all.filter((p) => p.group === a.group) : all, b = near[Math.floor(Math.random() * near.length)];
    if (b.addr !== a.addr) take([{ id: 'p' + t, type: 'message', from: a.addr, to: b.addr, ts: Date.now(), fresh: true, demo: true }]);
  }
  function setDemo(on) {
    demo = on; $('demo').setAttribute('aria-pressed', on); nextPractice = 0;
    if (!on) { events = events.filter((e) => !e.demo); for (const r of folk.values()) { r.jobs = []; r.job = null; r.say = null; } }
    banner(); panel();
  }

  // ---------------------------------------------------------------------- panel
  const el = (tag, txt, cls) => { const e = document.createElement(tag); if (txt !== undefined) e.textContent = txt; if (cls) e.className = cls; return e; };
  const short = (a) => (a ? a.split('/').slice(1).join('/') || a : 'someone');
  const ago = (ts) => { const s = Math.max(0, Math.round((Date.now() - ts) / 1000)); return s < 10 ? 'just now' : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
  const STATUS = { busy: 'Working', idle: 'Idle, asleep', shell: 'At a shell', waiting: 'Waiting for you' };
  const doing = (p) => (Object.hasOwn(STATUS, p.status) && STATUS[p.status]) || (p.status ? p.status : 'Online, no status reported');
  function banner() {
    const b = $('banner'); let s = '';
    if (town.ready && !town.online) s = `Lost contact with the mesh: ${town.error || 'no answer'}. Showing the last known picture.`;
    else if (demo) s = 'Practice walks are on. These messages are made up.';
    b.textContent = s; b.hidden = !s; b.className = town.ready && !town.online ? 'bad' : '';
  }
  function fill(ul, items) { ul.replaceChildren(...items); }
  function row(main, small, fn) {
    const li = el('li'), b = el('button', main); b.type = 'button'; b.onclick = fn;
    if (small) b.append(el('small', small)); li.append(b); return li;
  }
  /** Approvals and pins: the registry's own page, in a window. It asks for the password; the office never sees it. */
  function openDesk(title, url) { const f = $('deskpage'); $('desktitle').textContent = title; f.title = title; f.src = `../${url}`; if (!$('desk').open) $('desk').showModal(); }
  const openPin = (id) => openDesk('Pin board', `pin?id=${encodeURIComponent(id)}`), openHeld = (h) => openDesk(h.notice ? 'An agent wants your attention' : h.self ? 'Approve a step' : 'Approve a message', `approve?id=${encodeURIComponent(h.id)}`);
  $('deskpage').onload = () => { try { $('deskpage').contentDocument.querySelectorAll('a[href="."]').forEach((a) => a.remove()); } catch {} };   // the way back is Close
  const closeDesk = () => { $('desk').close(); }; $('deskclose').onclick = closeDesk; $('desk').addEventListener('close', () => { $('deskpage').src = 'about:blank'; });
  $('desk').addEventListener('click', (e) => { if (e.target === $('desk')) closeDesk(); });
  function panel() {
    const n = (s) => town.peers.filter((p) => p.status === s).length, busy = n('busy'), sh = n('shell');
    if (town.ready) $('counts').textContent = `${town.peers.length} agents, ${busy} working, ${sh ? `${sh} at a shell, ` : ''}${n('idle')} asleep`;
    const waiting = town.peers.filter((p) => p.status === 'waiting');
    const review = (town.pins || []).filter((p) => p.state === 'review' && !p.lead), reports = (town.pins || []).filter((p) => p.state === 'new');
    $('needs').hidden = !waiting.length && !town.held.length && !review.length && !reports.length;
    fill($('needslist'), [...reports.map((p) => row(`New report: ${p.title}`, `${p.id} from ${p.by.replace(/^feed: /, '')}, ${ago(p.ts)}`, () => openPin(p.id))), ...review.map((p) => row(`Review: ${p.title}`, `${p.id} from ${short(p.holder)}, handed in ${ago(p.ts)}`, () => openPin(p.id))), ...waiting.map((p) => { const a = (town.asks || []).find((x) => x.addr === p.addr); return row(`${p.name} is waiting for you`, `On ${p.group}${a ? `, ${a.kind === 'question' ? 'has a question' : a.kind === 'allow' ? 'wants permission' : 'answer at its terminal'}, ${ago(a.ts)}` : ''}`, () => { find(p.addr); window.Chat.open(p.addr); }); }),
      ...[...town.held].sort((a, b) => b.ts - a.ts).map((h) => row(h.notice ? `${short(h.from)} wants your attention` : h.self ? `${short(h.from)} needs your approval` : `Approve: ${short(h.from)} to ${short(h.to)}`, `Asked ${ago(h.ts)}`, () => openHeld(h)))]);
    const f = $('feednote'); f.hidden = town.feed !== false || demo;
    f.textContent = '';
    const say = { message: (e) => `${short(e.from)} wrote to ${e.to ? short(e.to) : 'whoever asked'}`, held: (e) => (e.to === e.from ? `${short(e.from)} asked for your approval` : `${short(e.from)} asked to message ${short(e.to)}`), approved: (e) => (e.to === e.from ? `You approved what ${short(e.from)} asked` : `You approved ${short(e.from)} to ${short(e.to)}`), rejected: (e) => (e.to === e.from ? `You rejected what ${short(e.from)} asked` : `You rejected ${short(e.from)} to ${short(e.to)}`), doc: (e) => `${short(e.from)} edited ${e.doc}`,
      pin: (e) => `${e.from ? short(e.from) : 'You'} pinned something`, 'pin-new': () => 'A new report came in', 'pin-claim': (e) => `${short(e.from)} took a pin`, 'pin-late': (e) => `${short(e.to)} was asked about a pin it has held for hours`, 'pin-review': (e) => `${short(e.from)} handed in work to review`, 'pin-lead': (e) => `${short(e.from)} handed in work to its leader` };
    const items = events.slice(-30).reverse().filter((e) => say[e.type]).map((e) => row(say[e.type](e), (e.demo ? 'Practice, ' : e.reply ? 'Reply, ' : '') + ago(e.ts), () => (e.type === 'doc' && !e.demo ? window.Library.open(e.doc) : find(e.from))));
    fill($('feed'), items.length ? items : [el('li', 'Nothing yet.')]); residents(); if (selected) card();
  }
  function residents() {
    const q = $('find').value.trim().toLowerCase(), rank = { waiting: 0, busy: 1, shell: 2, '': 3, idle: 4 };
    const list = town.peers.filter((p) => !q || `${p.addr} ${p.role} ${project(p)} ${p.kind}`.toLowerCase().includes(q)).sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || a.name.localeCompare(b.name));
    fill($('folk'), list.length ? list.map((p) => row(p.name, `${p.repo ? p.role : project(p)} on ${p.group}, ${doing(p).toLowerCase()}`, () => find(p.addr))) : [el('li', q ? 'No agent matches that.' : 'Nobody is online.')]);
  }
  function find(addr) { const r = folk.get(addr); if (!r) return; select(addr); lookAt(r); }
  function select(addr) { selected = addr; $('card').hidden = !addr; if (addr) card(); }
  function card() {
    const r = folk.get(selected), box = $('card'); if (!r) return select(null); const p = r.p, dl = el('dl');
    const add = (k, v) => { if (v) dl.append(el('dt', k), el('dd', v)); };
    add('Doing', r.leaving ? 'Leaving' : doing(p)); add('Machine', p.group); add('Agent', p.kind === 'codex' ? 'Codex' : p.kind === 'claude' ? 'Claude' : p.kind); add('Project', project(p)); add('Role', p.role && p.repo ? `${p.role} (one area of ${p.repo})` : p.role); add('Looks after', p.role && town.roles[p.role]); add('Folder', p.cwd);
    const e = [...events].reverse().find((x) => x.type === 'message' && x.from === p.addr), g = [...events].reverse().find((x) => x.type === 'message' && x.to === p.addr);
    const tag = (x) => (x.demo ? ' (practice)' : ''); if (e) add('Last wrote to', `${short(e.to) || 'someone'}, ${ago(e.ts)}${tag(e)}`); if (g) add('Last heard from', `${short(g.from)}, ${ago(g.ts)}${tag(g)}`); const has = (town.pins || []).filter((x) => x.holder === p.addr).map((x) => `${x.id}${x.state !== 'review' ? '' : x.lead ? ` (${short(x.lead)} is reviewing it)` : ' (waiting for your review)'}`); if (has.length) add('Holds pin', has.join(', '));
    if (p.quiet) add('Note', 'Its machine has stopped checking in.');
    const x = el('button', 'Close'); x.type = 'button'; x.onclick = () => select(null); const c = el('button', 'Open chat'); c.type = 'button'; c.onclick = () => window.Chat.open(p.addr);
    box.replaceChildren(el('h2', p.name), dl, ...(p.guest ? [] : [c, ' ']), x);
  }

  // ----------------------------------------------------------------------- data
  function take(list) {
    const have = new Set(events.map((e) => e.id)), add = list.filter((e) => !have.has(e.id)); if (!add.length) return;
    events = [...events, ...add].sort((a, b) => a.ts - b.ts).slice(-80); if (!document.hidden) add.filter((e) => e.fresh).forEach(errand);   // nobody saw it: history only
     panel();
  }
  let live, paintedKey = '';
  function connect() {
  live = new EventSource('live');
  live.addEventListener('state', (m) => {
    const s = JSON.parse(m.data); if (!s.online && !town.ready) { $('counts').textContent = s.error ? `Can’t reach the mesh: ${s.error}.` : 'Finding the mesh…'; return; }
    const first = !town.ready; Object.assign(town, s, { ready: true });
    if (s.online) { syncPeople(first); stale = stale || layoutKey !== paintedKey; paintedKey = layoutKey; }
    banner(); panel(); window.Library.update(town.docs);
  });
  live.addEventListener('events', (m) => take(JSON.parse(m.data)));
  live.onerror = () => { if (town.ready) { town.online = false; town.error = 'the mesh server has stopped answering'; banner(); } else $('counts').textContent = 'The mesh server isn’t answering. Retrying…';
    if (live.readyState === 2) retry(); };
  }
  /** The stream was refused: signed out (go and sign in), or the mesh server is restarting (try again). */
  async function retry() {
    let code = 0; try { code = (await fetch('me', { cache: 'no-store' })).status; } catch {}
    if (code === 401) location.href = '../login?next=office%2F'; else setTimeout(connect, 3000);
  }
  connect();
  setInterval(() => { if (town.ready && !document.hidden && !$('side').contains(document.activeElement)) panel(); }, 15000);

  // ---------------------------------------------------------------------- input
  const touches = new Map(); let moved = 0, pinch = 0;
  const hit = (px, py) => { const w = toWorld(px, py); let best = null, bd = 1e9; for (const r of folk.values()) { const k = r.k || 1, dx = Math.abs(w.x - r.x), dy = w.y - (r.y - 18 * k); if (dx < 24 * k && Math.abs(dy) < 28 * k && dx + Math.abs(dy) < bd) { bd = dx + Math.abs(dy); best = r.addr; } } if (best) return best; for (const d of desks.values()) if (Math.abs(w.x - d.dx) < 56 * d.k && w.y < d.dy + 34 * d.k && w.y > d.dy - 70 * d.k) return d.addr; return null; };
  const atLibrary = (p) => { const w = toWorld(p.x, p.y); return Math.abs(w.x - LIB.x) < 130 && w.y < LIB.y && w.y > LIB.y - 140; };
  const atBoard = (p) => { const w = toWorld(p.x, p.y); return town.pins && w.x > PINS.x - 80 && w.x < REVIEW.x + 80 && w.y < PINS.y && w.y > PINS.y - 134; };
  const atYourDesk = (p) => { const w = toWorld(p.x, p.y); return town.held.length > 0 && Math.abs(w.x - YOU.x) < 100 && w.y < YOU.y && w.y > YOU.y - 90; };
  const pos = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  function zoom(px, py, f) { const a = toWorld(px, py); view.s = Math.min(2.6, Math.max(Math.min(size.w / W, size.h / H), view.s * f)); const b = toWorld(px, py); view.x += a.x - b.x; view.y += a.y - b.y; fitted = false; clampView(); }
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); touches.set(e.pointerId, pos(e)); if (touches.size === 1) moved = 0; pinch = 0; });
  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e), was = touches.get(e.pointerId);
    if (!was) { hover = hit(p.x, p.y); canvas.classList.toggle('hit', !!hover || atLibrary(p) || atBoard(p) || atYourDesk(p)); return; }
    touches.set(e.pointerId, p); moved += Math.hypot(p.x - was.x, p.y - was.y);
    if (touches.size === 2) { const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) zoom((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch); pinch = d; return; }
    if (moved > 5) { canvas.classList.add('drag'); const at = { x: view.x, y: view.y }, painted = stale; view.x -= (p.x - was.x) / view.s; view.y -= (p.y - was.y) / view.s; clampView(); stale = painted; if (at.x !== view.x || at.y !== view.y) fitted = false; }
  });
  const up = (e) => { if (!touches.delete(e.pointerId)) return; pinch = 0; canvas.classList.remove('drag'); if (e.type === 'pointerup' && moved <= 5 && !touches.size) { const p = pos(e), who = hit(p.x, p.y); if (!who && atLibrary(p)) window.Library.open(); else if (!who && atBoard(p)) openDesk('Pin board', 'board'); else if (!who && atYourDesk(p)) openHeld([...town.held].sort((a, b) => a.ts - b.ts)[0]); else select(who); } };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', () => { hover = null; });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoom(p.x, p.y, Math.exp(-e.deltaY * .0014)); }, { passive: false });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') select(null); });
  $('openlib').onclick = () => window.Library.open(); $('openboard').onclick = () => openDesk('Pin board', 'board'); $('openfeeds').onclick = () => openDesk('Feeds', 'feeds'); $('openphones').onclick = () => openDesk('Phones', 'phones'); $('openmachines').onclick = () => openDesk('Machines', 'machines'); $('openguests').onclick = () => openDesk('Guest keys', 'guests'); $('fit').onclick = fit; $('demo').onclick = () => setDemo(!demo); $('find').oninput = residents;
  const lightName = () => { $('light').textContent = `Light: ${light}`; };
  $('light').onclick = () => { light = { clock: 'day', day: 'night', night: 'clock' }[light] || 'clock'; lightName(); };
  $('toggle').onclick = () => { const hide = document.body.classList.toggle('wide'); $('toggle').textContent = hide ? 'Show panel' : 'Hide panel'; $('toggle').setAttribute('aria-expanded', !hide); };
  if (params.has('tv')) $('toggle').click(); lightName(); if (params.has('practice')) setDemo(true);
  new ResizeObserver(resize).observe(canvas); resize(); requestAnimationFrame(frame);
  window.Town = { folk, town, view: () => view, desks: () => desks, beds: () => beds, pods: () => pods, cost: (x, y) => cost[cellOf(x, y)], route };   // for tests
})();
