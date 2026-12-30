'use strict';
/** Finished pins that have left the board. One file a month, one pin a line; `pin show` still finds them. */
const fs = require('fs'), path = require('path');

function createPinArchive(dir) {
  const months = () => { try { return fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d\.jsonl$/.test(f)).sort().reverse(); } catch { return []; } };
  return {
    /** Throws when it cannot write: the caller then keeps the pins. */
    put(pins) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.appendFileSync(path.join(dir, `${new Date().toISOString().slice(0, 7)}.jsonl`), pins.map((p) => `\n${p.id}\t${JSON.stringify(p)}\n`).join(''), { mode: 0o600 });
    },
    get(id) {
      if (!/^P\d+$/.test(id)) return null;
      for (const f of months()) {
        const s = fs.readFileSync(path.join(dir, f), 'utf8'), at = s.lastIndexOf(`\n${id}\t`); if (at < 0) continue;
        try { return JSON.parse(s.slice(at + id.length + 2, s.indexOf('\n', at + 1))); } catch { /* a line cut short by a full disk */ }
      }
      return null;
    },
  };
}
module.exports = { createPinArchive };
