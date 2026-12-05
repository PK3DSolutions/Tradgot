/** Custom indicator storage and execution (via Web Worker with timeout). */

const STORAGE_KEY = 'ma.customIndicators.v1';
export const RUN_TIMEOUT_MS = 3000;

export const TEMPLATE = `// Własny wskaźnik – dostępne serie: open, high, low, close, volume, hl2, hlc3, ohlc4, time, n
// Funkcje: sma, ema, rma, wma, stdev, highest, lowest, rsi, macd, atr, bollinger, crossover, crossunder, series(...)
// Rysowanie: plot(values, {title, color, style: 'line'|'histogram'}), hline(value), marker(boolArray, {text, position: 'above'|'below'})
// Parametry edytowalne w UI: input('nazwa', wartośćDomyślna, {min, max})

const fast = input('fast', 9, { min: 1, max: 200 });
const slow = input('slow', 21, { min: 1, max: 400 });

const f = ema(close, fast);
const s = ema(close, slow);

plot(f, { title: 'EMA fast', color: '#26a69a' });
plot(s, { title: 'EMA slow', color: '#ef5350' });

marker(crossover(f, s), { text: 'BUY', position: 'below', color: '#26a69a' });
marker(crossunder(f, s), { text: 'SELL', position: 'above', color: '#ef5350' });
`;

export const EXAMPLES = [
  {
    name: 'Przecięcie EMA (sygnały)',
    overlay: true,
    code: TEMPLATE,
  },
  {
    name: 'Momentum znormalizowane ATR',
    overlay: false,
    code: `// (close - close[n bars ago]) / ATR – siła ruchu w jednostkach zmienności
const len = input('length', 20, { min: 2, max: 300 });
const a = atr(high, low, close, len);
const ch = change(close, len);
const v = series(i => ch[i] / a[i]);
plot(v, { title: 'Mom/ATR', style: 'histogram' });
hline(0);
`,
  },
  {
    name: 'Kanał Keltnera',
    overlay: true,
    code: `const len = input('length', 20, { min: 2, max: 300 });
const mult = input('mult', 2, { min: 0.1, max: 10, step: 0.1 });
const mid = ema(close, len);
const a = atr(high, low, close, len);
plot(mid, { title: 'KC mid', color: '#42a5f5' });
plot(series(i => mid[i] + mult * a[i]), { title: 'KC upper', color: '#90caf9' });
plot(series(i => mid[i] - mult * a[i]), { title: 'KC lower', color: '#90caf9' });
`,
  },
];

export function loadCustomIndicators() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter(isValidDef) : [];
  } catch {
    return [];
  }
}

export function saveCustomIndicators(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function isValidDef(d) {
  return d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.code === 'string' && d.code.length <= 50000;
}

export function newId() {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Runs a custom indicator script in a dedicated worker.
 * @returns {Promise<{plots, hlines, markers, inputs}>}
 */
export function runCustom(code, cols, inputs = {}, timeoutMs = RUN_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./custom-worker.js', import.meta.url), { type: 'module' });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error(`Przekroczono limit czasu (${timeoutMs} ms) – sprawdź pętle w skrypcie`));
    }, timeoutMs);
    worker.onmessage = (e) => {
      clearTimeout(timer);
      worker.terminate();
      if (e.data?.ok) resolve(e.data.result);
      else reject(new Error(e.data?.error || 'Nieznany błąd skryptu'));
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      e.preventDefault?.();
      reject(new Error(e.message || 'Błąd wczytywania workera'));
    };
    worker.postMessage({ code, cols, inputs });
  });
}
