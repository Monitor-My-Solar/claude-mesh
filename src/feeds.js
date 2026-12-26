'use strict';
/**
 * feeds.js — things outside the mesh that put work on the pin board.
 *
 *   github  the registry itself watches a PUBLIC repo's issues (no login, no
 *           key), and pins each new one.
 *   key     a program (a backend's "issue reported" event, say) pins with a
 *           feed key. The key can do exactly one thing: POST /feeds/pin, for
 *           the one target the feed was made for.
 *
 * What arrives is text from strangers. A feed asks first unless the user turned
 * that off: its pins wait for a signed-in person before any agent sees them.
 * Only a signed-in person with the password makes, changes or removes a feed.
 */
const { createHash, randomBytes, timingSafeEqual } = require('crypto');

const POLL_MS = Number(process.env.MESH_FEED_POLL_MS || 5 * 60_000);
const HOUR_MAX = Number(process.env.MESH_FEED_HOUR_MAX || 20);     // pins one feed may add in an hour
const GITHUB = process.env.MESH_GITHUB_API || 'https://api.github.com';
const MAX_FEEDS = 30, MAX_GITHUB = 4;   // GitHub answers 60 questions an hour without a login; each feed asks 12
const MAX_WAITING = Number(process.env.MESH_FEED_WAITING_MAX || 50);   // reports nobody has looked at, per feed
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, max);
/** Text people cannot see on the page (HTML comments, zero-width and direction marks) is dropped: nobody checking a report would know it was there. */
const visible = (v) => String(v ?? '').replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu, '');

/** @param o.pin (feed, item) -> {pin}|{error}   @param o.resolve (raw) -> target|{error}   @param o.persist () -> void */
function createFeeds({ pin, resolve, waiting = () => 0, persist, fetch: get = globalThis.fetch }) {
  const feeds = new Map();
  const asking = new Set();

  const view = (f) => ({ id: f.id, label: f.label, kind: f.kind, repo: f.repo, to: f.to, ask: f.ask, by: f.by, created: f.created, checked: f.checked || 0, last: f.last || 0, count: f.count || 0, error: f.error || '' });
  const list = () => [...feeds.values()].sort((a, b) => a.label.localeCompare(b.label)).map(view);

  async function gh(path, etag) {
    const r = await get(GITHUB + path, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'claude-mesh', ...(etag ? { 'If-None-Match': etag } : {}) }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 304) return { same: true };
    if (r.status === 404) throw new Error('GitHub has no public repository with that name');
    if (r.status === 403 || r.status === 429) throw new Error('GitHub is limiting how often we may ask; it will be tried again');
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return { data: await r.json(), etag: r.headers.get('etag') || '' };
  }

  /** @returns {feed, key?} or {error} */
  async function create(d, user) {
    const label = line(d.label, 60), kind = d.kind === 'key' ? 'key' : 'github';
    if (!label) return { error: 'give the feed a name' };
    if ([...feeds.values()].some((f) => f.label.toLowerCase() === label.toLowerCase())) return { error: 'another feed already has that name' };
    if (feeds.size >= MAX_FEEDS) return { error: 'too many feeds' };
    const to = resolve(d.to); if (to.error) return to;
    const f = { id: randomBytes(4).toString('hex'), label, kind, to: to.name, target: to, ask: !!d.ask, by: user, created: Date.now(), times: [] };
    if (kind === 'key') {
      const secret = randomBytes(24).toString('base64url'); f.hash = sha(secret); feeds.set(f.id, f); persist();
      return { feed: view(f), key: `mf_${f.id}_${secret}` };
    }
    const m = /^(?:https:\/\/github\.com\/)?([\w.-]{1,100}\/[\w.-]{1,100}?)(?:\.git)?\/?$/.exec(String(d.repo || '').trim());
    if (!m) return { error: 'write the repository as owner/name' };
    f.repo = m[1];
    if ([...feeds.values()].filter((x) => x.kind === 'github').length >= MAX_GITHUB) return { error: `only ${MAX_GITHUB} GitHub feeds fit in what GitHub allows without a login` };
    if ([...feeds.values()].some((x) => x.kind === 'github' && x.repo.toLowerCase() === f.repo.toLowerCase())) return { error: `${f.repo} already has a feed` };
    try {
      // Asked up front, so a wrong name is refused now and "from now on" has a starting point.
      const { data } = await gh(`/repos/${f.repo}/issues?state=all&sort=created&direction=desc&per_page=1`);
      f.after = d.existing ? 0 : data[0]?.number || 0;
    } catch (e) { return { error: e.message }; }
    feeds.set(f.id, f); persist(); await poll(f);
    return { feed: view(f) };
  }

  function add(f, item) {
    const now = Date.now(); f.times = (f.times || []).filter((t) => now - t < 3_600_000);
    if (f.times.length >= HOUR_MAX) return { status: 429, error: `this feed may add ${HOUR_MAX} pins an hour` };
    if (waiting(f) >= MAX_WAITING) return { status: 429, error: `${MAX_WAITING} reports from this feed are waiting for you; no more are added until you deal with some` };
    const r = pin(f, { ...item, title: visible(item.title), body: visible(item.body) });
    if (r.error || r.existed) return r;
    f.times.push(now); f.last = now; f.count = (f.count || 0) + 1; persist();
    return r;
  }

  async function poll(f) {
    if (asking.has(f.id)) return; asking.add(f.id);
    try {
      // Oldest first, so if the hourly limit is reached the rest follow later, in order.
      const { same, data, etag } = await gh(`/repos/${f.repo}/issues?state=open&sort=created&direction=desc&per_page=50`, f.etag);
      let all = true;
      if (!same) for (const i of data.filter((x) => !x.pull_request && x.number > f.after).sort((a, b) => a.number - b.number)) {
        const r = add(f, { key: `#${i.number}`, title: `#${i.number}: ${i.title}`, body: String(i.body || '').slice(0, 20_000), link: `https://github.com/${f.repo}/issues/${i.number}` });
        if (r.error) { all = false; f.error = r.error; break; }
        f.after = i.number;
      }
      if (!same) f.etag = all ? etag : '';
      if (all) f.error = '';
    } catch (e) { f.error = e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'GitHub did not answer; it will be tried again' : e.message; }
    asking.delete(f.id); f.checked = Date.now(); if (feeds.has(f.id)) persist();
  }
  const pollAll = () => Promise.all([...feeds.values()].filter((f) => f.kind === 'github').map(poll));

  function authenticate(key) {
    const m = /^mf_([0-9a-f]{8})_([\w-]{20,60})$/.exec(String(key || '')), f = m && feeds.get(m[1]);
    return f?.hash && timingSafeEqual(Buffer.from(f.hash), Buffer.from(sha(m[2]))) ? f : null;
  }
  function setAsk(id, ask) { const f = feeds.get(id); if (f) { f.ask = !!ask; persist(); } return f && view(f); }
  function remove(id) { const f = feeds.get(id); feeds.delete(id); if (f) persist(); return f && view(f); }
  const toJSON = () => [...feeds.values()];
  const restore = (l) => { for (const f of l || []) if (f?.id && f.target) feeds.set(f.id, f); };
  return { list, create, add, pollAll, authenticate, setAsk, remove, toJSON, restore, POLL_MS };
}
module.exports = { createFeeds };
