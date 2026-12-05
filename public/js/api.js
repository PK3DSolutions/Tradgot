/** Thin client for the backend JSON API. */

async function getJson(path, params = {}, { signal } = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const res = await fetch(`${path}?${qs}`, { signal, headers: { Accept: 'application/json' } });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error */
  }
  if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
  return body;
}

export const api = {
  providers: () => getJson('/api/providers'),
  search: (provider, q, opts) => getJson('/api/search', { provider, q }, opts),
  history: (id, interval, range, opts) => getJson('/api/history', { id, interval, range }, opts),
  quote: (id, opts) => getJson('/api/quote', { id }, opts),
  events: (id, opts) => getJson('/api/events', { id }, opts),
};
