const test = require('node:test');
const assert = require('node:assert');
const { periodStart, projectUsage, budgetStatus } = require('../src/shared/budget');
const { evaluateBudgets } = require('../src/main/notify');

const at = (m, d, h) => new Date(2026, m - 1, d, h).getTime();
const now = at(11, 25, 12); // Wednesday
const recs = [
  { ts: at(11, 22, 12), project: 'a', tokens: 1000, cost: 1 },
  { ts: at(11, 23, 1), project: 'a', tokens: 200, cost: 2 },
  { ts: at(11, 25, 1), project: 'a', tokens: 4, cost: 4 }
];

test('budget periods and tokens vs dollars', () => {
  assert.equal(periodStart('week', now), at(11, 23, 0));
  assert.equal(periodStart('day', now), at(11, 25, 0));
  const u = projectUsage(recs, now).get('a');
  assert.equal(budgetStatus('a', { amount: 408, unit: 'tokens', period: 'week' }, u, now).percent, 50);
  assert.equal(budgetStatus('a', { amount: 8, unit: 'usd', period: 'day' }, u, now).percent, 50);
});

test('budget rule fires once per period', () => {
  const st = (pct, ps) => [{ project: 'a', amount: 10, unit: 'usd', period: 'day', percent: pct, periodStart: ps }];
  const o = { thresholds: [80, 90] };
  let r = evaluateBudgets({}, st(85, 1), o);
  assert.equal(r.notifications.length, 1);
  r = evaluateBudgets(r.state, st(86, 1), o);
  assert.equal(r.notifications.length, 0);
  r = evaluateBudgets(r.state, st(85, 2), o);
  assert.equal(r.notifications.length, 1);
});
