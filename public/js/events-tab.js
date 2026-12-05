/**
 * "Wydarzenia" tab: list of events affecting the instrument with measured price reaction,
 * filters and per-type statistics. Reactions are computed on daily bars.
 */
import { priceReaction, detectAnomalies } from './analysis/events-analysis.js';
import { EVENT_STYLE, escapeHtml } from './ui-common.js';

const fmtPct = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${(100 * v).toFixed(2)}%` : '—');
const pctClass = (v) => (!Number.isFinite(v) ? '' : v >= 0 ? 'up' : 'down');
const fmtDate = (t, withTime) =>
  new Date(t * 1000).toLocaleString('pl-PL', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium', timeZone: 'UTC' });

/** Builds anomaly events from daily bars. */
export function anomalyEvents(dailyBars, opts) {
  return detectAnomalies(dailyBars, opts).map((a) => {
    const parts = [];
    if (a.returnAnomaly) parts.push(`zmiana ${fmtPct(a.ret)} (${a.zScore.toFixed(1)}σ)`);
    if (a.volumeAnomaly) parts.push(`wolumen ${a.volumeRatio.toFixed(1)}× średniej`);
    return {
      id: `anomaly:${a.time}`,
      type: 'anomaly',
      time: a.time,
      title: `Nietypowa sesja: ${parts.join(', ')}`,
      source: 'Analiza statystyczna',
      data: a,
    };
  });
}

/** Attaches price reaction (computed on daily bars) to each event. */
export function withReactions(events, dailyBars) {
  return events.map((e) => ({
    ...e,
    reaction: e.time <= Date.now() / 1000 ? priceReaction(dailyBars, e.time, { afterClose: Boolean(e.afterClose) }) : null,
  }));
}

function median(arr) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function reactionStats(events) {
  const byType = new Map();
  for (const e of events) {
    if (!e.reaction || !Number.isFinite(e.reaction.d0)) continue;
    if (!byType.has(e.type)) byType.set(e.type, []);
    byType.get(e.type).push(e.reaction);
  }
  return [...byType.entries()].map(([type, rs]) => ({
    type,
    count: rs.length,
    medianAbsD0: median(rs.map((r) => Math.abs(r.d0))),
    shareSignificant: rs.filter((r) => Math.abs(r.zScore) >= 2).length / rs.length,
  }));
}

export class EventsTab {
  /**
   * @param {HTMLElement} root
   * @param {{ onSelect: (event) => void }} hooks
   */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.events = [];
    this.filters = new Set(Object.keys(EVENT_STYLE));
    this.query = '';
    this.onlySignificant = false;
    this.root.innerHTML = `
      <div class="ev-toolbar">
        <div class="ev-filters"></div>
        <input type="search" class="ev-search" placeholder="Szukaj w tytułach…" maxlength="80">
        <label class="chk"><input type="checkbox" class="ev-sig"> tylko istotne (|z| ≥ 2)</label>
      </div>
      <div class="ev-status"></div>
      <div class="ev-stats"></div>
      <div class="ev-table-wrap">
        <table class="ev-table">
          <thead><tr><th>Data</th><th>Typ</th><th>Wydarzenie</th><th title="Zmiana kursu w dniu reakcji względem poprzedniego zamknięcia">Reakcja D0</th><th title="Skumulowana zmiana do 5. sesji">D+5</th><th title="Reakcja D0 w odchyleniach standardowych dziennych zmian z 60 sesji">z</th></tr></thead>
          <tbody></tbody>
        </table>
      </div>`;
    this.statusEl = root.querySelector('.ev-status');
    this.statsEl = root.querySelector('.ev-stats');
    this.tbody = root.querySelector('tbody');

    const filtersEl = root.querySelector('.ev-filters');
    for (const [type, st] of Object.entries(EVENT_STYLE)) {
      const label = document.createElement('label');
      label.className = 'chip';
      label.innerHTML = `<input type="checkbox" checked data-type="${type}"><i style="background:${st.color}"></i>${st.label} <span class="cnt" data-cnt="${type}"></span>`;
      filtersEl.append(label);
    }
    filtersEl.addEventListener('change', (e) => {
      const t = e.target.dataset.type;
      if (!t) return;
      if (e.target.checked) this.filters.add(t);
      else this.filters.delete(t);
      this.renderList();
    });
    root.querySelector('.ev-search').addEventListener('input', (e) => {
      this.query = e.target.value.trim().toLowerCase();
      this.renderList();
    });
    root.querySelector('.ev-sig').addEventListener('change', (e) => {
      this.onlySignificant = e.target.checked;
      this.renderList();
    });
    this.tbody.addEventListener('click', (e) => {
      if (e.target.closest('a')) return; // let external links open
      const row = e.target.closest('tr[data-id]');
      const ev = row && this.events.find((x) => x.id === row.dataset.id);
      if (ev) this.hooks.onSelect(ev);
    });
  }

  setLoading(msg = 'Wczytywanie wydarzeń…') {
    this.events = [];
    this.statusEl.innerHTML = `<div class="info">${escapeHtml(msg)}</div>`;
    this.statsEl.innerHTML = '';
    this.tbody.innerHTML = '';
  }

  setError(msg) {
    this.statusEl.innerHTML = `<div class="error">${escapeHtml(msg)}</div>`;
  }

  /**
   * @param {object[]} events  events with `reaction`
   * @param {{ sources: string[], warnings: string[] }} meta
   */
  setEvents(events, meta) {
    this.events = events;
    const notes = [
      meta.sources.length ? `<div class="info">Źródła: ${meta.sources.map(escapeHtml).join(', ')}</div>` : '',
      ...meta.warnings.map((w) => `<div class="warn">${escapeHtml(w)}</div>`),
    ];
    this.statusEl.innerHTML = notes.join('');
    for (const type of Object.keys(EVENT_STYLE)) {
      const el = this.root.querySelector(`[data-cnt="${type}"]`);
      if (el) el.textContent = `(${events.filter((e) => e.type === type).length})`;
    }
    const stats = reactionStats(events);
    this.statsEl.innerHTML = stats.length
      ? `<table class="ev-stats-table"><thead><tr><th>Typ</th><th>Liczba</th><th>Mediana |reakcji D0|</th><th>Udział istotnych (|z| ≥ 2)</th></tr></thead><tbody>${stats
        .map((s) => `<tr><td>${EVENT_STYLE[s.type]?.label ?? s.type}</td><td>${s.count}</td><td>${(100 * s.medianAbsD0).toFixed(2)}%</td><td>${(100 * s.shareSignificant).toFixed(0)}%</td></tr>`)
        .join('')}</tbody></table>`
      : '';
    this.renderList();
  }

  renderList() {
    const now = Date.now() / 1000;
    const rows = this.events.filter((e) => {
      if (!this.filters.has(e.type)) return false;
      if (this.query && !e.title.toLowerCase().includes(this.query)) return false;
      if (this.onlySignificant && !(Math.abs(e.reaction?.zScore) >= 2)) return false;
      return true;
    });
    if (!rows.length) {
      this.tbody.innerHTML = '<tr><td colspan="6" class="empty">Brak wydarzeń dla wybranych filtrów.</td></tr>';
      return;
    }
    this.tbody.innerHTML = rows.slice(0, 1000).map((e) => {
      const st = EVENT_STYLE[e.type];
      const r = e.reaction;
      const future = e.time > now;
      const title = e.url
        ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.title)}</a>`
        : escapeHtml(e.title);
      const z = r?.zScore;
      return `<tr data-id="${escapeHtml(e.id)}" class="${future ? 'future' : ''}">
        <td class="nowrap">${fmtDate(e.time, e.type === 'news')}${future ? ' <span class="badge">nadchodzące</span>' : ''}</td>
        <td><span class="type" style="--c:${st.color}">${st.label}</span></td>
        <td>${title}<div class="src">${escapeHtml(e.source || '')}${e.summary ? ` – ${escapeHtml(e.summary.slice(0, 220))}${e.summary.length > 220 ? '…' : ''}` : ''}</div></td>
        <td class="num ${pctClass(r?.d0)}">${fmtPct(r?.d0)}</td>
        <td class="num ${pctClass(r?.d5)}">${fmtPct(r?.d5)}</td>
        <td class="num ${Math.abs(z) >= 2 ? 'strong' : ''}">${Number.isFinite(z) ? z.toFixed(1) : '—'}</td>
      </tr>`;
    }).join('');
  }
}
