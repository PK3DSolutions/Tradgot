/**
 * HTTP layer: JSON API + static file server (no external dependencies).
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './http-client.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  // 'unsafe-eval' is required only by the custom-indicator Web Worker (new Function on user code).
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(payload);
}

/**
 * @param {{ services: ReturnType<import('./services.js').createServices>, publicDir: string, vendor: Record<string,string>, log?: Function }} deps
 */
export function createApp({ services, publicDir, vendor, log = console.error }) {
  const routes = {
    '/api/providers': () => services.listProviders(),
    '/api/search': (q) => services.search(q.get('provider'), q.get('q')),
    '/api/history': (q) => services.history(q.get('id'), q.get('interval') || '1d', q.get('range') || '1y'),
    '/api/quote': (q) => services.quote(q.get('id')),
    '/api/events': (q) => services.events(q.get('id')),
  };

  async function serveStatic(res, urlPath) {
    let file;
    if (Object.hasOwn(vendor, urlPath)) {
      file = vendor[urlPath];
    } else {
      const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
      file = path.resolve(publicDir, `.${rel}`);
      // Path-traversal guard.
      if (!file.startsWith(publicDir + path.sep)) throw new HttpError('Forbidden', 403);
    }
    let st;
    try {
      st = await stat(file);
    } catch {
      throw new HttpError('Not found', 404);
    }
    if (!st.isFile()) throw new HttpError('Not found', 404);
    const body = await readFile(file);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  }

  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'Bad request' });
    }
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError('Method not allowed', 405);
      const handler = routes[url.pathname];
      if (handler) return sendJson(res, 200, await handler(url.searchParams));
      if (url.pathname.startsWith('/api/')) throw new HttpError('Not found', 404);
      await serveStatic(res, url.pathname);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log(`[${new Date().toISOString()}] ${req.method} ${url.pathname}: ${err.stack || err.message}`);
      const message = err instanceof HttpError ? err.message : 'Wewnętrzny błąd serwera';
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.end();
    }
  });
}
