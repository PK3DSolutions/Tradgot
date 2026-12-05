import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { createServices } from '../server/services.js';
import { TtlCache } from '../server/cache.js';
import { ROOT_DIR } from '../server/config.js';

let server;
let base;

before(async () => {
  const provider = {
    id: 'stub',
    name: 'Stub',
    description: '',
    intervals: ['1d'],
    examples: [],
    status: () => ({ enabled: true }),
    search: async (q) => [{ id: `stub:${q}`, symbol: q, name: q, exchange: '', type: '' }],
    history: async (s) => ({ symbol: s, bars: [{ time: 0, open: 1, high: 1, low: 1, close: 1, volume: 0 }] }),
    quote: async () => { throw new Error('unexpected internal failure'); },
    classify: () => ({ kind: 'other' }),
  };
  const services = createServices({ providers: [provider], finnhub: { enabled: () => false }, cache: new TtlCache() });
  server = createApp({
    services,
    publicDir: path.join(ROOT_DIR, 'public'),
    vendor: { '/vendor/lightweight-charts.mjs': path.join(ROOT_DIR, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs') },
    log: () => {},
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('serves index with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('serves vendor module and JS with correct MIME', async () => {
  const res = await fetch(`${base}/vendor/lightweight-charts.mjs`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  const js = await fetch(`${base}/js/main.js`);
  assert.equal(js.status, 200);
});

test('blocks path traversal', async () => {
  for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/server/config.js', '/js/..%2f..%2f.env']) {
    const res = await fetch(`${base}${p}`);
    assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
  }
});

test('API: success, validation errors and hidden internal errors', async () => {
  const ok = await fetch(`${base}/api/history?id=stub:ABC&interval=1d&range=1y`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.symbol, 'ABC');
  assert.equal(body.provider, 'stub');

  const bad = await fetch(`${base}/api/history?id=ABC`);
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error);

  const internal = await fetch(`${base}/api/quote?id=stub:ABC`);
  assert.equal(internal.status, 500);
  assert.equal((await internal.json()).error, 'Wewnętrzny błąd serwera'); // no internal details leaked

  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
  assert.equal((await fetch(`${base}/api/providers`, { method: 'POST' })).status, 405);
});
