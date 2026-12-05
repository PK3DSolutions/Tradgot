/**
 * Technical-analysis primitives.
 *
 * Conventions:
 *  - Every series is a plain Array<number> aligned with the bar array.
 *  - Missing values (warm-up period, gaps) are NaN.
 *  - Smoothed averages (EMA, RMA) are seeded with the SMA of the first `length`
 *    valid values (TA-Lib / Wilder convention).
 *
 * This module is pure (no DOM, no I/O) so it is shared by the main thread,
 * the custom-indicator Web Worker and the Node.js test-suite.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function assertLength(length, name = 'length') {
  if (!Number.isInteger(length) || length < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${length}`);
  }
}

export function nanArray(n) {
  return new Array(n).fill(NaN);
}

/** Simple moving average. */
export function sma(src, length) {
  assertLength(length);
  const out = nanArray(src.length);
  let sum = 0;
  let valid = 0; // count of consecutive valid values in the window
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) {
      sum = 0;
      valid = 0;
      continue;
    }
    sum += v;
    valid++;
    if (valid > length) {
      sum -= src[i - length];
      valid = length;
    }
    if (valid === length) out[i] = sum / length;
  }
  return out;
}

/** Generic exponential smoothing with SMA seed; NaN inputs are skipped (state is kept). */
function smoothed(src, length, alpha) {
  const out = nanArray(src.length);
  let seedSum = 0;
  let seedCount = 0;
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) continue;
    if (!isNum(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === length) {
        prev = seedSum / length;
        out[i] = prev;
      }
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/** Exponential moving average, alpha = 2 / (length + 1). */
export function ema(src, length) {
  assertLength(length);
  return smoothed(src, length, 2 / (length + 1));
}

/** Wilder's moving average (RMA / SMMA), alpha = 1 / length. */
export function rma(src, length) {
  assertLength(length);
  return smoothed(src, length, 1 / length);
}

/** Linearly weighted moving average. */
export function wma(src, length) {
  assertLength(length);
  const out = nanArray(src.length);
  const denom = (length * (length + 1)) / 2;
  for (let i = length - 1; i < src.length; i++) {
    let acc = 0;
    let ok = true;
    for (let j = 0; j < length; j++) {
      const v = src[i - j];
      if (!isNum(v)) {
        ok = false;
        break;
      }
      acc += v * (length - j);
    }
    if (ok) out[i] = acc / denom;
  }
  return out;
}

/** Population standard deviation over a rolling window (as used by Bollinger Bands). */
export function stdev(src, length) {
  assertLength(length);
  const out = nanArray(src.length);
  const mean = sma(src, length);
  for (let i = length - 1; i < src.length; i++) {
    if (!isNum(mean[i])) continue;
    let acc = 0;
    for (let j = 0; j < length; j++) {
      const d = src[i - j] - mean[i];
      acc += d * d;
    }
    out[i] = Math.sqrt(acc / length);
  }
  return out;
}

function rollingExtreme(src, length, pick) {
  assertLength(length);
  const out = nanArray(src.length);
  for (let i = length - 1; i < src.length; i++) {
    let best = NaN;
    for (let j = 0; j < length; j++) {
      const v = src[i - j];
      if (!isNum(v)) {
        best = NaN;
        break;
      }
      best = isNum(best) ? pick(best, v) : v;
    }
    out[i] = best;
  }
  return out;
}

export const highest = (src, length) => rollingExtreme(src, length, Math.max);
export const lowest = (src, length) => rollingExtreme(src, length, Math.min);

/** Difference to the value `length` bars ago. */
export function change(src, length = 1) {
  assertLength(length);
  return src.map((v, i) => (i >= length ? v - src[i - length] : NaN));
}

/** Rate of change in percent. */
export function roc(src, length) {
  assertLength(length);
  return src.map((v, i) => (i >= length && src[i - length] !== 0 ? (100 * (v - src[i - length])) / src[i - length] : NaN));
}

/** True range. The first bar uses high - low. */
export function tr(high, low, close) {
  return high.map((h, i) => {
    if (i === 0) return h - low[i];
    const pc = close[i - 1];
    return Math.max(h - low[i], Math.abs(h - pc), Math.abs(low[i] - pc));
  });
}

/** Average true range (Wilder). */
export function atr(high, low, close, length = 14) {
  return rma(tr(high, low, close), length);
}

/** Relative strength index (Wilder). */
export function rsi(src, length = 14) {
  assertLength(length);
  const up = nanArray(src.length);
  const down = nanArray(src.length);
  for (let i = 1; i < src.length; i++) {
    const d = src[i] - src[i - 1];
    if (!isNum(d)) continue;
    up[i] = Math.max(d, 0);
    down[i] = Math.max(-d, 0);
  }
  const avgUp = rma(up, length);
  const avgDown = rma(down, length);
  return avgUp.map((u, i) => {
    const dn = avgDown[i];
    if (!isNum(u) || !isNum(dn)) return NaN;
    if (dn === 0) return u === 0 ? 50 : 100;
    return 100 - 100 / (1 + u / dn);
  });
}

/** MACD: returns { macd, signal, hist }. */
export function macd(src, fast = 12, slow = 26, signalLength = 9) {
  const f = ema(src, fast);
  const s = ema(src, slow);
  const line = f.map((v, i) => v - s[i]);
  const signal = ema(line, signalLength);
  const hist = line.map((v, i) => v - signal[i]);
  return { macd: line, signal, hist };
}

/** Stochastic oscillator: returns { k, d }. */
export function stoch(high, low, close, kLength = 14, kSmooth = 3, dLength = 3) {
  const hh = highest(high, kLength);
  const ll = lowest(low, kLength);
  const raw = close.map((c, i) => {
    const range = hh[i] - ll[i];
    if (!isNum(range)) return NaN;
    return range === 0 ? 50 : (100 * (c - ll[i])) / range;
  });
  const k = sma(raw, kSmooth);
  const d = sma(k, dLength);
  return { k, d };
}

/** Bollinger Bands: returns { basis, upper, lower }. */
export function bollinger(src, length = 20, mult = 2) {
  const basis = sma(src, length);
  const dev = stdev(src, length);
  return {
    basis,
    upper: basis.map((b, i) => b + mult * dev[i]),
    lower: basis.map((b, i) => b - mult * dev[i]),
  };
}

/** Donchian channel: returns { upper, lower, middle }. */
export function donchian(high, low, length = 20) {
  const upper = highest(high, length);
  const lower = lowest(low, length);
  return { upper, lower, middle: upper.map((u, i) => (u + lower[i]) / 2) };
}

/** Commodity channel index (typical price, mean absolute deviation). */
export function cci(high, low, close, length = 20) {
  assertLength(length);
  const tp = close.map((c, i) => (high[i] + low[i] + c) / 3);
  const mean = sma(tp, length);
  return tp.map((v, i) => {
    if (!isNum(mean[i])) return NaN;
    let md = 0;
    for (let j = 0; j < length; j++) md += Math.abs(tp[i - j] - mean[i]);
    md /= length;
    return md === 0 ? 0 : (v - mean[i]) / (0.015 * md);
  });
}

/** On-balance volume. */
export function obv(close, volume) {
  const out = nanArray(close.length);
  let acc = 0;
  for (let i = 0; i < close.length; i++) {
    if (i > 0) {
      const vol = isNum(volume[i]) ? volume[i] : 0;
      if (close[i] > close[i - 1]) acc += vol;
      else if (close[i] < close[i - 1]) acc -= vol;
    }
    out[i] = acc;
  }
  return out;
}

/** Average directional index (Wilder): returns { adx, plusDI, minusDI }. */
export function adx(high, low, close, length = 14) {
  const n = high.length;
  const plusDM = nanArray(n);
  const minusDM = nanArray(n);
  for (let i = 1; i < n; i++) {
    const upMove = high[i] - high[i - 1];
    const downMove = low[i - 1] - low[i];
    plusDM[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDM[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }
  const trRaw = tr(high, low, close);
  trRaw[0] = NaN; // align with DM, which starts at bar 1
  const atrS = rma(trRaw, length);
  const plusDI = rma(plusDM, length).map((v, i) => (atrS[i] ? (100 * v) / atrS[i] : NaN));
  const minusDI = rma(minusDM, length).map((v, i) => (atrS[i] ? (100 * v) / atrS[i] : NaN));
  const dx = plusDI.map((p, i) => {
    const m = minusDI[i];
    const s = p + m;
    if (!isNum(s)) return NaN;
    return s === 0 ? 0 : (100 * Math.abs(p - m)) / s;
  });
  return { adx: rma(dx, length), plusDI, minusDI };
}

/** Volume-weighted average price, cumulative over the loaded range. */
export function vwap(high, low, close, volume) {
  let pv = 0;
  let vol = 0;
  return close.map((c, i) => {
    const v = isNum(volume[i]) ? volume[i] : 0;
    pv += ((high[i] + low[i] + c) / 3) * v;
    vol += v;
    return vol > 0 ? pv / vol : NaN;
  });
}

/** true where `a` crosses above `b` on this bar. */
export function crossover(a, b) {
  const bv = (i) => (Array.isArray(b) ? b[i] : b);
  return a.map((v, i) => i > 0 && a[i - 1] <= bv(i - 1) && v > bv(i));
}

/** true where `a` crosses below `b` on this bar. */
export function crossunder(a, b) {
  const bv = (i) => (Array.isArray(b) ? b[i] : b);
  return a.map((v, i) => i > 0 && a[i - 1] >= bv(i - 1) && v < bv(i));
}

/** Shift a series forward (positive offset) or backward. */
export function offset(src, by) {
  if (!Number.isInteger(by)) throw new RangeError('offset must be an integer');
  return src.map((_, i) => {
    const j = i - by;
    return j >= 0 && j < src.length ? src[j] : NaN;
  });
}

export { isNum };
