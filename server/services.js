/**
 * Application services: provider registry, cached data access and event aggregation.
 * Kept independent of the HTTP layer so it can be unit-tested with stub providers.
 */
import { HttpError } from './http-client.js';
import { parseInstrumentId, requireInterval, requireRange, isIntraday, MAX_BARS } from './market.js';

const TTL = {
  search: 10 * 60 * 1000,
  quote: 60 * 1000,
  historyIntraday: 60 * 1000,
  historyDaily: 15 * 60 * 1000,
  events: 30 * 60 * 1000,
};

const DAY = 86400;

export function createServices({ providers, finnhub, cache, now = () => Math.floor(Date.now() / 1000) }) {
  const byId = new Map(providers.map((p) => [p.id, p]));

  function provider(id) {
    const p = byId.get(id);
    if (!p) throw new HttpError(`Nieznane źródło danych: ${id}`, 400);
    const st = p.status();
    if (!st.enabled) throw new HttpError(`${p.name}: ${st.reason}`, 503);
    return p;
  }

  function resolve(instrumentId) {
    const { provider: pid, symbol } = parseInstrumentId(instrumentId);
    return { p: provider(pid), symbol };
  }

  return {
    listProviders() {
      return providers.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        intervals: p.intervals,
        examples: p.examples,
        ...p.status(),
      })).concat([{
        id: 'finnhub',
        name: 'Finnhub (wydarzenia)',
        description: 'Newsy spółek US, kalendarz wyników (EPS), newsy krypto. Uzupełnia zakładkę Wydarzenia.',
        eventsOnly: true,
        ...(finnhub.enabled() ? { enabled: true } : { enabled: false, reason: 'Brak FINNHUB_API_KEY w .env' }),
      }]);
    },

    async search(providerId, q) {
      const query = String(q ?? '').trim();
      if (query.length < 1 || query.length > 40) throw new HttpError('Zapytanie musi mieć 1–40 znaków', 400);
      const p = provider(providerId);
      return cache.wrap(`search:${p.id}:${query.toLowerCase()}`, TTL.search, () => p.search(query));
    },

    async history(instrumentId, interval, range) {
      requireInterval(interval);
      requireRange(range);
      const { p, symbol } = resolve(instrumentId);
      if (!p.intervals.includes(interval)) throw new HttpError(`${p.name}: interwał ${interval} nie jest obsługiwany`, 400);
      const ttl = isIntraday(interval) ? TTL.historyIntraday : TTL.historyDaily;
      const data = await cache.wrap(`history:${instrumentId}:${interval}:${range}`, ttl, () => p.history(symbol, interval, range));
      const capped = data.bars.length >= MAX_BARS;
      const notice = data.notice ?? (capped ? `Wyświetlono ${MAX_BARS} najnowszych świec – dla dłuższej historii wybierz większy interwał.` : undefined);
      return { id: instrumentId, provider: p.id, interval, range, ...data, notice };
    },

    async quote(instrumentId) {
      const { p, symbol } = resolve(instrumentId);
      return cache.wrap(`quote:${instrumentId}`, TTL.quote, () => p.quote(symbol));
    },

    /**
     * Aggregates events from the instrument's own provider and Finnhub.
     * Partial failures do not fail the request: they are reported in `warnings`.
     */
    async events(instrumentId) {
      const { p, symbol } = resolve(instrumentId);
      return cache.wrap(`events:${instrumentId}`, TTL.events, async () => {
        const t = now();
        const cls = p.classify(symbol);
        const tasks = [];
        if (p.events) tasks.push([p.name, () => p.events(symbol).then((r) => r.events)]);
        if (finnhub.enabled()) {
          if (cls.finnhubSymbol) {
            tasks.push(['Finnhub – newsy', () => finnhub.companyNews(cls.finnhubSymbol, t - 365 * DAY, t)]);
            tasks.push(['Finnhub – wyniki', () => finnhub.earnings(cls.finnhubSymbol, t - 5 * 365 * DAY, t + 180 * DAY)]);
          } else if (cls.kind === 'crypto') {
            tasks.push(['Finnhub – newsy krypto', () => finnhub.cryptoNews()]);
          }
        }

        const settled = await Promise.allSettled(tasks.map(([, fn]) => fn()));
        const warnings = [];
        const sources = [];
        let events = [];
        settled.forEach((r, i) => {
          const name = tasks[i][0];
          if (r.status === 'fulfilled') {
            sources.push(name);
            events = events.concat(r.value);
          } else {
            warnings.push(`${name}: ${r.reason?.message || 'błąd'}`);
          }
        });
        if (!finnhub.enabled() && cls.kind !== 'other') {
          warnings.push('Dodaj FINNHUB_API_KEY w .env, aby pobierać kalendarz wyników i więcej newsów.');
        }
        if (cls.kind === 'equity-intl') {
          warnings.push('Kalendarz wyników (EPS) z Finnhub jest dostępny tylko dla spółek z USA w planie darmowym.');
        }
        return { id: instrumentId, events: dedupeAndSort(events), sources, warnings };
      });
    },
  };
}

/** Removes duplicate news (same normalized title) and sorts newest first. Adds stable ids. */
export function dedupeAndSort(events) {
  const seen = new Set();
  const out = [];
  for (const e of events) {
    if (!Number.isFinite(e.time) || !e.title) continue;
    const key = e.type === 'news' ? `news:${e.title.toLowerCase().replace(/\W+/g, ' ').trim()}` : `${e.type}:${e.time}:${e.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...e, id: hashId(key) });
  }
  return out.sort((a, b) => b.time - a.time);
}

function hashId(s) {
  let h = 2166136261; // FNV-1a 32-bit
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
