'use strict';
/** time.js — dates and durations, written so an agent can use them: weekday, date, time and zone, and how long ago. */
const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
/** "Sun 27 Dec 2026, 21:54 GMT", in this machine's time zone (set TZ to change it). */
function stamp(ts = Date.now()) {
  const p = Object.fromEntries(DAY.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.timeZoneName}`;
}
/** "under a minute", "42 min", "5 h 10 min", "3 d 4 h". */
function span(ms) {
  const m = Math.floor(Math.max(0, ms) / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : h < 24 ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
}
const when = (ts, now = Date.now()) => `${stamp(ts)} (${span(now - ts)} ago)`;
module.exports = { stamp, span, when };
