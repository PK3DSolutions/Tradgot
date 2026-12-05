/**
 * Binance spot market data (official public REST API, no key required).
 * Docs: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
 */
import { fetchJson, HttpError } from '../http-client.js';
import { INTERVALS, RANGES, MAX_BARS, sanitizeBars } from '../market.js';

const SOURCE = 'Binance';
const PAGE_LIMIT = 1000; // max klines per request
const INTERVAL_MAP = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1d', '1w': '1w', '1M': '1M' };
const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

export function createBinanceProvider(cfg, cache) {
  let baseUrl = cfg.binanceBaseUrl;
  const get = async (path, params = {}) => {
    const call = () => fetchJson(`${baseUrl}${path}?${new URLSearchParams(params)}`, { timeoutMs: cfg.upstreamTimeoutMs, source: SOURCE });
    try {
      return await call();
    } catch (err) {
      // HTTP 451 = region block on api.binance.com: switch to the market-data endpoint for good.
      if (err.upstreamStatus === 451 && cfg.binanceFallbackUrl && baseUrl !== cfg.binanceFallbackUrl) {
        baseUrl = cfg.binanceFallbackUrl;
        return call();
      }
      if (err.upstreamStatus === 400) throw new HttpError(`${SOURCE}: nieznany symbol lub nieprawidłowe zapytanie`, 400, 400);
      throw err;
    }
  };

  const checkSymbol = (symbol) => {
    if (!SYMBOL_RE.test(symbol)) throw new HttpError(`${SOURCE}: nieprawidłowy symbol (np. BTCUSDT)`, 400);
    return symbol;
  };

  const exchangeInfo = () =>
    cache.wrap('binance:exchangeInfo', 6 * 3600 * 1000, async () => {
      const body = await get('/api/v3/exchangeInfo');
      return (body?.symbols ?? [])
        .filter((s) => s.status === 'TRADING')
        .map((s) => ({ symbol: s.symbol, base: s.baseAsset, quote: s.quoteAsset }));
    });

  return {
    id: 'binance',
    name: 'Binance (krypto)',
    description: 'Kryptowaluty – rynek spot Binance. Oficjalne API, bez klucza.',
    status: () => ({ enabled: true }),
    intervals: Object.keys(INTERVAL_MAP),
    examples: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BTCPLN'],

    async search(q) {
      const needle = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!needle) return [];
      const all = await exchangeInfo();
      const scored = [];
      for (const s of all) {
        let score = -1;
        if (s.symbol === needle) score = 0;
        else if (s.base === needle) score = 1;
        else if (s.symbol.startsWith(needle)) score = 2;
        else if (s.symbol.includes(needle)) score = 3;
        if (score >= 0) scored.push([score, s]);
      }
      const quotePriority = ['USDT', 'USDC', 'PLN', 'EUR', 'BTC'];
      const qp = (s) => {
        const i = quotePriority.indexOf(s.quote);
        return i < 0 ? quotePriority.length : i;
      };
      scored.sort((a, b) => a[0] - b[0] || qp(a[1]) - qp(b[1]) || a[1].symbol.localeCompare(b[1].symbol));
      return scored.slice(0, 20).map(([, s]) => ({
        id: `binance:${s.symbol}`,
        symbol: s.symbol,
        name: `${s.base} / ${s.quote}`,
        exchange: 'Binance',
        type: 'Krypto',
      }));
    },

    async history(symbol, interval, range) {
      checkSymbol(symbol);
      const bInterval = INTERVAL_MAP[interval];
      if (!bInterval) throw new HttpError(`${SOURCE}: interwał ${interval} nie jest obsługiwany`, 400);
      const nowMs = Date.now();
      const startMs = Number.isFinite(RANGES[range]) ? nowMs - RANGES[range] * 1000 : 0;
      const maxBars = Math.min(MAX_BARS, Number.isFinite(RANGES[range]) ? Math.ceil(RANGES[range] / INTERVALS[interval]) + 1 : MAX_BARS);

      // Page backwards from "now". Only endTime is sent: with startTime as well, Binance returns
      // the OLDEST `limit` klines of the window instead of the most recent ones.
      let endTime = nowMs;
      const rows = [];
      while (rows.length < maxBars) {
        const limit = Math.min(PAGE_LIMIT, maxBars - rows.length);
        const page = await get('/api/v3/klines', { symbol, interval: bInterval, limit: String(limit), endTime: String(endTime) });
        if (!Array.isArray(page) || page.length === 0) break;
        rows.unshift(...page);
        const firstOpen = page[0][0];
        if (page.length < limit || firstOpen <= startMs) break;
        endTime = firstOpen - 1;
      }
      while (rows.length && rows[0][0] < startMs) rows.shift();
      const bars = rows.map((k) => ({
        time: Math.floor(k[0] / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      }));
      const info = (await exchangeInfo().catch(() => [])).find((s) => s.symbol === symbol);
      return {
        symbol,
        name: info ? `${info.base} / ${info.quote}` : symbol,
        currency: info?.quote ?? '',
        exchange: 'Binance',
        type: 'CRYPTOCURRENCY',
        bars: sanitizeBars(bars),
      };
    },

    async quote(symbol) {
      checkSymbol(symbol);
      const t = await get('/api/v3/ticker/24hr', { symbol });
      return {
        price: Number(t.lastPrice),
        change: Number(t.priceChange),
        changePct: Number(t.priceChangePercent),
        currency: '',
        note: 'zmiana 24h',
      };
    },

    classify: () => ({ kind: 'crypto' }),
  };
}
