import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ta from '../public/js/indicators/lib.js';
import { BUILTIN_INDICATORS, toColumns, normalizeParams, BUILTIN_BY_ID } from '../public/js/indicators/builtin.js';

const ref = JSON.parse(readFileSync(new URL('./fixtures/ta-reference.json', import.meta.url)));
const { open, high, low, close, volume } = ref.bars;

/** Compares series element-wise; null in the reference means "must be NaN". */
function assertSeries(actual, expected, name, tol = 1e-9) {
  assert.equal(actual.length, expected.length, `${name}: length`);
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    const a = actual[i];
    if (e === null) {
      assert.ok(Number.isNaN(a), `${name}[${i}]: expected NaN, got ${a}`);
    } else {
      assert.ok(Math.abs(a - e) <= tol * Math.max(1, Math.abs(e)), `${name}[${i}]: expected ${e}, got ${a}`);
    }
  }
}

test('SMA / EMA / WMA match reference', () => {
  assertSeries(ta.sma(close, 20), ref.sma20, 'sma20');
  assertSeries(ta.ema(close, 12), ref.ema12, 'ema12');
  assertSeries(ta.wma(close, 10), ref.wma10, 'wma10');
});

test('RSI and ATR (Wilder) match reference', () => {
  assertSeries(ta.rsi(close, 14), ref.rsi14, 'rsi14');
  assertSeries(ta.atr(high, low, close, 14), ref.atr14, 'atr14');
});

test('Bollinger, MACD, Stochastic, CCI, OBV match reference', () => {
  const bb = ta.bollinger(close, 20, 2);
  assertSeries(bb.upper, ref.bbUpper, 'bbUpper');
  assertSeries(bb.lower, ref.bbLower, 'bbLower');
  const m = ta.macd(close, 12, 26, 9);
  assertSeries(m.macd, ref.macd, 'macd');
  assertSeries(m.signal, ref.macdSignal, 'macdSignal');
  const st = ta.stoch(high, low, close, 14, 3, 3);
  assertSeries(st.k, ref.stochK, 'stochK');
  assertSeries(st.d, ref.stochD, 'stochD');
  assertSeries(ta.cci(high, low, close, 20), ref.cci20, 'cci20', 1e-7);
  assertSeries(ta.obv(close, volume), ref.obv, 'obv');
});

test('known small-case values', () => {
  assert.deepEqual(ta.sma([1, 2, 3, 4, 5], 3).slice(2), [2, 3, 4]);
  // EMA seeded with SMA(3)=2, alpha=0.5: 2 -> 3 -> 4
  assert.deepEqual(ta.ema([1, 2, 3, 4, 5], 3).slice(2), [2, 3, 4]);
  assert.deepEqual(ta.highest([1, 3, 2, 5, 4], 2).slice(1), [3, 3, 5, 5]);
  // Monotonic rise -> RSI 100; flat -> 50
  assert.equal(ta.rsi([1, 2, 3, 4, 5, 6], 3).at(-1), 100);
  assert.equal(ta.rsi([5, 5, 5, 5, 5], 3).at(-1), 50);
  assert.deepEqual(ta.crossover([1, 2, 3], [2, 2, 2]), [false, false, true]);
  assert.deepEqual(ta.crossunder([3, 2, 1], 2), [false, false, true]);
});

test('NaN handling: gaps reset SMA window, EMA skips missing values', () => {
  const s = ta.sma([1, 2, NaN, 4, 5, 6], 2);
  assert.ok(Number.isNaN(s[2]) && Number.isNaN(s[3]));
  assert.equal(s[4], 4.5);
  const e = ta.ema([NaN, 2, 4, NaN, 6], 2);
  assert.equal(e[2], 3); // seed
  assert.ok(Number.isNaN(e[3]));
  assert.ok(Math.abs(e[4] - (2 / 3) * 6 - (1 / 3) * 3) < 1e-12);
});

test('invalid lengths throw RangeError', () => {
  assert.throws(() => ta.sma([1, 2], 0), RangeError);
  assert.throws(() => ta.ema([1, 2], 1.5), RangeError);
});

test('ADX stays within [0, 100] and has expected warm-up', () => {
  const r = ta.adx(high, low, close, 14);
  const firstValid = r.adx.findIndex(Number.isFinite);
  assert.equal(firstValid, 27); // DM from bar 1, +13 for DI seed, +13 for ADX seed
  for (const v of r.adx.filter(Number.isFinite)) assert.ok(v >= 0 && v <= 100);
});

test('every built-in indicator computes plots aligned with bars', () => {
  const bars = close.map((c, i) => ({ time: i * 86400, open: open[i], high: high[i], low: low[i], close: c, volume: volume[i] }));
  const cols = toColumns(bars);
  for (const def of BUILTIN_INDICATORS) {
    const params = normalizeParams(def, {});
    const out = def.compute(cols, params);
    assert.ok(out.plots.length > 0, def.id);
    for (const p of out.plots) {
      assert.equal(p.values.length, bars.length, `${def.id}/${p.title}`);
      assert.ok(p.values.some(Number.isFinite), `${def.id}/${p.title} has values`);
    }
  }
});

test('normalizeParams rejects invalid input and keeps valid', () => {
  const def = BUILTIN_BY_ID.bb;
  assert.deepEqual(normalizeParams(def, { length: '30', mult: 2.5, source: 'hl2', color: '#ffffff' }), { length: 30, mult: 2.5, source: 'hl2', color: '#ffffff' });
  assert.deepEqual(normalizeParams(def, { length: -5, mult: 'x', source: 'evil', color: 'red;x' }), { length: 20, mult: 2, source: 'close', color: '#26a69a' });
});
