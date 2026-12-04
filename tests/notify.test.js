const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/main/notify');

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const HOUR = 3600e3;
const lim = (o = {}) => ({ key: 'claude:session', provider: 'claude', kind: 'session', name: '5h window', percent: 10, est: 10, v: 0, resetsAt: NOW + 2 * HOUR, ...o });
const run = (state, limits, now = NOW) => evaluate(state, limits, now);

test('nothing below 80%', () => {
  const r = run({}, [lim({ est: 79.9 })]);
  assert.equal(r.notifications.length, 0);
});

test('crossing 80% notifies once per window', () => {
  let r = run({}, [lim({ est: 81 })]);
  assert.equal(r.notifications.length, 1);
  assert.equal(r.notifications[0].level, 80);
  r = run(r.state, [lim({ est: 85 })]);
  assert.equal(r.notifications.length, 0);
});

test('jumping past several thresholds sends only the highest', () => {
  const r = run({}, [lim({ est: 95 })]);
  assert.equal(r.notifications.length, 1);
  assert.equal(r.notifications[0].level, 90);
  assert.deepEqual(r.state['claude:session'].sent, [80, 90]);
});

test('100% says limit reached, but only when the server reports it', () => {
  let r = run({}, [lim({ est: 100, percent: 95 })]);
  assert.equal(r.notifications[0].level, 90);
  r = run(r.state, [lim({ est: 100, percent: 100 })]);
  assert.match(r.notifications[0].title, /limit reached/);
});

test('reset time shifting or briefly missing keeps the window', () => {
  let r = run({}, [lim({ est: 85 })]);
  r = run(r.state, [lim({ est: 86, resetsAt: NOW + 3 * HOUR })]);   // server moved the reset
  assert.equal(r.notifications.length, 0);
  assert.equal(r.state['claude:session'].resetsAt, NOW + 3 * HOUR);
  r = run(r.state, [lim({ est: 86, resetsAt: null })]);             // one poll without a date
  assert.equal(r.notifications.length, 0);
  r = run(r.state, [lim({ est: 87, resetsAt: NOW + 3 * HOUR })]);
  assert.equal(r.notifications.length, 0);
  assert.deepEqual(r.state['claude:session'].sent, [80]);
});

test('limit without a reset date starts over after a big drop', () => {
  const nodate = o => lim({ key: 'copilot:chat', kind: 'monthly', resetsAt: null, ...o });
  let r = run({}, [nodate({ est: 85, percent: 85 })]);
  r = run(r.state, [nodate({ est: 5, percent: 5 })]);
  assert.equal(r.notifications[0].kind, 'reset');
  r = run(r.state, [nodate({ est: 82, percent: 82 })]);
  assert.equal(r.notifications[0].level, 80);
});

test('reset that happened while the app was closed is not announced', () => {
  const r0 = run({}, [lim({ est: 92 })]);
  const days = NOW + 3 * 24 * HOUR;
  const r = run(r0.state, [lim({ est: 12, resetsAt: days + 2 * HOUR })], days);
  assert.equal(r.notifications.length, 0);
  assert.deepEqual(r.state['claude:session'].sent, []);
});

test('stale reading whose reset time already passed is skipped', () => {
  const r0 = run({}, [lim({ est: 92 })]);
  const later = NOW + 2 * HOUR + 1000;
  const r = run(r0.state, [lim({ est: 92 })], later);   // same old resetsAt, now in the past
  assert.equal(r.notifications.length, 0);
  assert.equal(r.state['claude:session'], r0.state['claude:session']);
});

test('reset jitter under 5 min is the same window', () => {
  let r = run({}, [lim({ est: 85 })]);
  r = run(r.state, [lim({ est: 86, resetsAt: NOW + 2 * HOUR + 400 })]);
  assert.equal(r.notifications.length, 0);
});

test('reset after a busy window notifies, then thresholds start over', () => {
  let r = run({}, [lim({ est: 92 })]);
  const later = NOW + 2 * HOUR + 1000;
  r = run(r.state, [lim({ est: 0, percent: 0, resetsAt: later + 5 * HOUR })], later);
  assert.equal(r.notifications.length, 1);
  assert.equal(r.notifications[0].kind, 'reset');
  r = run(r.state, [lim({ est: 81, resetsAt: later + 5 * HOUR })], later);
  assert.equal(r.notifications[0].level, 80);
});

test('reset of a quiet window stays silent', () => {
  let r = run({}, [lim({ est: 40 })]);
  const later = NOW + 2 * HOUR + 1000;
  r = run(r.state, [lim({ est: 0, resetsAt: later + 5 * HOUR })], later);
  assert.equal(r.notifications.length, 0);
});

test('window that stopped (resetsAt becomes null) counts as a reset', () => {
  let r = run({}, [lim({ est: 88 })]);
  const later = NOW + 2 * HOUR + 1000;
  r = run(r.state, [lim({ est: 0, percent: 0, resetsAt: null })], later);
  assert.equal(r.notifications[0].kind, 'reset');
});

test('forecast fires when the limit runs out within 30 min, before reset', () => {
  // 75% used, burning 1%/min -> 25% left lasts 25 min, reset is 2 h away
  const r = run({ 'claude:session': { resetsAt: NOW + 2 * HOUR, sent: [], forecast: false, peak: 75 } },
    [lim({ est: 75, v: 1 / 60 })]);
  const f = r.notifications.find(n => n.kind === 'forecast');
  assert.ok(f, 'forecast expected');
  assert.match(f.title, /~25 min/);
  const again = run(r.state, [lim({ est: 76, v: 1 / 60 })]);
  assert.equal(again.notifications.filter(n => n.kind === 'forecast').length, 0);
});

test('no forecast when reset comes first, when early in window, or for weekly limits', () => {
  assert.equal(run({}, [lim({ est: 75, v: 1 / 60, resetsAt: NOW + 10 * 60e3 })]).notifications.length, 0);
  assert.equal(run({}, [lim({ est: 40, v: 10 / 60 })]).notifications.length, 0);
  const weekly = lim({ key: 'claude:weekly', kind: 'weekly', name: 'weekly', est: 75, v: 1 / 60, resetsAt: NOW + 3 * 24 * HOUR });
  assert.equal(run({}, [weekly]).notifications.length, 0);
});

test('limits are tracked independently', () => {
  const r = run({}, [lim({ est: 81 }), lim({ key: 'cursor:auto', provider: 'cursor', kind: 'monthly', name: 'auto + composer', est: 91 })]);
  assert.deepEqual(r.notifications.map(n => n.level), [80, 90]);
});

// ── T-007: notifications that came back again and again ──
// A realistic run: one reading every 30 s over a whole 5 h window, the estimate
// jittering around a rising percent, the server's reset time drifting a little
// (by up to 3 min, under the 5 min that counts as the same window), then the
// next window. Each threshold must be announced once, the reset once.
test('a whole window of jittering readings announces each threshold once', () => {
  const start = NOW, end = NOW + 5 * HOUR, step = 30e3;
  const opts = { thresholds: [50, 75] };
  let state = {};
  const sent = [];
  let i = 0;
  for (let t = start; t < end + 10 * 60e3; t += step, i++) {
    const inWindow = t < end;
    const base = inWindow ? Math.min(90, ((t - start) / (end - start)) * 95) : 2;
    const est = Math.max(0, base + (i % 3 === 0 ? 0.6 : i % 3 === 1 ? -0.7 : 0.2)); // estimate jitter
    const drift = inWindow ? ((i % 7) - 3) * 60e3 : 0;                                 // reset time drift, up to ±3 min
    const resetsAt = inWindow ? end + drift : end + 5 * HOUR;
    const r = evaluate(state, [lim({ est, percent: Math.floor(base), resetsAt, windowSec: 5 * 3600 })], t, opts);
    state = r.state;
    sent.push(...r.notifications);
  }
  assert.deepEqual(sent.filter(n => n.kind === 'threshold').map(n => n.level), [50, 75]);
  assert.equal(sent.filter(n => n.kind === 'reset').length, 1);
});

test('readings in the last minute of a window do not start it over', () => {
  const opts = { thresholds: [50, 75] };
  const end = NOW + 2 * HOUR;
  let r = evaluate({}, [lim({ est: 78, percent: 78, resetsAt: end })], NOW, opts);
  assert.equal(r.notifications.length, 1);
  const repeats = [];
  for (let t = end - 60e3; t < end; t += 5e3) { // the old window is still on, the server says so
    r = evaluate(r.state, [lim({ est: 78.4, percent: 78, resetsAt: end })], t, opts);
    repeats.push(...r.notifications);
  }
  assert.deepEqual(repeats, []);
  r = evaluate(r.state, [lim({ est: 1, percent: 1, resetsAt: end + 5 * HOUR })], end + 5e3, opts);
  assert.deepEqual(r.notifications.map(n => n.kind), ['reset']);
});

test('limit without a reset date: an estimate running ahead of the server does not start it over', () => {
  // Monthly limit, no reset date. The estimate runs ahead between fetches,
  // a fresh fetch pulls it back to the server's percent: same month.
  const opts = { thresholds: [50, 75] };
  const nodate = o => lim({ key: 'copilot:premium', provider: 'copilot', kind: 'monthly', name: 'premium', resetsAt: null, ...o });
  let state = {};
  const sent = [];
  const readings = [[30, 30], [45, 30], [62, 30], [31, 31], [48, 31], [58, 31], [32, 32], [55, 32], [33.2, 33], [52, 33]];
  for (const [est, percent] of readings) {
    const r = evaluate(state, [nodate({ est, percent })], NOW, opts);
    state = r.state;
    sent.push(...r.notifications);
  }
  assert.deepEqual(sent.map(n => n.level), [50]);
});
