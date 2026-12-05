/**
 * ChartView – wraps lightweight-charts: price pane (candles/line + volume),
 * indicator panes, event/signal markers, crosshair legend and drawing tools.
 */
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  AreaSeries,
  HistogramSeries,
  CrosshairMode,
  LineStyle,
} from '/vendor/lightweight-charts.mjs';
import { barIndexAt, containingBarIndex } from './analysis/events-analysis.js';
import { TrendLine } from './drawings.js';
import { EVENT_STYLE, escapeHtml } from './ui-common.js';

const THEME = {
  bg: '#131722',
  text: '#d1d4dc',
  grid: '#1f2433',
  up: '#26a69a',
  down: '#ef5350',
};

const fmtNum = (v, digits) => (Number.isFinite(v) ? v.toLocaleString('pl-PL', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—');

/**
 * Number of decimals for a price level. FX quotes (≈1.0834) need more precision
 * than equities at a similar price, hence the `fx` hint.
 */
export function priceDecimals(price, fx = false) {
  const a = Math.abs(price);
  if (!Number.isFinite(a) || a === 0) return 2;
  if (a >= 10) return fx ? 3 : 2;
  if (a >= 1) return fx ? 4 : 2;
  return Math.min(8, Math.ceil(-Math.log10(a)) + 3);
}

export class ChartView {
  /**
   * @param {HTMLElement} container
   * @param {HTMLElement} legendEl
   * @param {{ onDrawingsChange?: (d: object[]) => void, onToolChange?: (tool: string|null) => void }} hooks
   */
  constructor(container, legendEl, hooks = {}) {
    this.container = container;
    this.legendEl = legendEl;
    this.hooks = hooks;
    this.bars = [];
    this.chartTimes = []; // chart time per bar (local-time shifted for intraday)
    this.intraday = false;
    this.chartType = 'candles';
    this.indicatorSeries = []; // { series, title, color }
    this.eventMarkers = [];
    this.signalMarkers = [];
    this.priceLines = [];
    this.trendLines = [];
    this.tool = null; // 'hline' | 'trend' | null
    this.pendingPoint = null;
    this.decimals = 2;

    this.chart = createChart(container, {
      autoSize: true,
      layout: { background: { color: THEME.bg }, textColor: THEME.text, fontFamily: 'system-ui, sans-serif', panes: { separatorColor: '#2a2e39' } },
      grid: { vertLines: { color: THEME.grid }, horzLines: { color: THEME.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#2a2e39' },
      timeScale: { borderColor: '#2a2e39', rightOffset: 5 },
      localization: { locale: 'pl-PL' },
    });
    this.#createPriceSeries();
    this.chart.subscribeCrosshairMove((p) => this.#updateLegend(p));
    // Drawing uses a DOM click listener instead of chart.subscribeClick(): the library
    // (v5.3) swallows a second click within 500 ms when the cursor moved >= 5 px
    // (neither click nor dblclick is emitted), which would drop trend-line points.
    container.addEventListener('click', (e) => this.#handleClick(e));
  }

  #createPriceSeries() {
    // Price lines belong to the series: keep their options before the series is removed.
    const priceLineOptions = this.priceLines.map((pl) => pl.options());
    if (this.priceSeries) this.chart.removeSeries(this.priceSeries);
    if (this.chartType === 'line') {
      this.priceSeries = this.chart.addSeries(AreaSeries, {
        lineColor: '#2962ff',
        topColor: 'rgba(41,98,255,0.35)',
        bottomColor: 'rgba(41,98,255,0.02)',
        lineWidth: 2,
      }, 0);
    } else {
      this.priceSeries = this.chart.addSeries(CandlestickSeries, {
        upColor: THEME.up,
        downColor: THEME.down,
        borderVisible: false,
        wickUpColor: THEME.up,
        wickDownColor: THEME.down,
      }, 0);
    }
    if (!this.volumeSeries) {
      this.volumeSeries = this.chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }, 0);
      this.volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
    this.markersPlugin = createSeriesMarkers(this.priceSeries, []);
    // Primitives and price lines belong to the series – re-attach after re-creation.
    for (const tl of this.trendLines) this.priceSeries.attachPrimitive(tl);
    this.priceLines = priceLineOptions.map((o) => this.priceSeries.createPriceLine(o));
  }

  /** Converts a bar's unix time to chart time. Intraday bars are shown in the browser's local time. */
  toChartTime(t) {
    return this.intraday ? t - new Date(t * 1000).getTimezoneOffset() * 60 : t;
  }

  /** Chart time of the bar that contains unix time `t` (or null if outside the data). */
  snapTime(t) {
    const i = containingBarIndex(this.bars, t);
    return i >= 0 ? this.chartTimes[i] : null;
  }

  /**
   * Chart time for an event. Date-only events (00:00 UTC of their date) on intraday charts
   * snap to the first bar of that day; otherwise the containing bar is used.
   */
  eventTime(e) {
    if (this.intraday && e.type !== 'news') {
      const i = barIndexAt(this.bars, e.time);
      const j = i >= 0 && this.bars[i].time === e.time ? i : i + 1;
      // Only accept a bar from the same calendar day (the event day may have no session).
      return j < this.bars.length && this.bars[j].time - e.time < 86400 ? this.chartTimes[j] : null;
    }
    return this.snapTime(e.time);
  }

  setChartType(type) {
    if (type === this.chartType) return;
    this.chartType = type;
    this.#createPriceSeries();
    this.#applyPriceData();
    this.#applyMarkers();
  }

  /**
   * @param {object[]} bars  ascending OHLCV bars (unix seconds)
   * @param {{ intraday: boolean, fx?: boolean }} opts
   */
  setData(bars, { intraday, fx = false }) {
    this.bars = bars;
    this.intraday = intraday;
    this.chartTimes = bars.map((b) => this.toChartTime(b.time));
    const last = bars.at(-1)?.close;
    this.decimals = priceDecimals(last, fx);
    this.#applyPriceData();
    this.chart.timeScale().applyOptions({ timeVisible: intraday, secondsVisible: false });
    this.chart.timeScale().fitContent();
    const n = bars.length;
    if (n > 200) this.chart.timeScale().setVisibleLogicalRange({ from: n - 200, to: n + 5 });
    this.#redrawDrawings();
    this.#updateLegend(null);
  }

  #applyPriceData() {
    const precision = this.decimals;
    this.priceSeries.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } });
    if (this.chartType === 'line') {
      this.priceSeries.setData(this.bars.map((b, i) => ({ time: this.chartTimes[i], value: b.close })));
    } else {
      this.priceSeries.setData(this.bars.map((b, i) => ({ time: this.chartTimes[i], open: b.open, high: b.high, low: b.low, close: b.close })));
    }
    this.volumeSeries.setData(this.bars.map((b, i) => ({
      time: this.chartTimes[i],
      value: b.volume || 0,
      color: b.close >= b.open ? 'rgba(38,166,154,0.35)' : 'rgba(239,83,80,0.35)',
    })));
  }

  /**
   * Renders computed indicators.
   * @param {{ overlay: boolean, name: string, plots: object[], levels?: number[], hlines?: object[], markers?: object[] }[]} results
   */
  setIndicators(results) {
    for (const s of this.indicatorSeries) this.chart.removeSeries(s.series);
    this.indicatorSeries = [];
    // Remove leftover indicator panes (pane 0 is the price pane).
    for (let i = this.chart.panes().length - 1; i > 0; i--) this.chart.removePane(i);

    this.signalMarkers = [];
    let paneIndex = 0;
    for (const r of results) {
      let target = 0;
      if (!r.overlay) {
        paneIndex += 1;
        while (this.chart.panes().length <= paneIndex) this.chart.addPane();
        target = paneIndex;
      }
      r.plots.forEach((plot, idx) => {
        const series = this.#addPlot(plot, target);
        // Attach horizontal levels to the first plot of an oscillator.
        if (idx === 0) {
          for (const lvl of r.levels ?? []) {
            series.createPriceLine({ price: lvl, color: '#555b6b', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '' });
          }
          for (const h of r.hlines ?? []) {
            series.createPriceLine({ price: h.value, color: h.color || '#787b86', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: h.title || '' });
          }
        }
        this.indicatorSeries.push({ series, title: plot.title, color: plot.color || '#d1d4dc', group: r.name });
      });
      for (const m of r.markers ?? []) {
        const t = this.chartTimes[m.index];
        if (t === undefined) continue;
        this.signalMarkers.push({
          time: t,
          position: m.position === 'below' ? 'belowBar' : 'aboveBar',
          shape: m.shape || (m.position === 'below' ? 'arrowUp' : 'arrowDown'),
          color: m.color || '#f5a623',
          text: m.text || '',
        });
      }
    }
    const panes = this.chart.panes();
    if (panes.length > 1) {
      panes[0].setStretchFactor(3);
      for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    }
    this.#applyMarkers();
    this.#updateLegend(null);
  }

  #addPlot(plot, paneIndex) {
    const toPoint = (v, i) => (Number.isFinite(v) ? { time: this.chartTimes[i], value: v } : { time: this.chartTimes[i] });
    if (plot.style === 'histogram') {
      const series = this.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, paneIndex);
      series.setData(plot.values.map((v, i) => {
        const p = toPoint(v, i);
        if (Number.isFinite(v)) p.color = plot.color || (v >= 0 ? plot.colorUp || THEME.up : plot.colorDown || THEME.down);
        return p;
      }));
      return series;
    }
    const series = this.chart.addSeries(LineSeries, {
      color: plot.color || '#d1d4dc',
      lineWidth: plot.lineWidth || 1.5,
      lineStyle: plot.lineStyle ?? LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
    }, paneIndex);
    series.setData(plot.values.map(toPoint));
    return series;
  }

  /** Event markers: one marker per bar and event type (with a count when several). See eventTime(). */
  setEvents(events) {
    const groups = new Map();
    for (const e of events) {
      const style = EVENT_STYLE[e.type];
      if (!style) continue;
      const t = this.eventTime(e);
      if (t === null || t === undefined) continue;
      const key = `${t}|${e.type}`;
      groups.set(key, (groups.get(key) ?? { t, style, count: 0 }));
      groups.get(key).count += 1;
    }
    this.eventMarkers = [...groups.values()].map(({ t, style, count }) => ({
      time: t,
      position: style.position,
      shape: style.shape,
      color: style.color,
      text: count > 1 ? `${style.letter}${count}` : style.letter,
      size: 1,
    }));
    this.#applyMarkers();
  }

  #applyMarkers() {
    const all = [...this.eventMarkers, ...this.signalMarkers].sort((a, b) => a.time - b.time);
    this.markersPlugin.setMarkers(all);
  }

  /** Scrolls to and highlights the bar of an event. Returns false if it is outside the data. */
  focusEvent(e) {
    const i = this.chartTimes.indexOf(this.eventTime(e));
    if (i < 0) return false;
    const span = 60;
    this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, i - span), to: i + span / 2 });
    this.chart.setCrosshairPosition(this.bars[i].close, this.chartTimes[i], this.priceSeries);
    return true;
  }

  // ---------------------------------------------------------------- legend
  #updateLegend(param) {
    if (!this.bars.length) {
      this.legendEl.textContent = '';
      return;
    }
    let idx = this.bars.length - 1;
    if (param?.time !== undefined) {
      const found = this.chartTimes.indexOf(param.time);
      if (found >= 0) idx = found;
    }
    const b = this.bars[idx];
    const prev = this.bars[idx - 1];
    const chg = prev ? (100 * (b.close - prev.close)) / prev.close : NaN;
    const d = this.decimals;
    const cls = b.close >= b.open ? 'up' : 'down';
    const parts = [
      `<span class="lg-item">O <b class="${cls}">${fmtNum(b.open, d)}</b></span>`,
      `<span class="lg-item">H <b class="${cls}">${fmtNum(b.high, d)}</b></span>`,
      `<span class="lg-item">L <b class="${cls}">${fmtNum(b.low, d)}</b></span>`,
      `<span class="lg-item">C <b class="${cls}">${fmtNum(b.close, d)}</b></span>`,
      `<span class="lg-item ${chg >= 0 ? 'up' : 'down'}">${Number.isFinite(chg) ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : ''}</span>`,
      `<span class="lg-item">Vol <b>${Number.isFinite(b.volume) ? b.volume.toLocaleString('pl-PL', { notation: 'compact' }) : '—'}</b></span>`,
    ];
    const ind = this.indicatorSeries.map((s) => {
      const point = param?.seriesData?.get(s.series) ?? s.series.dataByIndex(idx);
      const v = point?.value;
      return `<span class="lg-item"><i style="color:${s.color}">■</i> ${escapeHtml(s.title)} <b>${Number.isFinite(v) ? fmtNum(v, Math.abs(v) >= 1000 ? 0 : 2) : '—'}</b></span>`;
    });
    this.legendEl.innerHTML = `<div>${parts.join('')}</div>${ind.length ? `<div class="lg-ind">${ind.join('')}</div>` : ''}`;
  }

  // -------------------------------------------------------------- drawings
  setTool(tool) {
    this.tool = tool;
    this.pendingPoint = null;
    this.container.classList.toggle('drawing', Boolean(tool));
    this.hooks.onToolChange?.(tool);
  }

  /** Maps a DOM click inside the price pane to { x, y, time (chart), price } or null. */
  #pointFromEvent(e) {
    const rect = this.container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const paneHeight = this.chart.panes()[0]?.getHeight() ?? 0;
    const plotWidth = this.chart.timeScale().width();
    if (y < 0 || y > paneHeight || x < 0 || x > plotWidth) return null;
    const time = this.chart.timeScale().coordinateToTime(x);
    const price = this.priceSeries.coordinateToPrice(y);
    if (time === null || !Number.isFinite(price)) return null;
    return { x, y, time, price };
  }

  #handleClick(e) {
    if (!this.tool) return;
    const pt = this.#pointFromEvent(e);
    if (!pt) return;
    const idx = this.chartTimes.indexOf(pt.time);
    if (idx < 0) return;
    const rawTime = this.bars[idx].time;

    if (this.tool === 'hline') {
      this.#addPriceLine(pt.price);
      this.setTool(null);
      this.#emitDrawings();
    } else if (this.tool === 'trend') {
      if (!this.pendingPoint) {
        this.pendingPoint = { time: rawTime, price: pt.price, x: pt.x, y: pt.y };
        return;
      }
      // Ignore a double-click on the first point (would give a zero-length line).
      if (Math.hypot(pt.x - this.pendingPoint.x, pt.y - this.pendingPoint.y) < 5) return;
      const p1 = { time: this.pendingPoint.time, price: this.pendingPoint.price };
      const tl = new TrendLine(this, p1, { time: rawTime, price: pt.price });
      this.trendLines.push(tl);
      this.priceSeries.attachPrimitive(tl);
      this.setTool(null);
      this.#emitDrawings();
    }
  }

  #addPriceLine(price) {
    const line = this.priceSeries.createPriceLine({ price, color: '#f5a623', lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: '' });
    this.priceLines.push(line);
  }

  /** Restores drawings: [{ type:'hline', price } | { type:'trend', p1, p2 }]. */
  loadDrawings(drawings = []) {
    this.clearDrawings(false);
    for (const d of drawings) {
      if (d.type === 'hline' && Number.isFinite(d.price)) this.#addPriceLine(d.price);
      if (d.type === 'trend' && d.p1 && d.p2) {
        const tl = new TrendLine(this, d.p1, d.p2);
        this.trendLines.push(tl);
        this.priceSeries.attachPrimitive(tl);
      }
    }
  }

  clearDrawings(emit = true) {
    for (const pl of this.priceLines) this.priceSeries.removePriceLine(pl);
    for (const tl of this.trendLines) this.priceSeries.detachPrimitive(tl);
    this.priceLines = [];
    this.trendLines = [];
    if (emit) this.#emitDrawings();
  }

  #redrawDrawings() {
    for (const tl of this.trendLines) tl.requestUpdate();
  }

  #emitDrawings() {
    const out = [
      ...this.priceLines.map((pl) => ({ type: 'hline', price: pl.options().price })),
      ...this.trendLines.map((tl) => ({ type: 'trend', p1: tl.p1, p2: tl.p2 })),
    ];
    this.hooks.onDrawingsChange?.(out);
  }
}
