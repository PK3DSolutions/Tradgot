/**
 * Runtime for user-defined indicator scripts (pure; used by the Web Worker and tests).
 * The script body receives the bar columns, all ./lib.js functions and the drawing API
 * (input, series, plot, hline, marker) as parameters. Names in BLOCKED are shadowed with
 * `undefined` so scripts do not reach network / global APIs by accident.
 */
import * as ta from './lib.js';

// Note: `close` (worker.close) is intentionally absent – the price series of that name shadows it.
const BLOCKED = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'postMessage', 'self', 'globalThis', 'window', 'document', 'localStorage'];

const MAX_PLOTS = 20;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

const toNum = (v) => (typeof v === 'number' ? v : v === true ? 1 : v === false ? 0 : v == null ? NaN : Number(v));

export function runScript(code, cols, inputValues = {}) {
  const n = cols.close.length;
  const plots = [];
  const hlines = [];
  const markers = [];
  const declaredInputs = [];

  const checkSeries = (values, fn) => {
    if (!values || typeof values.length !== 'number') throw new TypeError(`${fn}(): pierwszy argument musi być tablicą`);
    if (values.length !== n) throw new RangeError(`${fn}(): tablica ma długość ${values.length}, oczekiwano ${n} (liczba świec)`);
  };

  const api = {
    ...ta,
    ta,
    time: cols.time,
    open: cols.open,
    high: cols.high,
    low: cols.low,
    close: cols.close,
    volume: cols.volume,
    hl2: cols.hl2,
    hlc3: cols.hlc3,
    ohlc4: cols.ohlc4,
    n,
    /** Declares a numeric parameter editable in the UI; returns its current value. */
    input(key, def, opts = {}) {
      if (!KEY_RE.test(key)) throw new Error(`input(): nieprawidłowa nazwa parametru "${key}"`);
      if (typeof def !== 'number' || !Number.isFinite(def)) throw new Error(`input("${key}"): wartość domyślna musi być liczbą`);
      if (!declaredInputs.some((d) => d.key === key)) {
        declaredInputs.push({ key, default: def, label: String(opts.label ?? key), min: opts.min, max: opts.max, step: opts.step });
      }
      let v = Number(inputValues[key]);
      if (!Number.isFinite(v)) v = def;
      if (Number.isFinite(opts.min)) v = Math.max(opts.min, v);
      if (Number.isFinite(opts.max)) v = Math.min(opts.max, v);
      return Number.isInteger(def) && !opts.step ? Math.round(v) : v;
    },
    /** Builds a series of length n from fn(i). */
    series(fn) {
      return Array.from({ length: n }, (_, i) => toNum(fn(i)));
    },
    plot(values, opts = {}) {
      checkSeries(values, 'plot');
      if (plots.length >= MAX_PLOTS) throw new Error(`Maksymalnie ${MAX_PLOTS} wykresów na wskaźnik`);
      plots.push({
        title: String(opts.title ?? `Plot ${plots.length + 1}`).slice(0, 40),
        values: Array.from(values, toNum),
        color: typeof opts.color === 'string' ? opts.color : undefined,
        style: opts.style === 'histogram' ? 'histogram' : 'line',
        lineWidth: Number.isFinite(opts.lineWidth) ? Math.min(5, Math.max(1, opts.lineWidth)) : undefined,
      });
    },
    hline(value, opts = {}) {
      if (!Number.isFinite(value)) throw new Error('hline(): wartość musi być liczbą');
      hlines.push({ value, title: String(opts.title ?? ''), color: typeof opts.color === 'string' ? opts.color : undefined });
    },
    /** Places a marker on every bar where cond[i] is truthy. */
    marker(cond, opts = {}) {
      checkSeries(cond, 'marker');
      for (let i = 0; i < n; i++) {
        if (cond[i]) {
          markers.push({
            index: i,
            text: String(opts.text ?? '').slice(0, 12),
            position: opts.position === 'below' ? 'below' : 'above',
            color: typeof opts.color === 'string' ? opts.color : undefined,
            shape: ['circle', 'square', 'arrowUp', 'arrowDown'].includes(opts.shape) ? opts.shape : undefined,
          });
        }
      }
      if (markers.length > 2000) throw new Error('Zbyt wiele markerów (> 2000)');
    },
  };

  const names = Object.keys(api);
  // eslint-disable-next-line no-new-func
  const fn = new Function(...names, ...BLOCKED, `"use strict";\n${code}\n`);
  fn(...names.map((k) => api[k]), ...BLOCKED.map(() => undefined));
  if (!plots.length && !markers.length && !hlines.length) throw new Error('Skrypt nic nie rysuje – użyj plot(), hline() lub marker()');
  return { plots, hlines, markers, inputs: declaredInputs };
}
