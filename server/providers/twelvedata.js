/**
 * Twelve Data provider (official API, free key: https://twelvedata.com).
 * Docs: https://twelvedata.com/docs
 * Instrument id format: td:SYMBOL or td:SYMBOL@MIC (e.g. td:AAPL@XNAS, td:EUR/USD, td:XAU/USD).
 */
import { fetchJson, HttpError } from '../http-client.js';
import { RANGES, MAX_BARS, sanitizeBars, isoDate } from '../market.js';

const BASE = 'https://api.twelvedata.com';
const SOURCE = 'Twelve Data';
const INTERVAL_MAP = { '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1day', '1w': '1week', '1M': '1month' };
const US_MICS = new Set(['XNAS', 'XNYS', 'ARCX', 'BATS', 'XASE', 'IEXG']);

/** "AAPL@XNAS" -> { symbol: 'AAPL', mic: 'XNAS' } */
export function splitTdSymbol(s) {
  const at = s.indexOf('@');
  return at < 0 ? { symbol: s, mic: '' } : { symbol: s.slice(0, at), mic: s.slice(at + 1) };
}

/** Parses Twelve Data datetimes ("2024-01-02" or "2024-01-02 14:30:00", requested in UTC). */
export function parseTdDatetime(s) {
  const iso = s.length === 10 ? `${s}T00:00:00Z` : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
}

export function createTwelveDataProvider(cfg) {
  const get = async (path, params) => {
    const body = await fetchJson(`${BASE}${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `apikey ${cfg.twelveDataKey}` },
      timeoutMs: cfg.upstreamTimeoutMs,
      source: SOURCE,
    });
    // Twelve Data reports errors with HTTP 200 and { status: "error", code, message }.
    if (body?.status === 'error') {
      const code = Number(body.code);
      if (code === 429) throw new HttpError(`${SOURCE}: przekroczono limit zapytań planu (darmowy: 8/min)`, 429);
      if (code === 401 || code === 403) throw new HttpError(`${SOURCE}: ${body.message || 'brak dostępu w ramach planu'}`, 502);
      if (code === 404 || code === 400) throw new HttpError(`${SOURCE}: ${body.message || 'nieprawidłowe zapytanie'}`, code);
      throw new HttpError(`${SOURCE}: ${body.message || 'błąd źródła'}`, 502);
    }
    return body;
  };
  const symbolParams = (s) => {
    const { symbol, mic } = splitTdSymbol(s);
    return mic ? { symbol, mic_code: mic } : { symbol };
  };

  return {
    id: 'td',
    name: 'Twelve Data',
    description: 'Akcje US, ETF, forex (EUR/USD), surowce (XAU/USD), krypto. Oficjalne API, wymaga klucza (plan darmowy: 8 zapytań/min).',
    status: () => (cfg.twelveDataKey ? { enabled: true } : { enabled: false, reason: 'Brak TWELVEDATA_API_KEY w .env' }),
    intervals: Object.keys(INTERVAL_MAP),
    examples: ['AAPL', 'MSFT', 'EUR/USD', 'USD/PLN', 'XAU/USD'],

    async search(q) {
      const body = await get('/symbol_search', { symbol: q, outputsize: '20' });
      return (body?.data ?? []).map((x) => ({
        id: `td:${x.symbol}${x.mic_code ? `@${x.mic_code}` : ''}`,
        symbol: x.symbol,
        name: x.instrument_name || x.symbol,
        exchange: x.exchange || '',
        type: x.instrument_type || '',
      }));
    },

    async history(symbol, interval, range) {
      const tdInterval = INTERVAL_MAP[interval];
      if (!tdInterval) throw new HttpError(`${SOURCE}: interwał ${interval} nie jest obsługiwany`, 400);
      const params = { ...symbolParams(symbol), interval: tdInterval, outputsize: String(MAX_BARS), timezone: 'UTC', order: 'asc' };
      if (Number.isFinite(RANGES[range])) params.start_date = isoDate(Math.floor(Date.now() / 1000) - RANGES[range]);
      const body = await get('/time_series', params);
      const meta = body?.meta ?? {};
      const bars = (body?.values ?? []).map((v) => ({
        time: parseTdDatetime(v.datetime),
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
        volume: v.volume === undefined ? NaN : Number(v.volume),
      }));
      return {
        symbol: meta.symbol || symbol,
        name: meta.symbol || symbol,
        currency: meta.currency || meta.currency_quote || '',
        exchange: meta.exchange || '',
        type: meta.type || '',
        bars: sanitizeBars(bars),
      };
    },

    async quote(symbol) {
      const q = await get('/quote', symbolParams(symbol));
      return {
        price: Number(q.close),
        change: Number(q.change),
        changePct: Number(q.percent_change),
        currency: q.currency || '',
      };
    },

    classify(s) {
      const { symbol, mic } = splitTdSymbol(s);
      if (symbol.includes('/')) return { kind: /^(BTC|ETH|SOL|XRP|ADA|DOGE|BNB|LTC)\//.test(symbol) ? 'crypto' : 'other' };
      if (!mic || US_MICS.has(mic)) return { kind: 'equity-us', finnhubSymbol: symbol };
      return { kind: 'equity-intl' };
    },
  };
}
