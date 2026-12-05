import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScript } from '../public/js/indicators/script-runtime.js';
import { toColumns } from '../public/js/indicators/builtin.js';

const bars = Array.from({ length: 50 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 5);
  return { time: i * 86400, open: c - 0.5, high: c + 1, low: c - 1, close: c, volume: 1000 };
});
const cols = toColumns(bars);

test('runs template-like script with inputs, plots and markers', () => {
  const r = runScript(`
    const f = input('fast', 3, { min: 1, max: 10 });
    const s = input('slow', 8);
    plot(ema(close, f), { title: 'f', color: '#fff' });
    plot(ta.sma(close, s), { title: 's', style: 'histogram' });
    marker(crossover(ema(close, f), sma(close, s)), { text: 'B', position: 'below' });
    hline(100, { title: 'mid' });
  `, cols, { fast: 50 });
  assert.equal(r.plots.length, 2);
  assert.equal(r.plots[1].style, 'histogram');
  assert.deepEqual(r.inputs.map((i) => i.key), ['fast', 'slow']);
  assert.ok(r.markers.length > 0 && r.markers.every((m) => m.position === 'below'));
  assert.equal(r.hlines[0].value, 100);
});

test('input values are clamped to declared range and rounded for integer defaults', () => {
  const r = runScript(`const v = input('x', 5, { min: 2, max: 9 }); plot(series(() => v));`, cols, { x: 42.7 });
  assert.equal(r.plots[0].values[0], 9);
  const r2 = runScript(`const v = input('x', 5); plot(series(() => v));`, cols, { x: 3.6 });
  assert.equal(r2.plots[0].values[0], 4);
});

test('plot length mismatch and empty scripts are reported', () => {
  assert.throws(() => runScript('plot([1,2,3])', cols), /długość 3, oczekiwano 50/);
  assert.throws(() => runScript('const a = 1;', cols), /nic nie rysuje/);
  assert.throws(() => runScript('plot(', cols), SyntaxError);
});

test('network/global APIs are shadowed inside scripts', () => {
  const r = runScript(`
    const leaked = [typeof fetch, typeof XMLHttpRequest, typeof self, typeof globalThis, typeof window, typeof importScripts]
      .filter((t) => t !== 'undefined').length;
    plot(series(() => leaked));
  `, cols);
  assert.equal(r.plots[0].values[0], 0);
});

test('booleans are converted to 0/1 in plots', () => {
  const r = runScript('plot(crossover(close, 100))', cols);
  assert.ok(r.plots[0].values.every((v) => v === 0 || v === 1));
});
