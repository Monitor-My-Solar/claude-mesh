'use strict';
/**
 * push.js — alerts to paired iPhones, straight to Apple.
 *
 * An alert says which agent needs its user and nothing about why: Apple and
 * the lock screen see it. The app fetches the question itself, encrypted.
 */
const http2 = require('http2');
const { createPrivateKey, sign } = require('crypto');

const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const b64 = (s) => Buffer.from(s).toString('base64url');

/** env: MESH_APNS_KEY (the .p8 file, base64), MESH_APNS_KEY_ID, MESH_APNS_TEAM_ID. Without all three, no alerts. */
function createPush(env = process.env) {
  const { MESH_APNS_KEY_ID: kid, MESH_APNS_TEAM_ID: team } = env; let key = null, jwt = null;
  if (env.MESH_APNS_KEY && kid && team) try { key = createPrivateKey(Buffer.from(env.MESH_APNS_KEY, 'base64')); } catch { console.error('[registry] MESH_APNS_KEY is not a readable key: no alerts will be sent'); }
  // Apple wants the same login reused for 20 to 60 minutes.
  const login = () => { if (!jwt || Date.now() - jwt.at > 40 * 60_000) { const h = `${b64(JSON.stringify({ alg: 'ES256', kid }))}.${b64(JSON.stringify({ iss: team, iat: Math.floor(Date.now() / 1000) }))}`; jwt = { at: Date.now(), v: `${h}.${sign('sha256', Buffer.from(h), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}` }; } return jwt.v; };
  return {
    on: () => !!key,
    /** Resolves to {status, reason}; never throws. `gone`: Apple says this phone's address is dead. */
    send(to, { title, category, prompt, agent }) {
      if (!key) return Promise.resolve({ status: 0, reason: 'off' });
      return new Promise((resolve) => {
        let s; const end = (r) => { clearTimeout(t); try { s?.close(); } catch {} resolve(r); }, t = setTimeout(() => { try { s?.destroy(); } catch {} end({ status: 0, reason: 'timeout' }); }, 10_000);
        try {
          s = http2.connect(env.MESH_APNS_HOST || HOSTS[to.environment]); s.on('error', (e) => end({ status: 0, reason: e.code || 'error' }));
          const r = s.request({ ':method': 'POST', ':path': `/3/device/${to.token}`, authorization: `bearer ${login()}`, 'apns-topic': to.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600), 'apns-collapse-id': prompt });
          let status = 0, body = ''; r.on('response', (h) => { status = h[':status']; }); r.on('data', (d) => { body += d; }); r.on('error', (e) => end({ status: 0, reason: e.code || 'error' }));
          r.on('end', () => { let reason = ''; try { reason = JSON.parse(body).reason || ''; } catch {} end({ status, reason, gone: status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic' }); });
          r.end(JSON.stringify({ aps: { alert: { title }, sound: 'default', category, 'thread-id': agent }, prompt, agent }));
        } catch (e) { end({ status: 0, reason: e.message }); }
      });
    },
  };
}
module.exports = { createPush };
