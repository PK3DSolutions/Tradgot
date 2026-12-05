/** Persisted UI state (localStorage) with defensive parsing. */

const PREFIX = 'ma.';

function read(key, fallback, validate = () => true) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    const v = JSON.parse(raw);
    return validate(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage write failed', err);
  }
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export const DEFAULT_WATCHLIST = [
  { id: 'binance:BTCUSDT', symbol: 'BTCUSDT', name: 'BTC / USDT' },
  { id: 'binance:ETHUSDT', symbol: 'ETHUSDT', name: 'ETH / USDT' },
  { id: 'yahoo:AAPL', symbol: 'AAPL', name: 'Apple Inc.' },
  { id: 'yahoo:PKN.WA', symbol: 'PKN.WA', name: 'ORLEN S.A.' },
  { id: 'yahoo:^GSPC', symbol: '^GSPC', name: 'S&P 500' },
  { id: 'yahoo:EURPLN=X', symbol: 'EURPLN=X', name: 'EUR/PLN' },
  { id: 'yahoo:GC=F', symbol: 'GC=F', name: 'Złoto (futures)' },
];

export const store = {
  watchlist: () => read('watchlist', DEFAULT_WATCHLIST, Array.isArray),
  setWatchlist: (v) => write('watchlist', v),

  settings: () => ({ interval: '1d', range: '1y', chartType: 'candles', provider: 'binance', showEventMarkers: true, ...read('settings', {}, isObj) }),
  setSettings: (v) => write('settings', v),

  lastInstrument: () => read('lastInstrument', null, isObj),
  setLastInstrument: (v) => write('lastInstrument', v),

  /** Active indicator instances: [{ uid, kind: 'builtin'|'custom', ref, params }] */
  indicators: () => read('indicators', [{ uid: 'i1', kind: 'builtin', ref: 'ema', params: { length: 50 } }, { uid: 'i2', kind: 'builtin', ref: 'rsi', params: {} }], Array.isArray),
  setIndicators: (v) => write('indicators', v),

  drawings: (id) => read(`drawings.${id}`, [], Array.isArray),
  setDrawings: (id, v) => write(`drawings.${id}`, v),
};
