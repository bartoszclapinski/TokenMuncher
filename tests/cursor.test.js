// Cursor requests with non-Claude models (Codex / GPT picked in Cursor): kept
// under their own model name and never priced at Claude rates.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store, startOfDay } = require('../src/main/store');
const { Aggregator } = require('../src/main/aggregate');
const { CursorSource } = require('../src/main/sources/cursor');
const { priceOf, costOf, costOpenAI, hasClaudePrice, isOpenAI } = require('../src/main/pricing');
const { cacheWriteCost } = require('../src/main/cache-stats');

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'none' })}.${b64({ sub: 'auth0|user_1' })}.sig`;

// A CursorSource with a fake state database and a fake cursor.com.
function source(events) {
  const S = new Store();
  const now = Date.now();
  const src = new CursorSource(S, {
    getJson: async (url, opts) => {
      const ep = url.split('/').pop();
      if (ep === 'get-current-period-usage') {
        return {
          status: 200,
          json: { billingCycleStart: String(now - 86400e3), billingCycleEnd: String(now + 86400e3), planUsage: { autoPercentUsed: 1, apiPercentUsed: 2 }, autoBucketModels: ['auto'] }
        };
      }
      if (ep === 'get-filtered-usage-events') return { status: 200, json: { usageEventsDisplay: JSON.parse(opts.body).page === 1 ? events : [] } };
      return { status: 404 };
    }
  });
  src.readAuth = () => ({ token: TOKEN, membership: 'pro' });
  src.readMeta = ids => { for (const id of ids) src.meta.set(id, { project: 'proj', title: 'fix it', ctx: 0, ctxMax: 0, readAt: Date.now() }); };
  return { S, src };
}

test('Cursor requests with Codex and GPT models are recorded and shown under their model', async () => {
  const now = Date.now();
  const ts = Math.max(now - 60e3, startOfDay(now) + 1);
  const ev = (id, model, cents, t) => ({
    usageEventId: id, timestamp: String(t), model, conversationId: 'c1',
    tokenUsage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, cacheWriteTokens: 0, totalCents: cents }
  });
  // newest first, as cursor.com sends them
  const { S, src } = source([ev('e3', 'claude-sonnet-4-5', 3, ts + 2), ev('e2', 'gpt-5', 2, ts + 1), ev('e1', 'gpt-5.1-codex', 1.5, ts)]);
  await src.poll();
  assert.equal(src.st.error, null);

  const recs = S.records.filter(r => r.provider === 'cursor');
  assert.deepEqual(recs.map(r => r.model), ['gpt-5.1-codex', 'gpt-5', 'claude-sonnet-4-5']);
  const codex = recs[0];
  assert.equal(codex.fam, 'cursor');
  assert.equal(codex.bucket, 'api');
  assert.equal(codex.total, 6200);
  assert.equal(codex.cost, 0.015, "Cursor's own charge, not a Claude price");

  const agg = new Aggregator(S, [src]);
  const snap = agg.snapshot(true);
  const models = Object.fromEntries(snap.models.map(m => [m.name, m.tokens]));
  assert.deepEqual(models, { 'gpt-5.1-codex': 6200, 'gpt-5': 6200, 'sonnet 4.5': 6200 }, 'each under its own name, nothing in "other"');
  assert.ok(snap.models.every(m => m.fam === 'cursor'));
  const det = agg.sessionDetails('cursor:c1');
  assert.deepEqual(det.models.map(m => m.name).sort(), ['gpt-5', 'gpt-5.1-codex', 'sonnet 4.5']);
  const codexRow = det.models.find(m => m.name === 'gpt-5.1-codex');
  assert.equal(codexRow.cost, 0.015);
});

test('Codex and GPT models get OpenAI prices, not Claude ones', () => {
  for (const m of ['gpt-5', 'gpt-5.1-codex', 'gpt-5-codex', 'gpt-5.1-codex-max', 'gpt-5-mini', 'o3', 'codex-mini-latest']) {
    assert.ok(isOpenAI(m), m);
    assert.equal(hasClaudePrice(m), false, m);
    assert.equal(cacheWriteCost(m, 10000), null, `${m}: no made-up cache write price`);
  }
  // GPT-5: $1.25 in, $10 out, $0.125 cached input; the old fallback was $3 / $15 (Sonnet)
  assert.deepEqual(priceOf('gpt-5.1-codex'), { in: 1.25, out: 10, cr: 0.125 });
  assert.deepEqual(priceOf('gpt-5-mini'), { in: 0.25, out: 2, cr: 0.025 });
  const u = { in: 1e6, out: 1e6, cr: 1e6, cw5: 0, cw1: 0 };
  assert.equal(costOf('gpt-5.1-codex', u), costOpenAI('gpt-5.1-codex', u));
  assert.equal(costOf('codex-mini-latest', u), costOpenAI('gpt-5', u));
  // Claude models are untouched
  for (const m of ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-4.5-sonnet']) assert.equal(isOpenAI(m), false, m);
  const sonnet = priceOf('claude-sonnet-4-5');
  assert.deepEqual([sonnet.in, sonnet.out, Math.round(sonnet.cr * 100) / 100], [3, 15, 0.3]);
});

test('tokenKind tells a usable token from one Cursor keeps encrypted', () => {
  const { tokenKind } = require('../src/main/sources/cursor');
  assert.equal(tokenKind(TOKEN), 'jwt');
  assert.equal(tokenKind('secret-store-prefix:v1:QUJDRA+/ZWZn=='), 'encrypted');
  assert.equal(tokenKind('not a token'), 'unknown');
  assert.equal(tokenKind(''), 'unknown');
  assert.equal(tokenKind(null), 'unknown');
});

test('an encrypted Cursor login shows a clear message, keeps the plan and sends nothing', async () => {
  const { src } = source([]);
  let calls = 0;
  src.getJson = async () => { calls++; return { status: 200, json: {} }; };
  src.readAuth = () => ({ token: 'secret-store-prefix:v1:QUJDRA==', membership: 'pro' });
  await src.poll();
  assert.match(src.st.error, /encrypts its login/);
  assert.equal(src.st.plan.name, 'Pro');
  assert.equal(calls, 0, 'no request to cursor.com');
  assert.equal(src.diagnostics().tokenFormat, 'encrypted');
});
