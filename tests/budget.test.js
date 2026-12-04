const test = require('node:test');
const assert = require('node:assert');
const { normalizeBudget, periodStart, projectUsage, budgetStatus, budgetStatuses } = require('../src/shared/budget');
const { evaluateBudgets, markReached } = require('../src/main/notify');
const { DEFAULTS, normalize, applyChange } = require('../src/main/settings');

const at = (m, d, h, min = 0) => new Date(2026, m - 1, d, h, min).getTime();
const now = at(11, 25, 12); // Wednesday 25 Nov 2026, noon
const recs = [
  { ts: at(11, 22, 23, 59), project: 'a', tokens: 1000, cost: 1 }, // Sunday: last week
  { ts: at(11, 23, 0), project: 'a', tokens: 200, cost: 2 },       // Monday 00:00: this week
  { ts: at(11, 24, 23, 59), project: 'a', tokens: 100, cost: 3 },  // yesterday
  { ts: at(11, 25, 0), project: 'a', tokens: 4, cost: 4 },         // today 00:00
  { ts: at(11, 25, 11), project: 'b', tokens: 50, cost: 0.5 },
  { ts: at(11, 25, 13), project: 'a', tokens: 9999, cost: 99 }     // after now: ignored
];

test('periods start at local midnight and on Monday', () => {
  assert.equal(periodStart('day', now), at(11, 25, 0));
  assert.equal(periodStart('week', now), at(11, 23, 0));
  // Monday itself, and Sunday late: the week of the Monday before
  assert.equal(periodStart('week', at(11, 23, 0)), at(11, 23, 0));
  assert.equal(periodStart('week', at(11, 29, 23, 59)), at(11, 23, 0));
  assert.equal(periodStart('week', at(11, 22, 23, 59)), at(11, 16, 0));
  // a week across a month end
  assert.equal(periodStart('week', at(12, 2, 9)), at(11, 30, 0));
});

test('usage per project for the day and the week, boundaries included', () => {
  const u = projectUsage(recs, now);
  assert.deepEqual(u.get('a'), { day: { tokens: 4, cost: 4 }, week: { tokens: 304, cost: 9 } });
  assert.deepEqual(u.get('b'), { day: { tokens: 50, cost: 0.5 }, week: { tokens: 50, cost: 0.5 } });
  // at midnight the day starts empty, the week keeps going
  const mid = projectUsage(recs, at(11, 26, 0)).get('a');
  assert.equal(mid.day.tokens, 0);
  assert.equal(mid.week.tokens, 304 + 9999);
});

test('tokens budgets count tokens, dollar budgets count API cost', () => {
  const u = projectUsage(recs, now).get('a');
  const tw = budgetStatus('a', { amount: 608, unit: 'tokens', period: 'week' }, u, now);
  assert.equal(tw.used, 304); assert.equal(tw.percent, 50); assert.equal(tw.periodStart, at(11, 23, 0));
  const dd = budgetStatus('a', { amount: 8, unit: 'usd', period: 'day' }, u, now);
  assert.equal(dd.used, 4); assert.equal(dd.percent, 50); assert.equal(dd.periodStart, at(11, 25, 0));
  assert.equal(budgetStatus('a', { amount: 3, unit: 'usd', period: 'week' }, u, now).percent, 300);
  // a project with no use yet: 0 %
  assert.equal(budgetStatus('z', { amount: 10, unit: 'usd', period: 'day' }, undefined, now).percent, 0);
  // invalid budgets drop out
  const all = budgetStatuses({ a: { amount: 8, unit: 'usd', period: 'day' }, b: { amount: -1, unit: 'usd', period: 'day' } }, projectUsage(recs, now), now);
  assert.deepEqual(all.map(s => s.project), ['a']);
});

test('budgets are validated', () => {
  assert.equal(normalizeBudget(null), null);
  assert.equal(normalizeBudget({ amount: 0, unit: 'usd', period: 'day' }), null);
  assert.equal(normalizeBudget({ amount: 5, unit: 'eur', period: 'day' }), null);
  assert.equal(normalizeBudget({ amount: 5, unit: 'usd', period: 'month' }), null);
  assert.equal(normalizeBudget({ amount: 'x', unit: 'usd', period: 'day' }), null);
  assert.deepEqual(normalizeBudget({ amount: '1500.4', unit: 'tokens', period: 'week' }), { amount: 1500, unit: 'tokens', period: 'week' });
  assert.deepEqual(normalizeBudget({ amount: 2.345, unit: 'usd', period: 'day' }), { amount: 2.35, unit: 'usd', period: 'day' });
});

test('budgets in the settings file: kept when valid, dropped when not, set and removed', () => {
  assert.deepEqual(DEFAULTS.budgets, {});
  assert.deepEqual(normalize({}).budgets, {});
  const s = normalize({ budgets: { a: { amount: 5, unit: 'usd', period: 'day' }, b: { amount: 5, unit: 'x', period: 'day' }, '': { amount: 1, unit: 'usd', period: 'day' } } });
  assert.deepEqual(s.budgets, { a: { amount: 5, unit: 'usd', period: 'day' } });
  assert.deepEqual(normalize({ budgets: [1, 2] }).budgets, {});
  assert.equal(applyChange(s, 'budget:b', { amount: 1000, unit: 'tokens', period: 'week' }), true);
  assert.deepEqual(s.budgets.b, { amount: 1000, unit: 'tokens', period: 'week' });
  assert.equal(applyChange(s, 'budget:b', { amount: -3, unit: 'tokens', period: 'week' }), false);
  assert.equal(applyChange(s, 'budget:a', null), true);
  assert.deepEqual(Object.keys(s.budgets), ['b']);
  assert.equal(applyChange(s, 'budget:a', null), false);
  assert.equal(applyChange(s, 'budget:__proto__', { amount: 1, unit: 'usd', period: 'day' }), false);
});

const st = (pct, ps, project = 'a') => ({ project, amount: 10, unit: 'usd', period: 'day', percent: pct, periodStart: ps });
const o = { thresholds: [80, 90, 100] };

test('budget rule: fires once per threshold, not again until the next period', () => {
  let r = evaluateBudgets({}, [st(50, 1)], o);
  assert.equal(r.notifications.length, 0);
  r = evaluateBudgets(r.state, [st(85, 1)], o);
  assert.equal(r.notifications.length, 1);
  assert.equal(r.notifications[0].level, 80);
  assert.equal(r.notifications[0].kind, 'budget');
  r = evaluateBudgets(r.state, [st(86, 1)], o);
  assert.equal(r.notifications.length, 0);
  r = evaluateBudgets(r.state, [st(91, 1)], o);
  assert.deepEqual(r.notifications.map(n => n.level), [90]);
  r = evaluateBudgets(r.state, [st(95, 1)], o);
  assert.equal(r.notifications.length, 0);
  // next period: the same threshold notifies again, once
  r = evaluateBudgets(r.state, [st(85, 2)], o);
  assert.deepEqual(r.notifications.map(n => n.level), [80]);
  r = evaluateBudgets(r.state, [st(85, 2)], o);
  assert.equal(r.notifications.length, 0);
});

test('budget rule: thresholds crossed at once share one notification; per project; dollars vs tokens text', () => {
  let r = evaluateBudgets({}, [st(120, 1), { ...st(95, 1, 'b'), unit: 'tokens', amount: 2e6, period: 'week' }], o);
  assert.equal(r.notifications.length, 2);
  const [a, b] = r.notifications;
  assert.equal(a.level, 100); assert.match(a.title, /over its budget/); assert.match(a.body, /daily budget of \$10\.00/);
  assert.equal(b.level, 90); assert.match(b.body, /weekly budget of 2,000,000 tokens/);
  assert.deepEqual(r.state.a.sent, [80, 90, 100]);
  r = evaluateBudgets(r.state, [st(130, 1), st(99, 1, 'b')], o);
  assert.equal(r.notifications.length, 0);
  // budget removed: the project leaves the state
  r = evaluateBudgets(r.state, [st(130, 1)], o);
  assert.deepEqual(Object.keys(r.state), ['a']);
});

test('budget rule: repeated evaluation with a jittering percent, saved and loaded, fires each threshold once per period', () => {
  const opts = { thresholds: [50, 75] };
  let state = {};
  const sent = [];
  const day1 = at(11, 25, 0), day2 = at(11, 26, 0);
  for (let i = 0; i < 400; i++) {
    const ps = i < 300 ? day1 : day2;
    const base = i < 300 ? Math.min(95, i / 3) : Math.min(60, (i - 300) / 1.5);
    const pct = Math.max(0, base + (i % 2 ? 0.8 : -0.9)); // usage recounted, cache reads toggled: small jitter
    const r = evaluateBudgets(state, [st(pct, ps)], opts);
    state = JSON.parse(JSON.stringify(r.state)); // the state goes through settings.json
    sent.push(...r.notifications.map(n => `${n.level}@${ps === day1 ? 1 : 2}`));
  }
  assert.deepEqual(sent, ['50@1', '75@1', '50@2']);
});

test('budget rule: only the thresholds switched on in settings; one switched on later is not announced late', () => {
  let r = evaluateBudgets({}, [st(85, 1)], { thresholds: [90] });
  assert.equal(r.notifications.length, 0);
  r = evaluateBudgets(r.state, [st(85, 1)], { thresholds: [] });
  assert.equal(r.notifications.length, 0);
  const state = markReached(r.state, 80);
  r = evaluateBudgets(state, [st(86, 1)], { thresholds: [80, 90] });
  assert.equal(r.notifications.length, 0);
  r = evaluateBudgets(r.state, [st(90, 1)], { thresholds: [80, 90] });
  assert.deepEqual(r.notifications.map(n => n.level), [90]);
});
