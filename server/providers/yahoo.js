/**
 * Yahoo Finance provider (unofficial public endpoints – no API key, no SLA).
 *   chart:  /v8/finance/chart/{symbol}
 *   search: /v1/finance/search
 * Covers US & global equities (GPW: suffix ".WA"), ETFs, indices, FX ("EURPLN=X"),
 * futures/commodities ("GC=F") and crypto ("BTC-USD").
 */
import { fetchJson, HttpError } from '../http-client.js';
import { RANGES, isIntraday, sanitizeBars, toUtcMidnightOfLocalDate } from '../market.js';

const BASE = 'https://query1.finance.yahoo.com';
const SOURCE = 'Yahoo Finance';
const YAHOO_COOLDOWN_MS = 120_000;

/** canonical interval -> [yahoo interval, max lookback in seconds] */
const INTERVAL_MAP = {
  '1m': ['1m', 7 * 86400],
  '5m': ['5m', 59 * 86400],
  '15m': ['15m', 59 * 86400],
  '30m': ['30m', 59 * 86400],
  '1h': ['60m', 729 * 86400],
  '1d': ['1d', Infinity],
  '1w': ['1wk', Infinity],
  '1M': ['1mo', Infinity],
};

const SEARCH_TYPES = new Set(['EQUITY', 'ETF', 'INDEX', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE', 'MUTUALFUND']);

export function createYahooProvider(cfg) {
  const headers = { 'User-Agent': cfg.yahooUserAgent };
  // Circuit breaker: after HTTP 429 Yahoo keeps refusing for a while and every retry
  // prolongs the block, so further calls fail fast until the cool-down ends.
  let blockedUntil = 0;
  const get = async (pathAndQuery) => {
    const now = Date.now();
    if (now < blockedUntil) {
      const s = Math.ceil((blockedUntil - now) / 1000);
      throw new HttpError(`${SOURCE} blokuje zapytania (HTTP 429). Kolejna próba za ${s} s – w międzyczasie użyj źródła Binance lub Twelve Data.`, 429);
    }
    try {
      return await fetchJson(`${BASE}${pathAndQuery}`, { headers, timeoutMs: cfg.upstreamTimeoutMs, source: SOURCE });
    } catch (err) {
      if (err.upstreamStatus === 429) {
        blockedUntil = Date.now() + YAHOO_COOLDOWN_MS;
        throw new HttpError(`${SOURCE} blokuje zapytania (HTTP 429). Spróbuj ponownie za ${YAHOO_COOLDOWN_MS / 1000} s lub użyj źródła Binance / Twelve Data.`, 429);
      }
      throw err;
    }
  };

  async function chart(symbol, params) {
    const qs = new URLSearchParams({ includePrePost: 'false', ...params });
    const body = await get(`/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}`);
    const result = body?.chart?.result?.[0];
    if (!result) {
      const desc = body?.chart?.error?.description;
      throw new HttpError(`${SOURCE}: ${desc || 'brak danych dla instrumentu'}`, 404);
    }
    return result;
  }

  return {
    id: 'yahoo',
    name: 'Yahoo Finance',
    description: 'Akcje (US, GPW: sufiks .WA), ETF, indeksy, forex (EURPLN=X), surowce (GC=F), krypto (BTC-USD). Nieoficjalne API.',
    status: () => (cfg.yahooEnabled ? { enabled: true } : { enabled: false, reason: 'Wyłączone (YAHOO_ENABLED=false)' }),
    intervals: Object.keys(INTERVAL_MAP),
    examples: ['AAPL', 'PKN.WA', 'CDR.WA', '^GSPC', 'EURPLN=X', 'GC=F', 'BTC-USD'],

    async search(q) {
      const qs = new URLSearchParams({ q, quotesCount: '15', newsCount: '0', enableFuzzyQuery: 'false' });
      const body = await get(`/v1/finance/search?${qs}`);
      return (body?.quotes ?? [])
        .filter((x) => x?.symbol && SEARCH_TYPES.has(x.quoteType))
        .map((x) => ({
          id: `yahoo:${x.symbol}`,
          symbol: x.symbol,
          name: x.longname || x.shortname || x.symbol,
          exchange: x.exchDisp || x.exchange || '',
          type: x.typeDisp || x.quoteType || '',
        }));
    },

    async history(symbol, interval, range) {
      const mapped = INTERVAL_MAP[interval];
      if (!mapped) throw new HttpError(`${SOURCE}: interwał ${interval} nie jest obsługiwany`, 400);
      const [yInterval, maxLookback] = mapped;
      let lookback = RANGES[range];
      let notice;
      if (lookback > maxLookback) {
        lookback = maxLookback;
        notice = `Yahoo udostępnia dla interwału ${interval} maksymalnie ${Math.round(maxLookback / 86400)} dni historii – zakres przycięto.`;
      }
      const now = Math.floor(Date.now() / 1000);
      const params = Number.isFinite(lookback)
        ? { interval: yInterval, period1: String(now - lookback), period2: String(now) }
        : { interval: yInterval, range: 'max' };
      const r = await chart(symbol, params);
      const meta = r.meta ?? {};
      const q = r.indicators?.quote?.[0] ?? {};
      const ts = r.timestamp ?? [];
      const daily = !isIntraday(interval);
      const bars = ts.map((t, i) => ({
        time: daily ? toUtcMidnightOfLocalDate(t, meta.gmtoffset ?? 0) : t,
        open: q.open?.[i],
        high: q.high?.[i],
        low: q.low?.[i],
        close: q.close?.[i],
        volume: q.volume?.[i],
      }));
      return {
        symbol: meta.symbol || symbol,
        name: meta.longName || meta.shortName || meta.symbol || symbol,
        currency: meta.currency || '',
        exchange: meta.fullExchangeName || meta.exchangeName || '',
        type: meta.instrumentType || '',
        bars: sanitizeBars(bars),
        notice,
      };
    },

    async quote(symbol) {
      const r = await chart(symbol, { interval: '1d', range: '5d' });
      const closes = (r.indicators?.quote?.[0]?.close ?? []).filter(Number.isFinite);
      const price = Number.isFinite(r.meta?.regularMarketPrice) ? r.meta.regularMarketPrice : closes.at(-1);
      const prev = closes.length >= 2 ? closes.at(-2) : r.meta?.chartPreviousClose;
      return {
        price,
        change: Number.isFinite(prev) ? price - prev : NaN,
        changePct: Number.isFinite(prev) && prev !== 0 ? (100 * (price - prev)) / prev : NaN,
        currency: r.meta?.currency || '',
      };
    },

    /** Corporate actions (full history) + recent news. */
    async events(symbol) {
      const [r, news] = await Promise.all([
        chart(symbol, { interval: '1mo', range: 'max', events: 'div,split' }),
        get(`/v1/finance/search?${new URLSearchParams({ q: symbol, quotesCount: '0', newsCount: '25' })}`).catch(() => null),
      ]);
      const off = r.meta?.gmtoffset ?? 0;
      const cur = r.meta?.currency || '';
      const out = [];
      for (const d of Object.values(r.events?.dividends ?? {})) {
        if (!Number.isFinite(d?.date)) continue;
        out.push({
          type: 'dividend',
          time: toUtcMidnightOfLocalDate(d.date, off),
          title: `Dywidenda (dzień ex): ${d.amount} ${cur}`.trim(),
          source: SOURCE,
          data: { amount: d.amount, currency: cur },
        });
      }
      for (const s of Object.values(r.events?.splits ?? {})) {
        if (!Number.isFinite(s?.date)) continue;
        out.push({
          type: 'split',
          time: toUtcMidnightOfLocalDate(s.date, off),
          title: `Split akcji ${s.splitRatio || `${s.numerator}:${s.denominator}`}`,
          source: SOURCE,
          data: { numerator: s.numerator, denominator: s.denominator },
        });
      }
      for (const n of news?.news ?? []) {
        if (!Number.isFinite(n?.providerPublishTime) || !n.title) continue;
        out.push({
          type: 'news',
          time: n.providerPublishTime,
          title: n.title,
          url: typeof n.link === 'string' && n.link.startsWith('https://') ? n.link : undefined,
          source: n.publisher || SOURCE,
          data: { related: n.relatedTickers ?? [] },
        });
      }
      return { type: r.meta?.instrumentType || '', events: out };
    },

    // Used by the events aggregator to decide which secondary sources apply.
    classify(symbol) {
      if (/-USD[T]?$/i.test(symbol)) return { kind: 'crypto' };
      if (/=X$/.test(symbol) || /=F$/.test(symbol) || symbol.startsWith('^')) return { kind: 'other' };
      if (symbol.includes('.')) return { kind: 'equity-intl' }; // e.g. PKN.WA – not covered by Finnhub free tier
      return { kind: 'equity-us', finnhubSymbol: symbol.replace(/-/g, '.') }; // BRK-B -> BRK.B
    },
  };
}


