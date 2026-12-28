'use strict';
/** Prints the test vectors for docs/app-contract.md: `node test/app-vectors.js`. The keys here are for tests only. */
const c = require('crypto'), sha = (b) => c.createHash('sha256').update(b).digest('hex');
const secret = Buffer.alloc(32, 7), device = '0011223344556677', registry = '8899aabbccddeeff', time = 1798416000000, nonce = '000102030405060708090a0b', reply = '0c0d0e0f1011121314151617';
const key = c.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', ...jwk() } }), spki = c.createPublicKey(key).export({ type: 'spki', format: 'der' });
function jwk() { const e = c.createECDH('prime256v1'); e.setPrivateKey(Buffer.alloc(32, 9)); const p = e.getPublicKey(); return { d: Buffer.alloc(32, 9).toString('base64url'), x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') }; }
const k = (i) => Buffer.from(c.hkdfSync('sha256', secret, device, i, 32)), sig = (s) => c.sign('sha256', Buffer.from(s), key).toString('base64');
const seal = (ky, iv, aad, body) => { const x = c.createCipheriv('aes-256-gcm', ky, Buffer.from(iv, 'hex')); x.setAAD(Buffer.from(aad)); return Buffer.concat([x.update(body), x.final(), x.getAuthTag()]).toString('hex'); };
const up = k('claude-mesh app to registry'), down = k('claude-mesh registry to app'), pair = `claude-mesh-pair-v1\ncode:ABCDE23456\nkey:${sha(spki)}`, shown = '{"tool":"Bash","input":{"command":"ls"}}';
const act = ['claude-mesh-act-v1', `registry:${registry}`, `device:${device}`, 'action:allow', `target:${'ab'.repeat(16)}`, `shown:${sha(shown)}`, `body:${sha('')}`, `nonce:${'cd'.repeat(16)}`, `expires:${time}`].join('\n');
console.log(JSON.stringify({ secret_base64: secret.toString('base64'), device, registry, private_scalar_hex: '09'.repeat(32), key_spki_base64: spki.toString('base64'),
  pair: { code: 'ABCDE-23456', signed_text: pair, a_valid_signature_base64: sig(pair) },
  request: { path: '/app/v1/home', time, nonce, key_hex: up.toString('hex'), aad: `claude-mesh-app-v1\n/app/v1/home\n${device}\n${time}\n${nonce}`, plaintext: '{}', body_hex: seal(up, nonce, `claude-mesh-app-v1\n/app/v1/home\n${device}\n${time}\n${nonce}`, '{}') },
  answer: { status: 200, nonce: reply, key_hex: down.toString('hex'), aad: `claude-mesh-app-v1\n${nonce}\n200`, plaintext: '{"ok":true}', body_hex: seal(down, reply, `claude-mesh-app-v1\n${nonce}\n200`, '{"ok":true}') },
  act: { shown, body: '', signed_text: act, a_valid_signature_base64: sig(act) } }, null, 1));
