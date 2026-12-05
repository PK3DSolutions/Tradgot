/** Application bootstrap and orchestration. */
import { api } from './api.js';
import { store } from './store.js';
import { ChartView, priceDecimals } from './chart-view.js';
import { escapeHtml } from './ui-common.js';
import { EventsTab, anomalyEvents, withReactions } from './events-tab.js';
import { BUILTIN_BY_ID, toColumns, normalizeParams } from './indicators/builtin.js';
import { loadCustomIndicators, saveCustomIndicators, runCustom } from './indicators/custom.js';
import { createIndicatorUI } from './indicator-ui.js';

const INTERVAL_LABELS = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': 'D', '1w': 'W', '1M': 'M' };
const RANGE_LABELS = { '1d': '1D', '5d': '5D', '1mo': '1M', '3mo': '3M', '6mo': '6M', '1y': '1R', '2y': '2L', '5y': '5L', '10y': '10L', max: 'Max' };
/** Ranges that make sense for an interval (keeps bar counts reasonable). */
const RANGES_FOR = {
  '1m': ['1d', '5d'],
  '5m': ['1d', '5d', '1mo'],
  '15m': ['5d', '1mo', '3mo'],
  '30m': ['5d', '1mo', '3mo'],
  '1h': ['1mo', '3mo', '6mo', '1y', '2y'],
  '4h': ['3mo', '6mo', '1y', '2y'],
  '1d': ['3mo', '6mo', '1y', '2y', '5y', '10y', 'max'],
  '1w': ['1y', '2y', '5y', '10y', 'max'],
  '1M': ['5y', '10y', 'max'],
};
const QUOTE_REFRESH_MS = 60_000;

const $ = (sel) => document.querySelector(sel);

const state = {
  providers: [],
  settings: store.settings(),
  watchlist: store.watchlist(),
  instrument: null,
  bars: [],
  events: [],
  eventsMeta: { sources: [], warnings: [] },
  indicators: store.indicators(),
  customDefs: loadCustomIndicators(),
  indicatorErrors: {},
  loadSeq: 0,
  computeSeq: 0,
  historyAbort: null,
};

// ------------------------------------------------------------------ components
const chart = new ChartView($('#chart'), $('#legend'), {
  onDrawingsChange: (d) => state.instrument && store.setDrawings(state.instrument.id, d),
  onToolChange: (tool) => {
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    $('#tool-hint').textContent = tool === 'hline'
      ? 'Kliknij na wykresie, aby dodać poziom (Esc – anuluj)'
      : tool === 'trend' ? 'Kliknij dwa punkty na świecach (Esc – anuluj)' : '';
  },
});

const eventsTab = new EventsTab($('#events-panel'), {
  onSelect: (ev) => {
    switchTab('chart');
    if (!chart.focusEvent(ev)) toast('Wydarzenie jest poza wczytanym zakresem wykresu – zwiększ zakres.');
  },
});

const indicatorUI = createIndicatorUI({
  getActive: () => state.indicators.map((i) => ({ ...i, params: { ...i.params } })),
  setActive: (list) => {
    state.indicators = list;
    store.setIndicators(list);
    recomputeIndicators();
  },
  getCustomDefs: () => state.customDefs.map((d) => ({ ...d })),
  setCustomDefs: (list) => {
    state.customDefs = list;
    saveCustomIndicators(list);
    recomputeIndicators();
  },
  testCustom: (def) => {
    if (!state.bars.length) return Promise.reject(new Error('Najpierw wczytaj instrument'));
    return runCustom(def.code, toColumns(state.bars), {});
  },
  getErrors: () => state.indicatorErrors,
});

// ---------------------------------------------------------------------- helpers
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

/** FX pairs need more decimals. Yahoo: type CURRENCY / "=X" suffix; Twelve Data: "EUR/USD" (not crypto). */
function isFx(type, id) {
  if (type === 'CURRENCY' || /=X$/.test(id)) return true;
  return /^td:[A-Z]{3}\/[A-Z]{3}$/.test(id) && !/^td:(BTC|ETH|SOL|XRP|ADA|DOGE|BNB|LTC)\//.test(id);
}

function saveSettings() {
  store.setSettings(state.settings);
}

function providerOf(id) {
  return state.providers.find((p) => p.id === id.split(':')[0]);
}

function switchTab(name) {
  for (const btn of document.querySelectorAll('.tab')) btn.classList.toggle('active', btn.dataset.tab === name);
  $('#chart-panel').hidden = name !== 'chart';
  $('#events-panel').hidden = name !== 'events';
}

// ------------------------------------------------------------------- toolbar
function renderIntervalControls() {
  const p = state.instrument ? providerOf(state.instrument.id) : null;
  const supported = p?.intervals ?? Object.keys(INTERVAL_LABELS);
  $('#intervals').innerHTML = Object.entries(INTERVAL_LABELS)
    .map(([iv, label]) => `<button data-interval="${iv}" class="${iv === state.settings.interval ? 'active' : ''}" ${supported.includes(iv) ? '' : 'disabled title="Nieobsługiwany przez to źródło"'}>${label}</button>`)
    .join('');
  const ranges = RANGES_FOR[state.settings.interval];
  if (!ranges.includes(state.settings.range)) state.settings.range = ranges.includes('1y') ? '1y' : ranges.at(-1);
  $('#ranges').innerHTML = ranges
    .map((r) => `<button data-range="${r}" class="${r === state.settings.range ? 'active' : ''}">${RANGE_LABELS[r]}</button>`)
    .join('');
  for (const b of document.querySelectorAll('#chart-type button')) b.classList.toggle('active', b.dataset.type === state.settings.chartType);
  $('#toggle-markers').classList.toggle('active', state.settings.showEventMarkers);
}

// --------------------------------------------------------------- instrument
function renderHeader(data, notice) {
  const bars = data?.bars ?? [];
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const fx = isFx(data?.type, data?.id ?? '');
  const d = priceDecimals(last?.close, fx);
  const chg = last && prev ? last.close - prev.close : NaN;
  const pct = last && prev ? (100 * chg) / prev.close : NaN;
  $('#inst-symbol').textContent = data?.symbol ?? '—';
  $('#inst-name').textContent = [data?.name, data?.exchange, data?.currency].filter(Boolean).join(' · ');
  $('#inst-price').textContent = last ? last.close.toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d }) : '';
  const chgEl = $('#inst-change');
  chgEl.textContent = Number.isFinite(pct) ? `${chg >= 0 ? '+' : ''}${chg.toFixed(d)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)` : '';
  chgEl.className = Number.isFinite(pct) ? (pct >= 0 ? 'up' : 'down') : '';
  $('#notice').textContent = notice ?? '';
  $('#notice').hidden = !notice;
  const inWatch = data && state.watchlist.some((w) => w.id === data.id);
  $('#add-watch').hidden = !data || inWatch;
}

async function loadInstrument(id) {
  const seq = ++state.loadSeq;
  state.historyAbort?.abort();
  const ctrl = new AbortController();
  state.historyAbort = ctrl;
  $('#chart-status').textContent = 'Wczytywanie…';
  $('#chart-status').hidden = false;

  const provider = providerOf(id);
  if (provider && !provider.intervals.includes(state.settings.interval)) {
    state.settings.interval = '1d';
    state.settings.range = '1y';
  }
  const instrumentChanged = state.instrument?.id !== id;
  state.instrument = { ...(state.instrument?.id === id ? state.instrument : {}), id };
  renderIntervalControls();

  try {
    const data = await api.history(id, state.settings.interval, state.settings.range, { signal: ctrl.signal });
    if (seq !== state.loadSeq) return false;
    if (!data.bars.length) throw new Error('Brak notowań w wybranym zakresie');
    state.instrument = { id, symbol: data.symbol, name: data.name, type: data.type, currency: data.currency, exchange: data.exchange };
    state.bars = data.bars;
    store.setLastInstrument({ id });
    saveSettings();
    const fx = isFx(data.type, id);
    chart.setData(data.bars, { intraday: ['1m', '5m', '15m', '30m', '1h', '4h'].includes(state.settings.interval), fx });
    if (instrumentChanged) chart.loadDrawings(store.drawings(id));
    renderHeader({ ...data, id }, data.notice);
    renderWatchlist();
    $('#chart-status').hidden = true;
    document.title = `${data.symbol} – Market Analyzer`;
    await recomputeIndicators();
    if (instrumentChanged || !state.events.length) loadEvents(id);
    else applyEventMarkers();
    return true;
  } catch (err) {
    if (err.name === 'AbortError' || seq !== state.loadSeq) return false;
    $('#chart-status').textContent = `Błąd: ${err.message}`;
    $('#chart-status').hidden = false;
    if (instrumentChanged) {
      renderHeader({ id, symbol: id.split(':').slice(1).join(':'), bars: [] });
      state.events = [];
      eventsTab.setError(err.message);
    }
    return false;
  }
}

// --------------------------------------------------------------- indicators
async function recomputeIndicators() {
  const seq = ++state.computeSeq;
  const bars = state.bars;
  if (!bars.length) return;
  const cols = toColumns(bars);
  const errors = {};
  const results = [];

  for (const inst of state.indicators) {
    try {
      if (inst.kind === 'builtin') {
        const def = BUILTIN_BY_ID[inst.ref];
        if (!def) throw new Error(`Nieznany wskaźnik: ${inst.ref}`);
        const params = normalizeParams(def, inst.params);
        results.push({ name: def.name, overlay: def.overlay, ...def.compute(cols, params) });
      } else {
        const def = state.customDefs.find((d) => d.id === inst.ref);
        if (!def) throw new Error('Definicja wskaźnika została usunięta');
        const r = await runCustom(def.code, cols, inst.params ?? {});
        if (seq !== state.computeSeq) return; // newer computation started
        results.push({ name: def.name, overlay: def.overlay, plots: r.plots, hlines: r.hlines, markers: r.markers });
      }
    } catch (err) {
      errors[inst.uid] = err.message;
    }
  }
  if (seq !== state.computeSeq) return;
  chart.setIndicators(results);
  const changed = JSON.stringify(errors) !== JSON.stringify(state.indicatorErrors);
  state.indicatorErrors = errors;
  const nErr = Object.keys(errors).length;
  $('#ind-errors').textContent = nErr ? `⚠ ${nErr} wskaźnik(i) z błędem` : '';
  if (changed) indicatorUI.refreshIndicators();
}

// ------------------------------------------------------------------- events
async function loadEvents(id) {
  state.events = [];
  chart.setEvents([]);
  eventsTab.setLoading();
  $('#events-count').textContent = '';
  const [evRes, dailyRes] = await Promise.allSettled([api.events(id), api.history(id, '1d', 'max')]);
  if (state.instrument?.id !== id) return;

  const daily = dailyRes.status === 'fulfilled' ? dailyRes.value.bars : [];
  const base = evRes.status === 'fulfilled' ? evRes.value : { events: [], sources: [], warnings: [`Wydarzenia: ${evRes.reason.message}`] };
  const warnings = [...base.warnings];
  if (dailyRes.status === 'rejected') warnings.push(`Nie wczytano notowań dziennych – brak wyliczonych reakcji (${dailyRes.reason.message})`);

  const all = [...base.events, ...anomalyEvents(daily)].sort((a, b) => b.time - a.time);
  state.events = withReactions(all, daily);
  state.eventsMeta = { sources: [...base.sources, ...(daily.length ? ['analiza anomalii (notowania dzienne)'] : [])], warnings };
  eventsTab.setEvents(state.events, state.eventsMeta);
  $('#events-count').textContent = state.events.length ? `(${state.events.length})` : '';
  applyEventMarkers();
}

function applyEventMarkers() {
  chart.setEvents(state.settings.showEventMarkers ? state.events : []);
}

// ---------------------------------------------------------------- watchlist
function renderWatchlist() {
  $('#watchlist').innerHTML = state.watchlist
    .map((w) => `
      <li data-id="${escapeHtml(w.id)}" class="${w.id === state.instrument?.id ? 'active' : ''}">
        <div class="wl-main"><b>${escapeHtml(w.symbol)}</b><small>${escapeHtml(w.name ?? '')}</small></div>
        <div class="wl-quote" data-quote="${escapeHtml(w.id)}">${w.quoteHtml ?? ''}</div>
        <button class="icon wl-remove" title="Usuń z listy">✕</button>
      </li>`)
    .join('');
}

async function refreshQuotes() {
  for (const w of state.watchlist) {
    try {
      const q = await api.quote(w.id);
      const d = priceDecimals(q.price, isFx('', w.id));
      w.quoteHtml = `<span>${Number.isFinite(q.price) ? q.price.toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'}</span>
        <span class="${q.changePct >= 0 ? 'up' : 'down'}" ${q.note ? `title="${escapeHtml(q.note)}"` : ''}>${Number.isFinite(q.changePct) ? `${q.changePct >= 0 ? '+' : ''}${q.changePct.toFixed(2)}%` : ''}</span>`;
    } catch (err) {
      w.quoteHtml = `<span class="muted" title="${escapeHtml(err.message)}">błąd</span>`;
    }
    const el = document.querySelector(`[data-quote="${CSS.escape(w.id)}"]`);
    if (el) el.innerHTML = w.quoteHtml;
  }
}

function persistWatchlist() {
  store.setWatchlist(state.watchlist.map(({ id, symbol, name }) => ({ id, symbol, name })));
}

// ------------------------------------------------------------------- search
function renderProviderSelect() {
  const usable = state.providers.filter((p) => p.enabled && !p.eventsOnly);
  if (!usable.some((p) => p.id === state.settings.provider)) state.settings.provider = usable[0]?.id ?? 'yahoo';
  $('#provider').innerHTML = usable.map((p) => `<option value="${p.id}" ${p.id === state.settings.provider ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
  const p = usable.find((x) => x.id === state.settings.provider);
  $('#search').placeholder = p ? `Szukaj… np. ${p.examples.slice(0, 3).join(', ')}` : 'Brak aktywnych źródeł';
  $('#providers-info').innerHTML = state.providers
    .map((x) => `<li class="${x.enabled ? '' : 'off'}"><b>${escapeHtml(x.name)}</b> – ${x.enabled ? 'aktywne' : escapeHtml(x.reason)}<br><small>${escapeHtml(x.description)}</small></li>`)
    .join('');
}

let searchTimer;
let searchAbort;
function setupSearch() {
  const input = $('#search');
  const results = $('#search-results');
  const hide = () => {
    results.hidden = true;
  };

  const show = (items) => {
    results.innerHTML = items.length
      ? items.map((r) => `<li data-id="${escapeHtml(r.id)}" data-symbol="${escapeHtml(r.symbol)}" data-name="${escapeHtml(r.name)}"><b>${escapeHtml(r.symbol)}</b><span>${escapeHtml(r.name)}</span><small>${escapeHtml(r.exchange)} ${escapeHtml(r.type)}</small></li>`).join('')
      : '<li class="muted">Brak wyników – Enter wczyta symbol wprost</li>';
    results.hidden = false;
  };

  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (!q) return hide();
    searchTimer = setTimeout(async () => {
      searchAbort?.abort();
      searchAbort = new AbortController();
      try {
        show(await api.search(state.settings.provider, q, { signal: searchAbort.signal }));
      } catch (err) {
        if (err.name !== 'AbortError') {
          results.innerHTML = `<li class="error">${escapeHtml(err.message)}</li>`;
          results.hidden = false;
        }
      }
    }, 300);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return hide();
    if (e.key !== 'Enter') return;
    const first = results.querySelector('li[data-id]');
    const q = input.value.trim();
    if (!q) return;
    const id = !results.hidden && first ? first.dataset.id : `${state.settings.provider}:${q.toUpperCase()}`;
    hide();
    input.value = '';
    loadInstrument(id);
  });

  results.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    e.preventDefault();
    hide();
    input.value = '';
    loadInstrument(li.dataset.id);
  });
  input.addEventListener('blur', () => setTimeout(hide, 150));

  $('#provider').addEventListener('change', (e) => {
    state.settings.provider = e.target.value;
    saveSettings();
    renderProviderSelect();
    input.focus();
  });
}

// --------------------------------------------------------------- UI wiring
function wireUi() {
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (t) switchTab(t.dataset.tab);
  });
  $('#intervals').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-interval]');
    if (!b || b.disabled || !state.instrument) return;
    state.settings.interval = b.dataset.interval;
    renderIntervalControls();
    loadInstrument(state.instrument.id);
  });
  $('#ranges').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-range]');
    if (!b || !state.instrument) return;
    state.settings.range = b.dataset.range;
    renderIntervalControls();
    loadInstrument(state.instrument.id);
  });
  $('#chart-type').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-type]');
    if (!b) return;
    state.settings.chartType = b.dataset.type;
    saveSettings();
    chart.setChartType(b.dataset.type);
    renderIntervalControls();
  });
  $('#toggle-markers').addEventListener('click', () => {
    state.settings.showEventMarkers = !state.settings.showEventMarkers;
    saveSettings();
    renderIntervalControls();
    applyEventMarkers();
  });
  $('#btn-indicators').addEventListener('click', () => indicatorUI.openIndicators());
  $('#btn-editor').addEventListener('click', () => indicatorUI.openEditor());

  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => chart.setTool(chart.tool === b.dataset.tool ? null : b.dataset.tool)));
  $('#clear-drawings').addEventListener('click', () => {
    if (confirm('Usunąć wszystkie rysunki dla tego instrumentu?')) chart.clearDrawings();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && chart.tool) chart.setTool(null);
  });

  $('#add-watch').addEventListener('click', () => {
    const i = state.instrument;
    if (!i || state.watchlist.some((w) => w.id === i.id)) return;
    state.watchlist.push({ id: i.id, symbol: i.symbol, name: i.name });
    persistWatchlist();
    renderWatchlist();
    $('#add-watch').hidden = true;
    refreshQuotes();
  });
  $('#watchlist').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    if (e.target.closest('.wl-remove')) {
      state.watchlist = state.watchlist.filter((w) => w.id !== li.dataset.id);
      persistWatchlist();
      renderWatchlist();
      if (state.instrument?.id === li.dataset.id) $('#add-watch').hidden = false;
      return;
    }
    loadInstrument(li.dataset.id);
  });
}

// --------------------------------------------------------------------- init
/**
 * Loads the last instrument; if it fails (e.g. its source is unavailable), tries the
 * watchlist items from other sources in order, so the app never starts with an empty chart.
 */
async function startWithFallback() {
  const lastId = store.lastInstrument()?.id;
  const candidates = [...new Set([lastId, ...state.watchlist.map((w) => w.id), 'binance:BTCUSDT'].filter(Boolean))];
  const failedSources = new Set();
  for (const id of candidates) {
    const source = id.split(':')[0];
    if (failedSources.has(source)) continue; // a source that just failed would fail again
    if (await loadInstrument(id)) {
      if (id !== candidates[0]) toast(`Nie udało się wczytać ${candidates[0]} – pokazano ${id}.`);
      return;
    }
    failedSources.add(source);
  }
}

async function init() {
  wireUi();
  setupSearch();
  renderWatchlist();
  renderIntervalControls();
  try {
    state.providers = await api.providers();
  } catch (err) {
    $('#chart-status').textContent = `Nie można połączyć się z serwerem: ${err.message}`;
    return;
  }
  renderProviderSelect();
  await startWithFallback();
  refreshQuotes();
  setInterval(() => {
    if (!document.hidden) refreshQuotes();
  }, QUOTE_REFRESH_MS);
}

init();
