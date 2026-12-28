#!/usr/bin/env node
'use strict';
/** SessionEnd hook — remove this session from the mesh roster. */
const cfg = require('../src/config.js').load();

const sock = process.env.CLAUDE_CODE_MESSAGING_SOCKET || '';
const pid  = sock.match(/(\d+)\.sock$/)?.[1] || String(process.ppid);
const { localSessions } = require('../src/discover.js');
const name = cfg.name || localSessions().find((x) => x.socket === sock)?.slug || String(pid);

require('../src/identity.js').call(cfg, '/deregister', { method: 'POST', body: JSON.stringify({ name }) }).catch(() => {}).finally(() => process.exit(0));
