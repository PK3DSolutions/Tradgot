/**
 * Provider parsing tests with a stubbed global fetch. Fixtures follow the response
 * formats documented by each API (they are not recorded live responses).
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.js';
import { TtlCache } from '../server/cache.js';
import { createYahooProvider } from '../server/providers/yahoo.js';
import { createBinanceProvider } from '../server/providers/binance.js';
import { createTwelveDataProvider, parseTdDatetime } from '../server/providers/twelvedata.js';
import { createFinnhubClient } from '../server/providers/finnhub.js';

const cfg = { ...loadConfig({}), twelveDataKey: 'TDKEY', finnhubKey: 'FHKEY' };
const realFetch = globalThis.fetch;
let calls;

function stubFetch(routes) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, headers: init?.headers ?? {} });
    for (const [match, respond] of routes) {
      if (u.pathname.includes(match)) {
        const { status = 200, body } = typeof respond === 'function' ? respond(u) : respond;
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
      }
    }
    return new Response('not found', { status: 404 });
  };
}

beforeEach(() => { calls = []; });
afterEach(() => { globalThis.fetch = realFetch; });

test('Yahoo: history parses chart, normalizes daily times, drops null bars', async () => {
  stubFetch([['/v8/finance/chart/', {
    body: {
      chart: {
        result: [{
          meta: { symbol: 'PKN.WA', currency: 'PLN', exchangeName: 'WSE', fullExchangeName: 'Warsaw', instrumentType: 'EQUITY', gmtoffset: 3600 },
          timestamp: [1704182400, 1704268800, 1704355200], // 2024-01-02/03/04 08:00 UTC
          indicators: { quote: [{ open: [60, null, 62], high: [61, null, 63], low: [59, null, 61], close: [60.5, null, 62.5], volume: [1000, null, 1200] }] },
        }],
        error: null,
      },
    },
  }]]);
  const y = createYahooProvider(cfg);
  const r = await y.history('PKN.WA', '1d', '1y');
  assert.equal(r.currency, 'PLN');
  assert.equal(r.bars.length, 2);
  assert.equal(r.bars[0].time, Date.UTC(2024, 0, 2) / 1000);
  const q = calls[0].url.searchParams;
  assert.equal(q.get('interval'), '1d');
  assert.ok(q.get('period1') && q.get('period2'));
  assert.ok(calls[0].headers['User-Agent']);
});

test('Yahoo: intraday range is clamped with a notice; unsupported interval rejected', async () => {
  stubFetch([['/v8/finance/chart/', { body: { chart: { result: [{ meta: {}, timestamp: [], indicators: { quote: [{}] } }] } } }]]);
  const y = createYahooProvider(cfg);
  const r = await y.history('AAPL', '5m', '1y');
  assert.match(r.notice, /59 dni/);
  const q = calls[0].url.searchParams;
  assert.ok(Number(q.get('period2')) - Number(q.get('period1')) <= 59 * 86400);
  await assert.rejects(y.history('AAPL', '4h', '1y'), (e) => e.status === 400);
});

test('Yahoo: chart error maps to 404 with upstream description', async () => {
  stubFetch([['/v8/finance/chart/', { status: 404, body: { chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } } }]]);
  await assert.rejects(createYahooProvider(cfg).history('ZZZZ', '1d', '1y'), (e) => e.status === 404);
});

test('Yahoo: events parse dividends, splits and news', async () => {
  stubFetch([
    ['/v8/finance/chart/', { body: { chart: { result: [{
      meta: { currency: 'USD', gmtoffset: -18000, instrumentType: 'EQUITY' },
      events: {
        dividends: { 1699540200: { amount: 0.24, date: 1699540200 } },
        splits: { 1598880600: { date: 1598880600, numerator: 4, denominator: 1, splitRatio: '4:1' } },
      },
    }] } } }],
    ['/v1/finance/search', { body: { news: [
      { uuid: 'u1', title: 'Apple news', publisher: 'Reuters', link: 'https://example.com/a', providerPublishTime: 1700000000, relatedTickers: ['AAPL'] },
      { uuid: 'u2', title: 'Bad link', publisher: 'X', link: 'javascript:alert(1)', providerPublishTime: 1700000001 },
    ] } }],
  ]);
  const r = await createYahooProvider(cfg).events('AAPL');
  const types = r.events.map((e) => e.type).sort();
  assert.deepEqual(types, ['dividend', 'news', 'news', 'split']);
  const div = r.events.find((e) => e.type === 'dividend');
  assert.equal(div.time, Date.UTC(2023, 10, 9) / 1000);
  assert.match(div.title, /0\.24 USD/);
  assert.equal(r.events.find((e) => e.title === 'Bad link').url, undefined); // unsafe URL dropped
});

test('Yahoo: after HTTP 429 further calls fail fast (circuit breaker)', async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    return new Response('Edge: Too Many Requests', { status: 429 });
  };
  const y = createYahooProvider(cfg);
  await assert.rejects(y.search('AAPL'), (e) => e.status === 429 && /blokuje/.test(e.message));
  await assert.rejects(y.history('AAPL', '1d', '1y'), (e) => e.status === 429 && /Kolejna próba za \d+ s/.test(e.message));
  await assert.rejects(y.quote('AAPL'), (e) => e.status === 429);
  assert.equal(n, 1, 'only the first call reached Yahoo');
});

test('Yahoo: classify maps symbols to event sources', () => {
  const y = createYahooProvider(cfg);
  assert.deepEqual(y.classify('BRK-B'), { kind: 'equity-us', finnhubSymbol: 'BRK.B' });
  assert.equal(y.classify('PKN.WA').kind, 'equity-intl');
  assert.equal(y.classify('BTC-USD').kind, 'crypto');
  assert.equal(y.classify('EURPLN=X').kind, 'other');
});

/** Emulates Binance klines semantics: with startTime -> oldest `limit` bars from it; otherwise latest before endTime. */
function binanceKlinesStub(stepMs, firstOpenMs) {
  return (u) => {
    const limit = Number(u.searchParams.get('limit') ?? 500);
    const end = Number(u.searchParams.get('endTime') ?? Date.now());
    const start = u.searchParams.has('startTime') ? Number(u.searchParams.get('startTime')) : null;
    const lastOpen = Math.floor(end / stepMs) * stepMs;
    const rows = [];
    if (start !== null) {
      for (let t = Math.max(Math.ceil(start / stepMs) * stepMs, firstOpenMs); t <= lastOpen && rows.length < limit; t += stepMs) rows.push(t);
    } else {
      for (let t = lastOpen; t >= firstOpenMs && rows.length < limit; t -= stepMs) rows.unshift(t);
    }
    return { body: rows.map((t) => [t, '1.0', '2.0', '0.5', '1.5', '10.0', t + stepMs - 1]) };
  };
}

test('Binance: returns the most recent bars of the range (paging backwards)', async () => {
  const H = 3600 * 1000;
  stubFetch([
    ['/api/v3/exchangeInfo', { body: { symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' }] } }],
    ['/api/v3/klines', binanceKlinesStub(H, Date.UTC(2017, 7, 17))],
  ]);
  const b = createBinanceProvider(cfg, new TtlCache());
  const r = await b.history('BTCUSDT', '1h', '3mo'); // ~2208 bars -> 3 pages
  const klineCalls = calls.filter((c) => c.url.pathname.endsWith('/klines'));
  assert.equal(klineCalls.length, 3);
  assert.ok(klineCalls.every((c) => !c.url.searchParams.has('startTime')));
  assert.ok(r.bars.length >= 2200 && r.bars.length <= 2210, `bars=${r.bars.length}`);
  assert.ok(Date.now() / 1000 - r.bars.at(-1).time < 3600, 'last bar is the current hour');
  assert.ok(r.bars[0].time >= Date.now() / 1000 - 92 * 86400, 'trimmed to range start');
  assert.equal(r.bars[0].close, 1.5);
  assert.ok(r.bars.every((x, i) => i === 0 || x.time - r.bars[i - 1].time === 3600));
  assert.equal(r.currency, 'USDT');
  await assert.rejects(b.history('btc-usdt', '1h', '1mo'), (e) => e.status === 400);

  // "max" is capped at MAX_BARS most recent bars
  const all = await b.history('BTCUSDT', '1h', 'max');
  assert.equal(all.bars.length, 5000);
  assert.ok(Date.now() / 1000 - all.bars.at(-1).time < 3600);
});

test('Binance: unknown symbol (HTTP 400) gives a clear 400 error', async () => {
  stubFetch([['/api/v3/klines', { status: 400, body: { code: -1121, msg: 'Invalid symbol.' } }]]);
  await assert.rejects(createBinanceProvider(cfg, new TtlCache()).history('NOPEUSDT', '1d', '1y'), (e) => e.status === 400 && /nieznany symbol/.test(e.message));
});

test('Binance: falls back to market-data endpoint after HTTP 451', async () => {
  const hosts = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    hosts.push(u.host);
    if (u.host === 'api.binance.com') return new Response('{"code":0,"msg":"restricted location"}', { status: 451 });
    return new Response(JSON.stringify({ lastPrice: '10', priceChange: '1', priceChangePercent: '11.1' }), { status: 200 });
  };
  const b = createBinanceProvider({ ...cfg, binanceBaseUrl: 'https://api.binance.com', binanceFallbackUrl: 'https://data-api.binance.vision' }, new TtlCache());
  assert.equal((await b.quote('BTCUSDT')).price, 10);
  await b.quote('ETHUSDT');
  assert.deepEqual(hosts, ['api.binance.com', 'data-api.binance.vision', 'data-api.binance.vision']);
});

test('Binance: search ranks exact symbol and base-asset matches first', async () => {
  stubFetch([['/api/v3/exchangeInfo', { body: { symbols: [
    { symbol: 'ETHBTC', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'BTC' },
    { symbol: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT' },
    { symbol: 'OLDETH', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'ETH' },
  ] } }]]);
  const r = await createBinanceProvider(cfg, new TtlCache()).search('eth');
  assert.deepEqual(r.map((x) => x.symbol), ['ETHUSDT', 'ETHBTC']);
});

test('Twelve Data: time_series parsing, key sent in header, error payloads mapped', async () => {
  stubFetch([['/time_series', { body: {
    meta: { symbol: 'AAPL', currency: 'USD', exchange: 'NASDAQ', type: 'Common Stock' },
    values: [
      { datetime: '2024-01-03', open: '184.2', high: '185.8', low: '183.4', close: '184.25', volume: '58414500' },
      { datetime: '2024-01-02', open: '187.1', high: '188.4', low: '183.8', close: '185.64', volume: '82488700' },
    ],
    status: 'ok',
  } }]]);
  const td = createTwelveDataProvider(cfg);
  const r = await td.history('AAPL@XNAS', '1d', '1y');
  assert.deepEqual(r.bars.map((b) => b.time), [Date.UTC(2024, 0, 2) / 1000, Date.UTC(2024, 0, 3) / 1000]);
  assert.equal(calls[0].headers.Authorization, 'apikey TDKEY');
  assert.equal(calls[0].url.searchParams.get('apikey'), null); // key not in URL
  assert.equal(calls[0].url.searchParams.get('mic_code'), 'XNAS');
  assert.equal(calls[0].url.searchParams.get('timezone'), 'UTC');

  stubFetch([['/time_series', { body: { code: 429, message: 'You have run out of API credits', status: 'error' } }]]);
  await assert.rejects(td.history('AAPL', '1d', '1y'), (e) => e.status === 429);
  assert.equal(parseTdDatetime('2024-01-02 14:30:00'), Date.UTC(2024, 0, 2, 14, 30) / 1000);
  assert.ok(Number.isNaN(parseTdDatetime('garbage')));
});

test('Twelve Data: disabled without key', () => {
  assert.equal(createTwelveDataProvider({ ...cfg, twelveDataKey: '' }).status().enabled, false);
});

test('Finnhub: earnings titles, surprise and afterClose flag', async () => {
  stubFetch([['/calendar/earnings', { body: { earningsCalendar: [
    { date: '2024-02-01', epsActual: 2.18, epsEstimate: 2.1, hour: 'amc', quarter: 1, year: 2024, symbol: 'AAPL' },
    { date: '2099-05-01', epsActual: null, epsEstimate: 1.5, hour: 'bmo', quarter: 2, year: 2099, symbol: 'AAPL' },
    { date: 'bad', quarter: 1, year: 1 },
  ] } }]]);
  const fh = createFinnhubClient(cfg);
  const e = await fh.earnings('AAPL', 0, 2e9);
  assert.equal(e.length, 2);
  assert.equal(e[0].afterClose, true);
  assert.ok(Math.abs(e[0].data.surprisePct - 3.8095) < 1e-3);
  assert.match(e[0].title, /EPS 2\.18 vs prognoza 2\.10 \(\+3\.8%\)/);
  assert.match(e[1].title, /Zapowiedziane/);
  assert.equal(calls[0].headers['X-Finnhub-Token'], 'FHKEY');
  assert.equal(calls[0].url.searchParams.get('token'), null);
});

test('upstream 401 / timeouts produce safe messages without the key', async () => {
  stubFetch([['/company-news', { status: 401, body: { error: 'Invalid API key FHKEY' } }]]);
  await assert.rejects(createFinnhubClient(cfg).companyNews('AAPL', 0, 1), (e) => e.status === 502 && !e.message.includes('FHKEY'));
  globalThis.fetch = async () => { const err = new Error('t'); err.name = 'TimeoutError'; throw err; };
  await assert.rejects(createYahooProvider(cfg).quote('AAPL'), (e) => e.status === 504);
});
