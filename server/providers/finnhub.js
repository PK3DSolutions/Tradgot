/**
 * Finnhub – secondary source for events (company news, earnings calendar, crypto news).
 * Official API, free key: https://finnhub.io. Docs: https://finnhub.io/docs/api
 * Free plan: company news ~1 year back, North-American companies.
 */
import { fetchJson } from '../http-client.js';
import { isoDate } from '../market.js';

const BASE = 'https://finnhub.io/api/v1';
const SOURCE = 'Finnhub';
const HOUR_LABEL = { bmo: 'przed sesją', amc: 'po sesji', dmh: 'w trakcie sesji' };

const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : undefined);
const fmt = (v, digits = 2) => (Number.isFinite(v) ? v.toFixed(digits) : '—');

export function createFinnhubClient(cfg) {
  const get = (path, params) =>
    fetchJson(`${BASE}${path}?${new URLSearchParams(params)}`, {
      headers: { 'X-Finnhub-Token': cfg.finnhubKey },
      timeoutMs: cfg.upstreamTimeoutMs,
      source: SOURCE,
    });

  return {
    enabled: () => Boolean(cfg.finnhubKey),

    async companyNews(symbol, fromSec, toSec) {
      const list = await get('/company-news', { symbol, from: isoDate(fromSec), to: isoDate(toSec) });
      return (Array.isArray(list) ? list : [])
        .filter((n) => Number.isFinite(n?.datetime) && n.headline)
        .map((n) => ({
          type: 'news',
          time: n.datetime,
          title: n.headline,
          summary: n.summary || undefined,
          url: safeUrl(n.url),
          source: n.source || SOURCE,
        }));
    },

    async earnings(symbol, fromSec, toSec) {
      const body = await get('/calendar/earnings', { symbol, from: isoDate(fromSec), to: isoDate(toSec) });
      return (body?.earningsCalendar ?? [])
        .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e?.date ?? ''))
        .map((e) => {
          const surprise = Number.isFinite(e.epsActual) && Number.isFinite(e.epsEstimate) && e.epsEstimate !== 0
            ? (100 * (e.epsActual - e.epsEstimate)) / Math.abs(e.epsEstimate)
            : NaN;
          const when = HOUR_LABEL[e.hour] ? ` (${HOUR_LABEL[e.hour]})` : '';
          const title = Number.isFinite(e.epsActual)
            ? `Wyniki Q${e.quarter} ${e.year}${when}: EPS ${fmt(e.epsActual)} vs prognoza ${fmt(e.epsEstimate)}${Number.isFinite(surprise) ? ` (${surprise >= 0 ? '+' : ''}${surprise.toFixed(1)}%)` : ''}`
            : `Zapowiedziane wyniki Q${e.quarter} ${e.year}${when}: prognoza EPS ${fmt(e.epsEstimate)}`;
          return {
            type: 'earnings',
            time: Date.parse(`${e.date}T00:00:00Z`) / 1000,
            title,
            source: SOURCE,
            afterClose: e.hour === 'amc',
            data: {
              epsActual: e.epsActual ?? null,
              epsEstimate: e.epsEstimate ?? null,
              revenueActual: e.revenueActual ?? null,
              revenueEstimate: e.revenueEstimate ?? null,
              surprisePct: Number.isFinite(surprise) ? surprise : null,
              hour: e.hour || null,
            },
          };
        });
    },

    async cryptoNews() {
      const list = await get('/news', { category: 'crypto' });
      return (Array.isArray(list) ? list : [])
        .filter((n) => Number.isFinite(n?.datetime) && n.headline)
        .map((n) => ({
          type: 'news',
          time: n.datetime,
          title: n.headline,
          summary: n.summary || undefined,
          url: safeUrl(n.url),
          source: `${n.source || SOURCE} · rynek krypto`,
        }));
    },
  };
}
