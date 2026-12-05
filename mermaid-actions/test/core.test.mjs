// node --test mermaid-actions/test/core.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { register, run, parseClicks, parseStatus, nodeIdOf, checkStatus } from '../mermaid-actions.js';

const ctx = () => { const t = []; return { toasts: t, toast: m => t.push(m), doc: {}, root: {} }; };

test('parseClicks keeps only action: targets, with tooltip, href optional', () => {
  const c = parseClicks([
    'flowchart LR',
    '  click a href "action:copy?text=hi" "Copy it"',
    '  click b "action:toggle?class=checked"',
    '  click c href "https://example.com" "real url"',
    '  click d href "#tests"',
  ].join('\n'));
  assert.deepEqual(Object.keys(c), ['a', 'b']);
  assert.deepEqual(c.a, { href: 'action:copy?text=hi', tooltip: 'Copy it' });
  assert.equal(c.b.tooltip, '');
});

test('parseStatus reads %% status lines', () => {
  const s = parseStatus([
    'flowchart LR',
    '  %% status build github-run?repo=xoriors/experimental&branch=main',
    '  %% status check http?url=https%3A%2F%2Fweather-voodoo.vercel.app',
    '  %% just a comment',
  ].join('\n'));
  assert.deepEqual(Object.keys(s), ['build', 'check']);
  assert.equal(s.build.source, 'github-run');
  assert.equal(s.build.params.get('repo'), 'xoriors/experimental');
  assert.equal(s.check.params.get('url'), 'https://weather-voodoo.vercel.app');
});

test('run: registered, unknown and throwing actions', () => {
  const seen = [];
  register('probe', (p, node) => seen.push([p.get('k'), node]));
  register('boom', () => { throw new Error('nope'); });
  const c = ctx();
  run('action:probe?k=v', 'N', c);
  assert.deepEqual(seen, [['v', 'N']]);
  run('action:missing', null, c);
  run('action:boom', null, c);
  assert.deepEqual(c.toasts, ['Unknown action: missing', 'Action boom failed: nope']);
  assert.throws(() => register('bad name', () => {}), TypeError);
});

test('nodeIdOf reads data-id (Pele) and flowchart-<id>-<n> (mermaid.js)', () => {
  const el = (attrs, parent = null) => ({ nodeType: 1, id: attrs.id ?? '', parentElement: parent, getAttribute: k => attrs[k] ?? null });
  const g = el({ 'data-id': 'deploy' });
  assert.equal(nodeIdOf(el({}, g)).id, 'deploy');
  const m = el({ id: 'flowchart-my-node-3' });
  assert.equal(nodeIdOf(el({}, m)).id, 'my-node');
  assert.equal(nodeIdOf(el({})), null);
});

const fakeFetch = (body, { status = 200, headers = {} } = {}) => async () => ({
  ok: status < 400, status, json: async () => body,
  headers: { get: k => headers[k.toLowerCase()] ?? null },
});
const gh = new URLSearchParams('repo=o/r&branch=main');

test('github-run maps the latest run to a state', async () => {
  const run = r => fakeFetch({ workflow_runs: r ? [r] : [] });
  const check = f => checkStatus({ source: 'github-run', params: gh }, { fetch: f });
  assert.equal(await check(run({ status: 'completed', conclusion: 'success' })), 'ok');
  assert.equal(await check(run({ status: 'completed', conclusion: 'failure' })), 'fail');
  assert.equal(await check(run({ status: 'in_progress', conclusion: null })), 'pending');
  assert.equal(await check(run(null)), null);
});

test('github-run reports the rate-limit reset', async () => {
  const f = fakeFetch({}, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000' } });
  await assert.rejects(checkStatus({ source: 'github-run', params: gh }, { fetch: f }), e => e.retryAt === 1_000_000);
});

test('http: reachable → ok, network error → fail', async () => {
  const p = new URLSearchParams('url=https://example.com');
  assert.equal(await checkStatus({ source: 'http', params: p }, { fetch: async () => ({}) }), 'ok');
  assert.equal(await checkStatus({ source: 'http', params: p }, { fetch: async () => { throw new TypeError('x'); } }), 'fail');
});
