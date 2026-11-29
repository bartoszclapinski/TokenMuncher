const test = require('node:test');
const assert = require('node:assert/strict');
const { searchSessions, normalizeQuery, dayStart, PAGE } = require('../src/shared/session-search');
const { Aggregator } = require('../src/main/aggregate');
const { Store } = require('../src/main/store');
const { displayName } = require('../src/main/pricing');

const at = (day, h = 0, m = 0) => new Date(2026, 10, day, h, m).getTime(); // November 2026, local time
const rec = (sid, ts, project, model, total, cost, cr = 0) => ({ sid, ts, provider: sid.split(':')[0], project, model, total, cost, cr });
const ses = (sid, project, model, lastTs, extra) => ({ sid, provider: sid.split(':')[0], project, app: 'x', model, lastTs, lastAction: '', ...extra });

const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';
const sessions = [
  ses('claude:a', 'web-shop', OPUS, at(2, 12), { lastAction: 'Edit secret.ts' }),
  ses('claude:b', 'api', SONNET, at(10, 10)),
  ses('cursor:c', 'web-shop', 'auto', at(10, 9), { lastAction: 'Fix Checkout form' }),
  ses('codex:d', 'api', 'gpt-5', at(20, 8))
];
const records = [
  rec('claude:a', at(1, 10), 'web-shop', OPUS, 100, 5, 60),
  rec('claude:a', at(2, 12), 'web-shop', SONNET, 200, 1, 190), // 26 h after the first
  rec('claude:b', at(10, 8), 'api', SONNET, 900, 2),
  rec('claude:b', at(10, 10), 'api', SONNET, 100, 1),
  rec('cursor:c', at(10, 9), 'web-shop', 'auto', 500, 0.5),
  rec('codex:d', at(20, 7), 'api', 'gpt-5', 50, 9),
  rec('codex:d', at(20, 8), 'api', 'gpt-5', 50, 1)
];
const run = (q, opts) => searchSessions(records, sessions, q, { displayName, ...opts });
const ids = (q, opts) => run(q, opts).rows.map(r => r.sid);

test('no filters: every session in the store, the newest first', () => {
  assert.deepEqual(ids({}), ['codex:d', 'claude:b', 'cursor:c', 'claude:a']);
  assert.deepEqual(ids(undefined), ids({}));
});

test('project, model and tool filters', () => {
  assert.deepEqual(ids({ project: 'web-shop' }), ['cursor:c', 'claude:a']);
  assert.deepEqual(ids({ model: 'opus 5.5' }), ['claude:a']);
  assert.deepEqual(ids({ model: 'sonnet 5.5' }), ['claude:b', 'claude:a'], 'also a session that used it for a part');
  assert.deepEqual(ids({ tool: 'claude' }), ['claude:b', 'claude:a']);
  assert.deepEqual(ids({ tool: 'nope' }), []);
});

test('date range: local days, both ends included', () => {
  assert.deepEqual(ids({ from: '2026-11-10', to: '2026-11-10' }), ['claude:b', 'cursor:c']);
  assert.deepEqual(ids({ from: '2026-11-11' }), ['codex:d']);
  assert.deepEqual(ids({ to: '2026-11-01' }), ['claude:a'], 'overlaps the range');
  assert.deepEqual(ids({ from: '2026-11-12', to: '2026-11-10' }), []);
  const edge = [rec('claude:b', at(10), 'api', SONNET, 1, 1), rec('codex:d', at(11), 'api', 'gpt-5', 1, 1)];
  const found = searchSessions(edge, sessions.filter(s => ['claude:b', 'codex:d'].includes(s.sid)), { from: '2026-11-10', to: '2026-11-10' });
  assert.deepEqual(found.rows.map(r => r.sid), ['claude:b'], 'midnight belongs to the day it starts');
});

test('combined filters apply together, to the same response', () => {
  assert.deepEqual(ids({ project: 'web-shop', tool: 'cursor', from: '2026-11-05' }), ['cursor:c']);
  assert.deepEqual(ids({ project: 'api', model: 'sonnet 5.5', tool: 'claude', from: '2026-11-10', to: '2026-11-10', text: '10:00' }), ['claude:b']);
  assert.deepEqual(ids({ project: 'api', tool: 'cursor' }), []);
  // claude:a used opus on the 1st and sonnet on the 2nd
  assert.deepEqual(ids({ model: 'opus 5.5', from: '2026-11-02' }), []);
  assert.deepEqual(ids({ model: 'sonnet 5.5', to: '2026-11-02' }), ['claude:a']);
});

test('a match shows the numbers of the whole session', () => {
  const [a] = run({ model: 'opus 5.5' }).rows;
  assert.equal(a.tokens, 300);
  assert.equal(a.cost, 6);
  assert.equal(a.duration, 26 * 3600e3);
  assert.deepEqual(a.models, ['opus 5.5', 'sonnet 5.5']);
});

test('sorts by tokens, cost and duration, both ways', () => {
  assert.deepEqual(ids({ sort: 'tokens' }), ['claude:b', 'cursor:c', 'claude:a', 'codex:d']);
  assert.deepEqual(ids({ sort: 'cost' }), ['codex:d', 'claude:a', 'claude:b', 'cursor:c']);
  assert.deepEqual(ids({ sort: 'duration' }), ['claude:a', 'claude:b', 'codex:d', 'cursor:c']);
  for (const sort of ['tokens', 'cost', 'duration']) assert.deepEqual(ids({ sort, dir: 'asc' }), ids({ sort }).reverse());
  assert.deepEqual(ids({ sort: 'cost', tool: 'claude' }), ['claude:a', 'claude:b'], 'with a filter');
});

test('equal values keep a fixed order: the newest first', () => {
  const same = records.map(r => ({ ...r, total: 1, cost: 0 }));
  const order = dir => searchSessions(same, sessions, { sort: 'cost', dir }).rows.map(r => r.sid);
  assert.deepEqual(order('desc'), ['codex:d', 'claude:b', 'cursor:c', 'claude:a']);
  assert.deepEqual(order('asc'), order('desc'));
});

test('tokens follow the cache-read setting, also for sorting', () => {
  assert.equal(run({ model: 'opus 5.5' }, { countCacheReads: false }).rows[0].tokens, 50);
  assert.deepEqual(ids({ sort: 'tokens' }, { countCacheReads: false }), ['claude:b', 'cursor:c', 'codex:d', 'claude:a']);
});

test('text: Cursor titles, otherwise project and time', () => {
  assert.deepEqual(ids({ text: 'checkout' }), ['cursor:c']);
  assert.deepEqual(ids({ text: 'form FIX' }), ['cursor:c'], 'all words, any order and case');
  assert.deepEqual(ids({ text: 'shop' }), ['cursor:c', 'claude:a']);
  assert.deepEqual(ids({ text: '2026-11-20 07:00' }), ['codex:d']);
  assert.deepEqual(ids({ text: 'secret' }), [], "other tools' last action is not a title");
  assert.equal(run({ tool: 'claude' }).rows[0].title, '');
});

test('a session that moved between projects is found under each of them', () => {
  const moved = [...records, rec('claude:a', at(2, 13), 'docs', OPUS, 1, 1)];
  const r = searchSessions(moved, sessions, { project: 'docs' });
  assert.deepEqual(r.rows.map(x => [x.sid, x.project, x.projects]), [['claude:a', 'web-shop', ['web-shop', 'docs']]]);
});

test('hidden sources are left out, of the choices too', () => {
  const r = run({}, { hidden: new Set(['cursor', 'codex']) });
  assert.deepEqual(r.rows.map(x => x.sid), ['claude:b', 'claude:a']);
  assert.deepEqual(r.tools, ['claude']);
  assert.ok(!r.models.includes('auto'));
});

test('the choices come from all sessions, not only the found ones', () => {
  const r = run({ project: 'api', tool: 'codex' });
  assert.deepEqual(r.projects, ['api', 'web-shop']);
  assert.deepEqual(r.models, ['auto', 'gpt-5', 'opus 5.5', 'sonnet 5.5']);
  assert.deepEqual(r.tools, ['claude', 'codex', 'cursor']);
});

test('a session without records counts at its last time; records of unknown sessions are skipped', () => {
  const r = searchSessions([rec('claude:gone', at(5), 'x', OPUS, 1, 1)], [ses('claude:e', 'api', OPUS, at(5))], { from: '2026-11-05', to: '2026-11-05', project: 'api' }, { displayName });
  assert.deepEqual(r.rows.map(x => [x.sid, x.tokens, x.duration, x.end, x.models]), [['claude:e', 0, 0, at(5), ['opus 5.5']]]);
});

test('limit pages the rows, total counts all of them', () => {
  const many = Array.from({ length: PAGE + 5 }, (_, i) => ses('claude:' + i, 'p', OPUS, at(1) + i));
  const r = q => searchSessions([], many, q);
  assert.equal(r({}).rows.length, PAGE);
  assert.equal(r({}).total, PAGE + 5);
  assert.equal(r({ limit: PAGE * 2 }).rows.length, PAGE + 5);
});

test('does not change its input', () => {
  const before = JSON.stringify([records, sessions]);
  run({ sort: 'cost', text: 'shop' });
  assert.equal(JSON.stringify([records, sessions]), before);
});

test('queries and days of any shape are safe', () => {
  for (const q of [null, 5, 'x', [], { text: 5, sort: 'evil', dir: 1, limit: -1, from: 'yesterday' }]) {
    assert.deepEqual(normalizeQuery(q).sort, 'last');
    assert.equal(ids(q).length, 4);
  }
  assert.equal(dayStart('2026-02-31'), null);
  assert.equal(dayStart('2026-11-30', 1), new Date(2026, 11, 1).getTime());
});

test('Aggregator.searchSessions: the whole store, and the same numbers as the details', () => {
  const now = Date.now(), S = new Store();
  const add = (sid, ts, total, cost) => {
    const s = S.session(sid, { provider: 'claude', project: 'p', app: 'Claude Code', model: OPUS });
    s.lastTs = Math.max(s.lastTs, ts);
    S.addRecord(sid + ts, { ts, provider: 'claude', sid, project: 'p', app: 'Claude Code', model: OPUS, fam: 'opus', in: total, out: 0, cr: 0, cw: 0, total, cost });
  };
  add('claude:new', now - 60e3, 10, 1);
  add('claude:old', now - 7 * 86400e3, 20, 2); // days before the live view's 5 h
  add('claude:old', now - 7 * 86400e3 + 600e3, 30, 3);
  const src = { id: 'claude', enabled: true, status: () => ({ id: 'claude' }), limits: () => [] };
  const agg = new Aggregator(S, [src]);
  const r = agg.searchSessions({ sort: 'tokens' }, now);
  assert.deepEqual(r.rows.map(x => x.sid), ['claude:old', 'claude:new']);
  for (const row of r.rows) {
    const d = agg.sessionDetails(row.sid, now);
    assert.deepEqual([row.tokens, row.cost, row.start, row.end, row.model], [d.tokens, d.cost, d.start, d.end, d.model]);
  }
  src.off = true;
  assert.equal(agg.searchSessions({}, now).total, 0);
});
