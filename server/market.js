/** Shared market-data vocabulary: intervals, ranges, instrument ids. */
import { HttpError } from './http-client.js';

/** Canonical intervals understood by the API (and their length in seconds). */
export const INTERVALS = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
  '1M': 2592000,
};

/** Canonical ranges (lookback). `max` = as much as the provider returns (bars are still capped). */
export const RANGES = {
  '1d': 86400,
  '5d': 5 * 86400,
  '1mo': 31 * 86400,
  '3mo': 92 * 86400,
  '6mo': 183 * 86400,
  '1y': 366 * 86400,
  '2y': 731 * 86400,
  '5y': 1827 * 86400,
  '10y': 3653 * 86400,
  max: Infinity,
};

/** Hard cap for bars returned to the browser (memory / rendering protection). */
export const MAX_BARS = 5000;

export const isIntraday = (interval) => INTERVALS[interval] < 86400;

const SYMBOL_RE = /^[A-Za-z0-9.\-_=^/@]{1,40}$/;

/** Parses "provider:SYMBOL" (Twelve Data may append "@MIC", e.g. td:AAPL@XNAS). */
export function parseInstrumentId(id) {
  if (typeof id !== 'string') throw new HttpError('Brak parametru id', 400);
  const sep = id.indexOf(':');
  if (sep <= 0) throw new HttpError('Nieprawidłowy identyfikator instrumentu (oczekiwano "źródło:SYMBOL")', 400);
  const provider = id.slice(0, sep);
  const symbol = id.slice(sep + 1);
  if (!SYMBOL_RE.test(symbol) || symbol.includes('..')) throw new HttpError('Nieprawidłowy symbol instrumentu', 400);
  return { provider, symbol };
}

export function requireInterval(interval) {
  if (!Object.hasOwn(INTERVALS, interval)) throw new HttpError(`Nieobsługiwany interwał: ${interval}`, 400);
  return interval;
}

export function requireRange(range) {
  if (!Object.hasOwn(RANGES, range)) throw new HttpError(`Nieobsługiwany zakres: ${range}`, 400);
  return range;
}

/** Normalizes a daily+ bar time to 00:00 UTC of its exchange-local calendar date. */
export function toUtcMidnightOfLocalDate(unixSec, gmtOffsetSec = 0) {
  const local = unixSec + gmtOffsetSec;
  return local - (((local % 86400) + 86400) % 86400);
}

/** Validates, sorts and de-duplicates bars; drops bars with missing/invalid OHLC. */
export function sanitizeBars(bars) {
  const clean = bars
    .filter((b) => [b.time, b.open, b.high, b.low, b.close].every(Number.isFinite) && b.high >= b.low)
    .map((b) => ({ ...b, volume: Number.isFinite(b.volume) ? b.volume : 0 }))
    .sort((a, b) => a.time - b.time);
  const out = [];
  for (const b of clean) {
    if (out.length && out[out.length - 1].time === b.time) out[out.length - 1] = b; // keep latest duplicate
    else out.push(b);
  }
  return out.length > MAX_BARS ? out.slice(out.length - MAX_BARS) : out;
}

export function isoDate(unixSec) {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}
