import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TtlCache } from '../server/cache.js';
import { parseDotEnv, loadConfig } from '../server/config.js';
import { parseInstrumentId, sanitizeBars, toUtcMidnightOfLocalDate, MAX_BARS } from '../server/market.js';
import { HttpError } from '../server/http-client.js';
import { dedupeAndSort, createServices } from '../server/services.js';

test('parseDotEnv handles comments, quotes and invalid lines', () => {
  const env = parseDotEnv('# c\nA=1\nB="two words"\nC=\'x=y\'\ninvalid line\n=nokey\nD = spaced \n');
  assert.deepEqual(env, { A: '1', B: 'two words', C: 'x=y', D: 'spaced' });
});

test('loadConfig defaults to localhost and validates port', () => {
  const c = loadConfig({});
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 8080);
  assert.throws(() => loadConfig({ PORT: '99999' }));
});

test('parseInstrumentId validates format', () => {
  assert.deepEqual(parseInstrumentId('yahoo:PKN.WA'), { provider: 'yahoo', symbol: 'PKN.WA' });
  assert.deepEqual(parseInstrumentId('td:EUR/USD'), { provider: 'td', symbol: 'EUR/USD' });
  assert.deepEqual(parseInstrumentId('td:AAPL@XNAS'), { provider: 'td', symbol: 'AAPL@XNAS' });
  for (const bad of ['AAPL', ':AAPL', 'yahoo:', 'yahoo:A B', 'yahoo:<script>', 'yahoo:../../etc']) {
    assert.throws(() => parseInstrumentId(bad), HttpError, bad);
  }
});

test('sanitizeBars drops invalid, sorts, dedupes and caps', () => {
  const bars = sanitizeBars([
    { time: 3, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    { time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: null },
    { time: 2, open: null, high: 2, low: 0.5, close: 1.5 },
    { time: 3, open: 1, high: 3, low: 0.5, close: 2, volume: 11 },
    { time: 4, open: 1, high: 0.4, low: 0.5, close: 1 }, // high < low
  ]);
  assert.deepEqual(bars.map((b) => b.time), [1, 3]);
  assert.equal(bars[0].volume, 0);
  assert.equal(bars[1].close, 2);
  const many = Array.from({ length: MAX_BARS + 10 }, (_, i) => ({ time: i, open: 1, high: 1, low: 1, close: 1 }));
  assert.equal(sanitizeBars(many).length, MAX_BARS);
  assert.equal(sanitizeBars(many)[0].time, 10);
});

test('toUtcMidnightOfLocalDate uses exchange-local date', () => {
  // 2024-01-02 14:30 UTC (NYSE open), offset -5h -> 2024-01-02
  assert.equal(toUtcMidnightOfLocalDate(Date.UTC(2024, 0, 2, 14, 30) / 1000, -18000), Date.UTC(2024, 0, 2) / 1000);
  // 2024-01-02 23:30 UTC in Warsaw (+1h) is already 2024-01-03
  assert.equal(toUtcMidnightOfLocalDate(Date.UTC(2024, 0, 2, 23, 30) / 1000, 3600), Date.UTC(2024, 0, 3) / 1000);
});

test('TtlCache expires, evicts LRU and de-duplicates in-flight loads', async () => {
  let now = 0;
  const c = new TtlCache({ maxEntries: 2, now: () => now });
  c.set('a', 1, 100);
  now = 50;
  assert.equal(c.get('a'), 1);
  now = 101;
  assert.equal(c.get('a'), undefined);
  c.set('x', 1, 1000);
  c.set('y', 2, 1000);
  c.get('x'); // x becomes most recent
  c.set('z', 3, 1000);
  assert.equal(c.get('y'), undefined);
  assert.equal(c.get('x'), 1);

  let calls = 0;
  const loader = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 10));
    return 'v';
  };
  const [r1, r2] = await Promise.all([c.wrap('k', 1000, loader), c.wrap('k', 1000, loader)]);
  assert.equal(r1, 'v');
  assert.equal(r2, 'v');
  assert.equal(calls, 1);
  await assert.rejects(c.wrap('err', 1000, async () => { throw new Error('boom'); }));
  assert.equal(c.get('err'), undefined); // failures are not cached
});

test('dedupeAndSort removes duplicate news and sorts newest first', () => {
  const out = dedupeAndSort([
    { type: 'news', time: 1, title: 'Apple beats estimates!' },
    { type: 'news', time: 2, title: 'apple beats estimates' },
    { type: 'dividend', time: 3, title: 'Div' },
    { type: 'news', time: NaN, title: 'bad' },
  ]);
  assert.deepEqual(out.map((e) => e.time), [3, 1]);
  assert.ok(out.every((e) => typeof e.id === 'string'));
});

function stubProvider(overrides = {}) {
  return {
    id: 'stub',
    name: 'Stub',
    description: '',
    intervals: ['1d'],
    examples: [],
    status: () => ({ enabled: true }),
    search: async () => [],
    history: async () => ({ symbol: 'X', bars: [] }),
    quote: async () => ({ price: 1 }),
    classify: () => ({ kind: 'equity-us', finnhubSymbol: 'X' }),
    ...overrides,
  };
}

test('services.events aggregates sources and reports partial failures', async () => {
  const provider = stubProvider({
    events: async () => ({ events: [{ type: 'dividend', time: 100, title: 'Div' }] }),
  });
  const finnhub = {
    enabled: () => true,
    companyNews: async () => { throw new HttpError('Finnhub: limit', 429); },
    earnings: async () => [{ type: 'earnings', time: 200, title: 'Q1', afterClose: true }],
    cryptoNews: async () => [],
  };
  const svc = createServices({ providers: [provider], finnhub, cache: new TtlCache() });
  const r = await svc.events('stub:X');
  assert.deepEqual(r.events.map((e) => e.type), ['earnings', 'dividend']);
  assert.ok(r.sources.includes('Stub'));
  assert.ok(r.warnings.some((w) => w.includes('Finnhub – newsy') && w.includes('limit')));
});

test('services validate provider, interval and disabled sources', async () => {
  const svc = createServices({
    providers: [stubProvider(), stubProvider({ id: 'off', status: () => ({ enabled: false, reason: 'no key' }) })],
    finnhub: { enabled: () => false },
    cache: new TtlCache(),
  });
  await assert.rejects(svc.history('nope:X', '1d', '1y'), (e) => e.status === 400);
  await assert.rejects(svc.history('stub:X', '7m', '1y'), (e) => e.status === 400);
  await assert.rejects(svc.history('stub:X', '1h', '1y'), (e) => e.status === 400); // not in provider.intervals
  await assert.rejects(svc.history('off:X', '1d', '1y'), (e) => e.status === 503 && /no key/.test(e.message));
  await assert.rejects(svc.search('stub', ''), (e) => e.status === 400);
  const list = svc.listProviders();
  assert.equal(list.find((p) => p.id === 'finnhub').enabled, false);
});
