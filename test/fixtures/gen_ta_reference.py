"""Generates independent reference values for test/indicators.test.js.

Uses pandas rolling windows where possible and straightforward loops for
recursive averages (SMA-seeded EMA / Wilder RMA). Run: python3 test/fixtures/gen_ta_reference.py
"""
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

rng = np.random.default_rng(42)
n = 300
close = 100 * np.exp(np.cumsum(rng.normal(0, 0.015, n)))
open_ = np.concatenate([[close[0]], close[:-1]]) * (1 + rng.normal(0, 0.003, n))
high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.006, n)))
low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.006, n)))
volume = rng.integers(1_000, 100_000, n).astype(float)

s_close = pd.Series(close)


def seeded(values, length, alpha):
    out = [math.nan] * len(values)
    prev = None
    valid = []
    for i, v in enumerate(values):
        if v is None or (isinstance(v, float) and math.isnan(v)):
            continue
        if prev is None:
            valid.append(v)
            if len(valid) == length:
                prev = sum(valid) / length
                out[i] = prev
            continue
        prev = alpha * v + (1 - alpha) * prev
        out[i] = prev
    return out


def ema(values, length):
    return seeded(values, length, 2 / (length + 1))


def rma(values, length):
    return seeded(values, length, 1 / length)


def rsi(values, length):
    up = [math.nan] + [max(values[i] - values[i - 1], 0) for i in range(1, len(values))]
    dn = [math.nan] + [max(values[i - 1] - values[i], 0) for i in range(1, len(values))]
    au, ad = rma(up, length), rma(dn, length)
    return [math.nan if math.isnan(u) else (100 if d == 0 else 100 - 100 / (1 + u / d)) for u, d in zip(au, ad)]


tr = [high[0] - low[0]] + [max(high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1])) for i in range(1, n)]
sma20 = s_close.rolling(20).mean()
std20 = s_close.rolling(20).std(ddof=0)
ema12, ema26 = ema(list(close), 12), ema(list(close), 26)
macd_line = [a - b for a, b in zip(ema12, ema26)]
signal = ema(macd_line, 9)
weights = np.arange(1, 11)
wma10 = s_close.rolling(10).apply(lambda w: np.dot(w, weights) / weights.sum(), raw=True)
hh = pd.Series(high).rolling(14).max()
ll = pd.Series(low).rolling(14).min()
raw_k = 100 * (s_close - ll) / (hh - ll)
k = raw_k.rolling(3).mean()
d = k.rolling(3).mean()
tp = (pd.Series(high) + pd.Series(low) + s_close) / 3
tp_mean = tp.rolling(20).mean()
mad = tp.rolling(20).apply(lambda w: np.mean(np.abs(w - w.mean())), raw=True)
cci = (tp - tp_mean) / (0.015 * mad)
obv = [0.0]
for i in range(1, n):
    obv.append(obv[-1] + (volume[i] if close[i] > close[i - 1] else -volume[i] if close[i] < close[i - 1] else 0))


def clean(xs):
    return [None if (x is None or (isinstance(x, float) and math.isnan(x))) else float(x) for x in xs]


ref = {
    'bars': {'open': open_.tolist(), 'high': high.tolist(), 'low': low.tolist(), 'close': close.tolist(), 'volume': volume.tolist()},
    'sma20': clean(sma20.tolist()),
    'ema12': clean(ema12),
    'wma10': clean(wma10.tolist()),
    'rsi14': clean(rsi(list(close), 14)),
    'atr14': clean(rma(tr, 14)),
    'bbUpper': clean((sma20 + 2 * std20).tolist()),
    'bbLower': clean((sma20 - 2 * std20).tolist()),
    'macd': clean(macd_line),
    'macdSignal': clean(signal),
    'stochK': clean(k.tolist()),
    'stochD': clean(d.tolist()),
    'cci20': clean(cci.tolist()),
    'obv': clean(obv),
}
Path(__file__).with_name('ta-reference.json').write_text(json.dumps(ref))
print('written', len(ref['sma20']), 'bars')
