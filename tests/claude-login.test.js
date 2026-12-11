// The Claude source without a subscription login: Claude Code used with an
// API key keeps the same logs, so that is usage only, not an error.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');
const { ClaudeSource } = require('../src/main/sources/claude');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-claude-login-'));
const logs = path.join(dir, 'projects');
fs.mkdirSync(logs);
const credFile = path.join(dir, '.credentials.json');
const source = opts => new ClaudeSource(new Store(), { credFile, logRoot: logs, ...opts });

test('no login but logs on disk: usage only, no error', async () => {
  fs.rmSync(credFile, { force: true });
  const src = source();
  await src.fetchLimits();
  const s = src.status();
  assert.equal(s.error, null);
  assert.match(s.note, /usage only/);
  assert.equal(s.plan, null);
  assert.deepEqual(src.st.limits, []);
});

test('no login and no logs: not logged in', async () => {
  fs.rmSync(credFile, { force: true });
  const src = source({ logRoot: path.join(dir, 'nothing-here') });
  await src.fetchLimits();
  assert.match(src.status().error, /not logged in/);
  assert.equal(src.status().note, null);
});

test('a login that appears later replaces the note', async () => {
  fs.rmSync(credFile, { force: true });
  const src = source();
  await src.fetchLimits();
  assert.ok(src.status().note);
  // an expired login: handled before any request is sent
  fs.writeFileSync(credFile, JSON.stringify({ claudeAiOauth: { accessToken: 'x', expiresAt: 1, subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' } }));
  await src.fetchLimits();
  assert.equal(src.status().note, null);
  assert.match(src.status().error, /login expired/);
  fs.rmSync(credFile, { force: true });
});
