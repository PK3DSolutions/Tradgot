/**
 * Built-in indicator definitions.
 *
 * Each definition is declarative:
 *   id, name, overlay (true = drawn on the price pane, false = own pane),
 *   params: [{ key, label, type: 'int'|'float'|'source'|'color', default, min, max }]
 *   compute(cols, params) -> { plots: [{ title, values, color, style }], levels?: number[] }
 *
 * `cols` is produced by toColumns() and exposes open/high/low/close/volume/hl2/hlc3/ohlc4.
 */
import * as ta from './lib.js';

export const SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'];

/** Converts an array of OHLCV bars into column arrays. */
export function toColumns(bars) {
  const n = bars.length;
  const cols = {
    time: new Array(n),
    open: new Array(n),
    high: new Array(n),
    low: new Array(n),
    close: new Array(n),
    volume: new Array(n),
    hl2: new Array(n),
    hlc3: new Array(n),
    ohlc4: new Array(n),
  };
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    cols.time[i] = b.time;
    cols.open[i] = b.open;
    cols.high[i] = b.high;
    cols.low[i] = b.low;
    cols.close[i] = b.close;
    cols.volume[i] = b.volume ?? NaN;
    cols.hl2[i] = (b.high + b.low) / 2;
    cols.hlc3[i] = (b.high + b.low + b.close) / 3;
    cols.ohlc4[i] = (b.open + b.high + b.low + b.close) / 4;
  }
  return cols;
}

const len = (def, label = 'Okres', max = 1000) => ({ key: 'length', label, type: 'int', default: def, min: 1, max });
const src = { key: 'source', label: 'Źródło', type: 'source', default: 'close' };
const color = (def, key = 'color', label = 'Kolor') => ({ key, label, type: 'color', default: def });

export const BUILTIN_INDICATORS = [
  {
    id: 'sma',
    name: 'SMA – średnia krocząca prosta',
    overlay: true,
    params: [len(20), src, color('#f5a623')],
    compute: (c, p) => ({ plots: [{ title: `SMA ${p.length}`, values: ta.sma(c[p.source], p.length), color: p.color }] }),
  },
  {
    id: 'ema',
    name: 'EMA – średnia wykładnicza',
    overlay: true,
    params: [len(50), src, color('#2962ff')],
    compute: (c, p) => ({ plots: [{ title: `EMA ${p.length}`, values: ta.ema(c[p.source], p.length), color: p.color }] }),
  },
  {
    id: 'wma',
    name: 'WMA – średnia ważona',
    overlay: true,
    params: [len(20), src, color('#ab47bc')],
    compute: (c, p) => ({ plots: [{ title: `WMA ${p.length}`, values: ta.wma(c[p.source], p.length), color: p.color }] }),
  },
  {
    id: 'bb',
    name: 'Wstęgi Bollingera',
    overlay: true,
    params: [len(20), { key: 'mult', label: 'Mnożnik σ', type: 'float', default: 2, min: 0.1, max: 10 }, src, color('#26a69a')],
    compute: (c, p) => {
      const r = ta.bollinger(c[p.source], p.length, p.mult);
      return {
        plots: [
          { title: 'BB basis', values: r.basis, color: p.color, lineStyle: 2 },
          { title: 'BB upper', values: r.upper, color: p.color },
          { title: 'BB lower', values: r.lower, color: p.color },
        ],
      };
    },
  },
  {
    id: 'donchian',
    name: 'Kanał Donchiana',
    overlay: true,
    params: [len(20), color('#7e57c2')],
    compute: (c, p) => {
      const r = ta.donchian(c.high, c.low, p.length);
      return {
        plots: [
          { title: 'DC upper', values: r.upper, color: p.color },
          { title: 'DC middle', values: r.middle, color: p.color, lineStyle: 2 },
          { title: 'DC lower', values: r.lower, color: p.color },
        ],
      };
    },
  },
  {
    id: 'vwap',
    name: 'VWAP (zakres wczytany)',
    overlay: true,
    params: [color('#ff7043')],
    compute: (c, p) => ({ plots: [{ title: 'VWAP', values: ta.vwap(c.high, c.low, c.close, c.volume), color: p.color }] }),
  },
  {
    id: 'rsi',
    name: 'RSI',
    overlay: false,
    params: [len(14), src, color('#7e57c2')],
    compute: (c, p) => ({ plots: [{ title: `RSI ${p.length}`, values: ta.rsi(c[p.source], p.length), color: p.color }], levels: [30, 50, 70] }),
  },
  {
    id: 'macd',
    name: 'MACD',
    overlay: false,
    params: [
      { key: 'fast', label: 'Szybka', type: 'int', default: 12, min: 1, max: 500 },
      { key: 'slow', label: 'Wolna', type: 'int', default: 26, min: 1, max: 500 },
      { key: 'signal', label: 'Sygnał', type: 'int', default: 9, min: 1, max: 500 },
      src,
    ],
    compute: (c, p) => {
      const r = ta.macd(c[p.source], p.fast, p.slow, p.signal);
      return {
        plots: [
          { title: 'Histogram', values: r.hist, style: 'histogram', colorUp: '#26a69a80', colorDown: '#ef535080' },
          { title: 'MACD', values: r.macd, color: '#2962ff' },
          { title: 'Signal', values: r.signal, color: '#ff6d00' },
        ],
        levels: [0],
      };
    },
  },
  {
    id: 'stoch',
    name: 'Oscylator stochastyczny',
    overlay: false,
    params: [
      { key: 'k', label: '%K okres', type: 'int', default: 14, min: 1, max: 500 },
      { key: 'smooth', label: '%K wygładzenie', type: 'int', default: 3, min: 1, max: 100 },
      { key: 'd', label: '%D okres', type: 'int', default: 3, min: 1, max: 100 },
    ],
    compute: (c, p) => {
      const r = ta.stoch(c.high, c.low, c.close, p.k, p.smooth, p.d);
      return {
        plots: [
          { title: '%K', values: r.k, color: '#2962ff' },
          { title: '%D', values: r.d, color: '#ff6d00' },
        ],
        levels: [20, 80],
      };
    },
  },
  {
    id: 'atr',
    name: 'ATR – średni rzeczywisty zakres',
    overlay: false,
    params: [len(14), color('#ef5350')],
    compute: (c, p) => ({ plots: [{ title: `ATR ${p.length}`, values: ta.atr(c.high, c.low, c.close, p.length), color: p.color }] }),
  },
  {
    id: 'adx',
    name: 'ADX / DMI',
    overlay: false,
    params: [len(14)],
    compute: (c, p) => {
      const r = ta.adx(c.high, c.low, c.close, p.length);
      return {
        plots: [
          { title: 'ADX', values: r.adx, color: '#f5a623' },
          { title: '+DI', values: r.plusDI, color: '#26a69a' },
          { title: '-DI', values: r.minusDI, color: '#ef5350' },
        ],
        levels: [25],
      };
    },
  },
  {
    id: 'cci',
    name: 'CCI',
    overlay: false,
    params: [len(20), color('#26c6da')],
    compute: (c, p) => ({ plots: [{ title: `CCI ${p.length}`, values: ta.cci(c.high, c.low, c.close, p.length), color: p.color }], levels: [-100, 0, 100] }),
  },
  {
    id: 'obv',
    name: 'OBV – wolumen narastający',
    overlay: false,
    params: [color('#8d6e63')],
    compute: (c, p) => ({ plots: [{ title: 'OBV', values: ta.obv(c.close, c.volume), color: p.color }] }),
  },
  {
    id: 'roc',
    name: 'ROC – tempo zmian (%)',
    overlay: false,
    params: [len(12), src, color('#66bb6a')],
    compute: (c, p) => ({ plots: [{ title: `ROC ${p.length}`, values: ta.roc(c[p.source], p.length), color: p.color }], levels: [0] }),
  },
];

export const BUILTIN_BY_ID = Object.fromEntries(BUILTIN_INDICATORS.map((d) => [d.id, d]));

/**
 * Validates user-supplied parameters against the definition and fills defaults.
 * Invalid values are replaced with defaults (never throws on bad UI input).
 */
export function normalizeParams(def, raw = {}) {
  const out = {};
  for (const p of def.params) {
    const v = raw[p.key];
    switch (p.type) {
      case 'int': {
        const n = Number.parseInt(v, 10);
        out[p.key] = Number.isInteger(n) && n >= (p.min ?? 1) && n <= (p.max ?? 1e6) ? n : p.default;
        break;
      }
      case 'float': {
        const n = Number.parseFloat(v);
        out[p.key] = Number.isFinite(n) && n >= (p.min ?? -Infinity) && n <= (p.max ?? Infinity) ? n : p.default;
        break;
      }
      case 'source':
        out[p.key] = SOURCES.includes(v) ? v : p.default;
        break;
      case 'color':
        out[p.key] = typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? v : p.default;
        break;
      default:
        out[p.key] = p.default;
    }
  }
  return out;
}
