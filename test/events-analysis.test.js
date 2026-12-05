import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barIndexAt, containingBarIndex, priceReaction, detectAnomalies } from '../public/js/analysis/events-analysis.js';
import { withReactions, anomalyEvents, reactionStats } from '../public/js/events-tab.js';

const DAY = 86400;
const mk = (closes, volumes) => closes.map((c, i) => ({ time: i * DAY, open: c, high: c, low: c, close: c, volume: volumes?.[i] ?? 100 }));

test('barIndexAt finds containing bar', () => {
  const bars = mk([1, 2, 3]);
  assert.equal(barIndexAt(bars, -1), -1);
  assert.equal(barIndexAt(bars, 0), 0);
  assert.equal(barIndexAt(bars, DAY + 5), 1);
  assert.equal(barIndexAt(bars, 10 * DAY), 2);
});

test('containingBarIndex rejects times outside the data range', () => {
  const bars = mk([1, 2, 3]);
  assert.equal(containingBarIndex(bars, -1), -1);
  assert.equal(containingBarIndex(bars, 1.5 * DAY), 1);
  assert.equal(containingBarIndex(bars, 2 * DAY + 100), 2);
  assert.equal(containingBarIndex(bars, 3 * DAY), -1); // after the end of the last bar
  const weekly = [0, 7, 14].map((d) => ({ time: d * DAY, close: 1 }));
  assert.equal(containingBarIndex(weekly, 17 * DAY), 2); // inside the last week
  assert.equal(containingBarIndex(weekly, 21 * DAY), -1);
});

test('priceReaction: D0, D+5 and afterClose shift', () => {
  const bars = mk([100, 100, 110, 111, 112, 113, 120, 121]);
  const r = priceReaction(bars, 2 * DAY + 3600);
  assert.equal(r.anchorIndex, 2);
  assert.ok(Math.abs(r.d0 - 0.1) < 1e-12);
  assert.ok(Math.abs(r.d5 - 0.2) < 1e-12); // close[6]=120 vs ref 100
  const amc = priceReaction(bars, 1 * DAY, { afterClose: true });
  assert.equal(amc.anchorIndex, 2);
  assert.equal(priceReaction(bars, -5), null);
  assert.equal(priceReaction(bars, 0), null); // no reference close before the first bar
  assert.ok(Number.isNaN(priceReaction(bars, 5 * DAY).d5)); // not enough bars ahead
  assert.equal(priceReaction(bars, 8 * DAY + 10), null); // after the last bar
});

test('priceReaction: weekend event reacts on the next session', () => {
  // Mon..Fri, then Mon..Fri (weekend gap between index 4 and 5)
  const days = [0, 1, 2, 3, 4, 7, 8, 9, 10, 11];
  const closes = [100, 101, 102, 103, 104, 110, 111, 112, 113, 114];
  const bars = days.map((d, i) => ({ time: d * DAY, open: closes[i], high: closes[i], low: closes[i], close: closes[i], volume: 1 }));
  const sat = priceReaction(bars, 5 * DAY + 3600);
  assert.equal(sat.anchorIndex, 5);
  assert.ok(Math.abs(sat.d0 - (110 / 104 - 1)) < 1e-12);
  assert.equal(priceReaction(bars, 4 * DAY + 3600).anchorIndex, 4); // Friday stays Friday
});

test('priceReaction zScore uses only prior returns', () => {
  // alternating ±1% then a +10% jump
  const closes = [100];
  for (let i = 1; i < 70; i++) closes.push(closes[i - 1] * (i % 2 ? 1.01 : 0.99));
  closes.push(closes.at(-1) * 1.1);
  const bars = mk(closes);
  const r = priceReaction(bars, (closes.length - 1) * DAY);
  assert.ok(r.zScore > 8, `z=${r.zScore}`);
});

test('detectAnomalies flags return and volume outliers without look-ahead', () => {
  const closes = [100];
  for (let i = 1; i < 80; i++) closes.push(closes[i - 1] * (i % 2 ? 1.005 : 0.995));
  const vols = closes.map(() => 1000);
  closes[70] = closes[69] * 0.9; // -10% shock
  for (let i = 71; i < 80; i++) closes[i] = closes[i - 1] * (i % 2 ? 1.005 : 0.995);
  vols[75] = 5000; // 5x volume
  const a = detectAnomalies(mk(closes, vols), { window: 60, zThreshold: 3, volumeMultiple: 3 });
  const idx = a.map((x) => x.index);
  assert.ok(idx.includes(70), 'return anomaly at 70');
  assert.ok(idx.includes(75), 'volume anomaly at 75');
  assert.ok(a.find((x) => x.index === 70).returnAnomaly);
  assert.ok(a.find((x) => x.index === 75).volumeAnomaly);
  assert.deepEqual(detectAnomalies(mk([1, 2, 3])), []);
});

test('withReactions skips future events; stats aggregate per type', () => {
  const bars = mk([100, 100, 110, 111, 112, 113, 120]);
  const future = Math.floor(Date.now() / 1000) + 30 * DAY;
  const evs = withReactions([
    { id: 'a', type: 'earnings', time: 2 * DAY, title: 'x' },
    { id: 'b', type: 'earnings', time: future, title: 'y' },
  ], bars);
  assert.ok(evs[0].reaction && evs[1].reaction === null);
  const stats = reactionStats(evs);
  assert.equal(stats.length, 1);
  assert.equal(stats[0].count, 1);
  assert.ok(Math.abs(stats[0].medianAbsD0 - 0.1) < 1e-12);
  assert.equal(anomalyEvents(bars).length, 0);
});
