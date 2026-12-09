import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { handleRequest } from './index.js';

const origin = 'https://content-ai-preview--demo--scdemos.aem.page';
const source = { name: 'demo-bird', type: 'ACQUISITION' };
const request = (path = '/search', extra = {}) => new Request(`https://gateway.example${path}`, {
  method: 'POST',
  body: JSON.stringify({ contentSource: source, query: 'What is Frescopa One?' }),
  ...extra,
  headers: {
    Origin: origin,
    'Content-Type': 'application/json',
    'CF-Connecting-IP': '203.0.113.1',
    ...extra.headers,
  },
});
const configuration = () => ({
  ALLOWED_ORIGINS: origin,
  RUNTIME_AUTH: 'test-only-runtime-secret',
  CLIENT_LIMITER: { limit: async () => ({ success: true }) },
  TOTAL_LIMITER: { limit: async () => ({ success: true }) },
});
const noFetch = () => assert.fail('must not fetch Runtime');

test('forwards only fixed Runtime URLs and server-side credentials for both routes', async () => {
  for (const kind of ['search', 'gensearch']) {
    const data = kind === 'search' ? { results: [{ id: 'one' }], cursor: 'next' }
      : { result: 'Answer', hits: [{ metadata: { url: 'https://demo.bbird.live/en/' } }] };
    const response = await handleRequest(request(`/${kind}`, {
      headers: { Authorization: 'browser-value', 'X-Require-Whisk-Auth': 'browser-value' },
    }), configuration(), async (url, options) => {
      assert.equal(url, `https://316182-824erinmonkey.adobeioruntime.net/api/v1/web/content-ai/${kind}`);
      assert.equal(options.headers['X-Require-Whisk-Auth'], 'test-only-runtime-secret');
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.headers.Origin, origin);
      assert.equal(options.redirect, 'manual');
      return Response.json(data, { headers: { 'X-Internal-Secret': 'hidden' } });
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(response.headers.get('X-Internal-Secret'), null);
    assert.deepEqual(await response.json(), data);
  }
});

test('accepts the platform execution context without treating it as the fetch implementation', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [] }));
  const response = await worker.fetch(request(), configuration(), { waitUntil: () => {} });
  assert.equal(response.status, 200);
});

test('checks exact origins and preflight without querying Runtime', async () => {
  const valid = await handleRequest(request('/search', {
    method: 'OPTIONS', body: undefined,
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  }), configuration(), noFetch);
  assert.equal(valid.status, 204);
  assert.equal(valid.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  for (const bad of ['', `${origin}.attacker.example`, 'https://another--demo--scdemos.aem.page']) {
    const denied = await handleRequest(request('/search', {
      headers: { Origin: bad },
    }), configuration(), noFetch);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.equal((await handleRequest(request('/search', {
    method: 'OPTIONS', body: undefined,
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Authorization' },
  }), configuration(), noFetch)).status, 403);
});

test('rejects invalid routing, oversized bodies and source changes before forwarding', async () => {
  const cases = [
    [request('/search/other'), 404],
    [request('/search?override=true'), 404],
    [request('/search', { method: 'GET', body: undefined }), 405],
    [request('/search', { headers: { 'Content-Type': 'text/plain' } }), 415],
    [request('/search', { body: 'x'.repeat(16385) }), 413],
    [request('/search', { headers: { 'Content-Length': '16385' } }), 413],
    [request('/search', { body: '{' }), 400],
    [request('/search', { body: 'null' }), 400],
    [request('/search', { body: JSON.stringify({ contentSource: null }) }), 400],
    [request('/search', { body: JSON.stringify({ contentSource: { name: 'other', type: 'ACQUISITION' } }) }), 400],
  ];
  for (const [input, status] of cases) {
    assert.equal((await handleRequest(input, configuration(), noFetch)).status, status);
  }
});

test('shares client and total rate limits across routes and ignores forwarded IP spoofing', async () => {
  const env = configuration();
  const keys = [];
  env.CLIENT_LIMITER = {
    limit: async ({ key }) => {
      keys.push(key);
      return { success: keys.length <= 1 };
    },
  };
  assert.equal((await handleRequest(request(), env, async () => Response.json({ results: [] }))).status, 200);
  const denied = await handleRequest(request('/gensearch', {
    headers: { 'X-Forwarded-For': '203.0.113.99' },
  }), env, noFetch);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  assert.equal(keys[0], keys[1]);
  const capped = configuration();
  capped.TOTAL_LIMITER = { limit: async () => ({ success: false }) };
  assert.equal((await handleRequest(request(), capped, noFetch)).status, 429);
});

test('fails closed without ingress IP, auth secret or rate-limit bindings', async () => {
  for (const field of ['RUNTIME_AUTH', 'CLIENT_LIMITER', 'TOTAL_LIMITER']) {
    const env = configuration();
    delete env[field];
    assert.equal((await handleRequest(request(), env, noFetch)).status, 503);
  }
  assert.equal((await handleRequest(request('/search', {
    headers: { 'CF-Connecting-IP': '', 'X-Forwarded-For': '203.0.113.99' },
  }), configuration(), noFetch)).status, 503);
});

test('does not expose upstream errors, headers or authentication challenges', async () => {
  for (const [upstreamStatus, expected] of [[302, 502], [401, 502], [429, 429], [500, 502]]) {
    const response = await handleRequest(request(), configuration(), async () => new Response(
      'private-error-detail', { status: upstreamStatus, headers: { 'X-Secret': 'private' } },
    ));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('X-Secret'), null);
    assert.equal((await response.text()).includes('private-error-detail'), false);
  }
  const invalid = await handleRequest(request(), configuration(), async () => Response.json({ unexpected: true }));
  assert.equal(invalid.status, 502);
  const timeout = await handleRequest(request(), configuration(), async () => {
    throw new DOMException('private', 'TimeoutError');
  });
  assert.equal(timeout.status, 504);
});
