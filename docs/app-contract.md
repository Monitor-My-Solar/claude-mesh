# The phone app's contract with the mesh (v1)

The app talks to one address and one only. Every call is `POST /app/v1/<op>`. Anything else is 404. Works on the LAN only until the user opens the tunnel. From outside, `pair` is always refused (403); everything else is the same.

## Two secrets, two jobs

| | Made by | Kept in | Used for |
|---|---|---|---|
| `secret` (32 bytes) | registry, at pairing | Keychain, this device only, readable while the phone is unlocked | encrypts every call and answer: reading, a plain Deny, push details |
| approve key (P-256) | the phone's secure hardware, Face ID each use, no passcode fallback | never leaves it | signs Allow, answers, typed messages, and a Deny with a reason |

There is no second public key. A plain Deny is an ordinary encrypted call, so it works from a notification on an unlocked phone. The secret can never allow anything. If Face ID is set up again the approve key dies: the app must say so and pair again (the user removes the old entry on the Phones page). Refuse simulator keys outside development builds.

## Pairing: `pair`, plain JSON, home network only

The user makes a code with `claude-mesh pairphone` or on the Phones page (10 characters, 10 minutes, one use, dead after 5 wrong tries).

Both also show a QR code for the phone's own camera: `claudemesh://pair?host=<host>&code=<10 characters>`. The app registers the `claudemesh` scheme. Show the host and ask before pairing: anyone can print a QR code. Accept only a plain host name, always use HTTPS, and say so if the phone is already paired. Typing the code stays as the fallback.

    {code, name, platform: "ios"|"android", key, signature}

- `key`: base64 of the public key as SPKI DER.
- `signature`: base64 DER, ECDSA P-256 with SHA-256, over the UTF-8 text `claude-mesh-pair-v1\ncode:<code, capitals, no dash>\nkey:<hex sha256 of the SPKI bytes>`.
- Answer: `{device, secret, registry, now, name, user}`; `secret` is base64. Errors are plain `{error}`: 400, 403, 409, 429.
- Always over HTTPS. Never retry through another address: the registry refuses pairing that came through Cloudflare.

## Every other call

Headers `X-Mesh-Device`, `X-Mesh-Time` (ms, now), `X-Mesh-Nonce` (12 random bytes as 24 lower-case hex; never reuse one).
Body: AES-256-GCM ciphertext with the 16-byte tag on the end.

- key: HKDF-SHA256(secret, salt = device id as text, info = `claude-mesh app to registry`), 32 bytes
- IV: the nonce bytes
- additional data: `claude-mesh-app-v1\n/app/v1/<op>\n<device>\n<time>\n<nonce>`
- plaintext: a JSON object, at most about 60 KB

The answer has its own `X-Mesh-Nonce`. Same scheme with info `claude-mesh registry to app` and additional data `claude-mesh-app-v1\n<the nonce YOU sent>\n<HTTP status>`. Errors are encrypted too: `{error, now}`; show `error` as it is.

- 401 with a plain body: this phone is not recognised (removed, never paired, or the office password it was paired with has changed). Offer to pair again.
- 409 with `code: "clock"` (from 0.15.2): this phone is more than 2 minutes out. Use `now` as an offset and retry once.
- An answer that does not decrypt is not from the mesh. Show nothing from it.

## Operations

- **home** `{}` → `{now, agents: [{addr, name, group, kind, status, role, repo, quiet}], asks: [{addr, kind, ts}], held: [{id, from, to, ts}], pins: [{id, title, state, to, holder, high, ts, by, lead?}]}`. `held` are messages waiting for the user's approval in the office; `pins` are the unfinished ones, `state` is new, open, claimed or review
- **pin** `{id}` → one pin in full, with `body`, `result` and `log` (from 0.15.2). Reading only: approving is done in the office for now
- **chat** `{agent, before?, known?}` → `{items: [{who: "you"|"agent"|"tool"|"mesh", text, tool?, from?, ts, cut?}], before, size, status, prompts}`. Pass `before` back for older items (0 means the start). Pass `size` back as `known`; `{same: true}` means nothing new. Poll every 4 s while the screen is open, not in the background.
  - each of `prompts`: `{id, kind: "allow"|"question"|"look", ts, answered, shown}`. **`shown` is a JSON string.** Parse it for display (`{tool, input, agent, cwd}`; `agent` and `cwd` from 0.15.5) and keep the original string for hashing. **Show `agent` ("machine/name") and `cwd` (its folder) on the approval screen, from this string and not from the page you came from:** they are part of what Face ID signs. Show ALL of `input` for an allow, not only `command`. `look` can only be answered at its terminal.
- **prepare** → `{nonce, expires, sign}`, good for 2 minutes and one use:
  - `{action: "allow", prompt}`
  - `{action: "answer", prompt, picks: [{pick: [option numbers from 0], other: "typed"}]}`, one entry per question; exactly one choice unless `multiSelect`
  - `{action: "say", agent, text}` (up to 8000 characters)
  - `{action: "deny", prompt, note}`
- **act** `{nonce, signature}` → `{ok: true}`. The registry does what was prepared, whatever else is sent. 410: too late or no longer open; refresh. If the connection drops during `act` it may have worked: never repeat it by itself, reload the chat first.
- **deny** `{prompt}` → a plain no, unsigned. With a `note` it is refused: a reason instructs the agent, so it is signed.
- Lengths: a message over 8000 characters is refused; a reason is cut at 1000 and a typed `other` at 2000, so limit the fields or the hash will not match. "Trimmed" is JavaScript `trim()`.
- **push** `{token, topic, environment: "production"|"sandbox"}` → send on every start and when it changes; `{}` turns alerts off. Debug builds are sandbox; ad hoc builds are production.
- **unpair** `{}` → removes this phone; then delete both secrets.

## Before asking for Face ID

`sign` is base64 of this text. Rebuild it yourself and compare; if any line differs, stop and do not sign.

    claude-mesh-act-v1
    registry:<from pairing>
    device:<yours>
    action:<allow|answer|say|deny>
    target:<prompt id, or the agent for say>
    shown:<hex sha256 of the `shown` string you displayed; of "" for say>
    body:<hex sha256 of: "" for allow | the text, trimmed, for say | the note, trimmed, for deny | compact JSON of picks for answer>
    nonce:<from prepare>
    expires:<from prepare>

No newline at the end. For answers the JSON is `[{"pick":[1],"other":""}]`: keys in that order, no spaces, `other` always present and trimmed. Sign the decoded bytes: ECDSA P-256 with SHA-256 (hashed once, inside signing), DER, base64.

## Alerts

Payload: `{aps: {alert: {title: "<agent> needs you"}, sound, category, "thread-id"}, prompt, agent}`. Never any chat text. Categories `MESH_ALLOW`, `MESH_QUESTION`, `MESH_LOOK`. One is sent when a question has been open 20 s.

From 0.17.0 also `MESH_APPROVAL` ("needs your approval", `prompt` is the id of a row in `held`), `MESH_PIN` ("needs your decision", `prompt` is a pin id) and `MESH_ATTENTION` ("wants your attention", `prompt` is the id of a row in `held`). None of these is an open question in a chat: a tap should open the list of what is waiting. Rows in `held` may carry `self: true` (an agent asking approval for its own next step) or `notice: true` (nothing to approve). From one agent they come at least a minute apart, at most 12 an hour.

- `MESH_ALLOW` may carry a Deny action marked `authenticationRequired`, which calls `deny` with `prompt`. No Allow action: a tap opens that prompt in the app, where Face ID signs it.
- If Deny fails, say so in a local notification. Never leave the user believing it worked.

## Test vectors (these keys are for tests only)

ECDSA signatures differ each time: check that the ones here verify with your code, and that everything else matches exactly.

```json
{
 "secret_base64": "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
 "device": "0011223344556677",
 "registry": "8899aabbccddeeff",
 "private_scalar_hex": "0909090909090909090909090909090909090909090909090909090909090909",
 "key_spki_base64": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcTX6T9k6Cdzpi79oG0v89Q58DWNU5ir7C/8qNClheGXtTB8C3bkCPuVqVX5RXWqdxmwR8iCWDeWUM031iHdnJA==",
 "pair": {
  "code": "ABCDE-23456",
  "signed_text": "claude-mesh-pair-v1\ncode:ABCDE23456\nkey:0ca9bbe6c59d6a770f864ca136e378b35033297cef665289225f4357d1c2d744",
  "a_valid_signature_base64": "MEYCIQDtmK8hDP7I3UM2wYv9qG+K1fTgveWDu6tlTaL6nABdJQIhALPUjfgXsvgZfO8c68fzAAZCbtpDDdNAR3gpMYtsPT6R"
 },
 "request": {
  "path": "/app/v1/home",
  "time": 1798416000000,
  "nonce": "000102030405060708090a0b",
  "key_hex": "dbd22b05151675ae325549331690dd756e05365027b99b4d144de2878187dfd6",
  "aad": "claude-mesh-app-v1\n/app/v1/home\n0011223344556677\n1798416000000\n000102030405060708090a0b",
  "plaintext": "{}",
  "body_hex": "4582891836b570a9e07e2bfa91087268dfba"
 },
 "answer": {
  "status": 200,
  "nonce": "0c0d0e0f1011121314151617",
  "key_hex": "c6266980de0e7ee9d28e29b6ab279576dad0678363773bb075913d8adff036fc",
  "aad": "claude-mesh-app-v1\n000102030405060708090a0b\n200",
  "plaintext": "{\"ok\":true}",
  "body_hex": "b722d4915ae8a2863757a89dde8153669fdc71e323f88f701f4b13"
 },
 "act": {
  "shown": "{\"tool\":\"Bash\",\"input\":{\"command\":\"ls\"}}",
  "body": "",
  "signed_text": "claude-mesh-act-v1\nregistry:8899aabbccddeeff\ndevice:0011223344556677\naction:allow\ntarget:abababababababababababababababab\nshown:e5e32491bef347573d3140f0491f212260ac01a58331da03e7565e3ff97ad213\nbody:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\nnonce:cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd\nexpires:1798416000000",
  "a_valid_signature_base64": "MEUCIQDTxaMd5WoaZbGzjTB5Kme/ew8Krddb7u1nHWZ+e2UnlQIgHU+lRUH4G505n48X5a5qIvjQtKkIhFF4W2RsrRTDZNg="
 }
}
```
