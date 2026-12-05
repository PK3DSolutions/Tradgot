/**
 * Event / price interaction analysis. Pure functions, shared with tests.
 *
 * Bars: [{ time (unix seconds, bar open), open, high, low, close, volume }], ascending.
 * A bar covers [bar.time, nextBar.time).
 */

/** Index of the last bar whose open time is <= t, or -1. */
export function barIndexAt(bars, t) {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Index of the bar whose period [open, next open) contains `t`, or -1 when `t` is before the
 * first bar or after the end of the last bar (its period is estimated from the previous spacing).
 */
export function containingBarIndex(bars, t) {
  const i = barIndexAt(bars, t);
  if (i < 0) return -1;
  if (i === bars.length - 1) {
    const period = i > 0 ? bars[i].time - bars[i - 1].time : 86400;
    if (t >= bars[i].time + period) return -1;
  }
  return i;
}

/** Smallest spacing between consecutive bars (≈ bar duration), from the last 100 bars. */
export function minBarSpacing(bars) {
  let min = Infinity;
  for (let i = Math.max(1, bars.length - 100); i < bars.length; i++) {
    const d = bars[i].time - bars[i - 1].time;
    if (d > 0 && d < min) min = d;
  }
  return Number.isFinite(min) ? min : 86400;
}

/** Simple returns of closes; returns[i] = close[i]/close[i-1] - 1 (NaN for i = 0). */
export function closeReturns(bars) {
  return bars.map((b, i) => (i === 0 || !bars[i - 1].close ? NaN : b.close / bars[i - 1].close - 1));
}

function meanStd(values) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return { mean: NaN, std: NaN };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const variance = v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1);
  return { mean, std: Math.sqrt(variance) };
}

/**
 * Price reaction to an event.
 *
 * anchor bar k = the bar that contains the event (or the next bar when the event falls into a
 * non-trading gap such as a weekend); when the event is known to occur
 * after the session close (`afterClose: true`, e.g. earnings "amc"), the next bar is used.
 * Reference price = close of bar k-1 (last close fully before the event).
 *
 * Returns null if the event is outside the loaded range.
 *   d0       – return of the anchor bar
 *   d5       – cumulative return to the close of bar k+4 (5 bars incl. anchor), NaN if not available
 *   zScore   – d0 expressed in standard deviations of returns over the `lookback` bars before k-1
 */
export function priceReaction(bars, eventTime, { afterClose = false, lookback = 60 } = {}) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  let k = containingBarIndex(bars, eventTime);
  if (k < 0) return null;
  // Event inside a non-trading gap (weekend, holiday): the next bar is the first to react.
  if (eventTime >= bars[k].time + minBarSpacing(bars)) k += 1;
  if (afterClose) k += 1;
  if (k < 1 || k >= bars.length) return null;

  const ref = bars[k - 1].close;
  const d0 = bars[k].close / ref - 1;
  const d5 = k + 4 < bars.length ? bars[k + 4].close / ref - 1 : NaN;

  const rets = closeReturns(bars).slice(Math.max(1, k - lookback), k);
  const { std } = meanStd(rets);
  const zScore = Number.isFinite(std) && std > 0 ? d0 / std : NaN;

  return { anchorIndex: k, anchorTime: bars[k].time, refClose: ref, d0, d5, zScore };
}

/**
 * Detects statistically unusual bars.
 *  - return anomaly: |r| > zThreshold · σ(previous `window` returns)
 *  - volume anomaly: volume > volumeMultiple · mean(previous `window` volumes)
 * Only past data is used for each bar's baseline (no look-ahead).
 */
export function detectAnomalies(bars, { window = 60, zThreshold = 3, volumeMultiple = 3 } = {}) {
  const out = [];
  if (!Array.isArray(bars) || bars.length <= window) return out;
  const rets = closeReturns(bars);
  for (let i = window + 1; i < bars.length; i++) {
    const { std } = meanStd(rets.slice(i - window, i));
    const r = rets[i];
    const vols = bars.slice(i - window, i).map((b) => b.volume).filter((v) => Number.isFinite(v) && v > 0);
    const avgVol = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : NaN;
    const z = std > 0 ? r / std : NaN;
    const volRatio = avgVol > 0 && Number.isFinite(bars[i].volume) ? bars[i].volume / avgVol : NaN;

    const retHit = Number.isFinite(z) && Math.abs(z) >= zThreshold;
    const volHit = Number.isFinite(volRatio) && volRatio >= volumeMultiple;
    if (retHit || volHit) {
      out.push({ index: i, time: bars[i].time, ret: r, zScore: z, volumeRatio: volRatio, returnAnomaly: retHit, volumeAnomaly: volHit });
    }
  }
  return out;
}
