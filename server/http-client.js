/** Minimal JSON HTTP client for upstream market-data APIs. */

export class HttpError extends Error {
  /**
   * @param {string} message  user-facing message (must never contain API keys / URLs with tokens)
   * @param {number} status   HTTP status returned to the browser
   * @param {number} [upstreamStatus]
   */
  constructor(message, status = 500, upstreamStatus = undefined) {
    super(message);
    this.status = status;
    this.upstreamStatus = upstreamStatus; // original HTTP status of the upstream API, if any
  }
}

/**
 * GET a JSON document. Upstream errors are mapped to HttpError with safe messages.
 * @param {string} url
 * @param {{ headers?: Record<string,string>, timeoutMs?: number, source: string }} opts
 */
export async function fetchJson(url, { headers = {}, timeoutMs = 15000, source }) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new HttpError(`${source}: przekroczono czas oczekiwania na odpowiedź`, 504);
    throw new HttpError(`${source}: błąd połączenia (${err?.cause?.code || err?.message || 'unknown'})`, 502);
  }

  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const u = res.status;
    if (u === 429) throw new HttpError(`${source}: przekroczono limit zapytań – spróbuj ponownie za chwilę`, 429, u);
    if (u === 401 || u === 403) throw new HttpError(`${source}: odmowa dostępu (sprawdź klucz API / plan)`, 502, u);
    if (u === 404) throw new HttpError(`${source}: nie znaleziono instrumentu`, 404, u);
    if (u === 451) throw new HttpError(`${source}: usługa niedostępna w tym regionie`, 502, u);
    throw new HttpError(`${source}: błąd źródła danych (HTTP ${u})`, 502, u);
  }
  if (body === null) throw new HttpError(`${source}: nieprawidłowa odpowiedź (brak JSON)`, 502);
  return body;
}
