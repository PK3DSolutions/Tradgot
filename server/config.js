/**
 * Runtime configuration. Values come from process.env, optionally pre-loaded from
 * a `.env` file in the project root (KEY=VALUE lines; existing env vars win).
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseDotEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (/^[A-Z_][A-Z0-9_]*$/i.test(key)) out[key] = value;
  }
  return out;
}

function loadDotEnv(file) {
  if (!existsSync(file)) return;
  const parsed = parseDotEnv(readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT ?? '8080', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid PORT: ${env.PORT}`);
  return {
    port,
    // Local-only by default: the server proxies API keys and must not be exposed publicly.
    host: env.HOST || '127.0.0.1',
    twelveDataKey: env.TWELVEDATA_API_KEY || '',
    finnhubKey: env.FINNHUB_API_KEY || '',
    binanceBaseUrl: (env.BINANCE_BASE_URL || 'https://api.binance.com').replace(/\/+$/, ''),
    // Official market-data-only endpoint, used automatically when the main one returns HTTP 451 (region block).
    binanceFallbackUrl: (env.BINANCE_FALLBACK_URL ?? 'https://data-api.binance.vision').replace(/\/+$/, ''),
    yahooEnabled: (env.YAHOO_ENABLED ?? 'true').toLowerCase() !== 'false',
    // Yahoo's public endpoints reject requests without a browser-like User-Agent (HTTP 429).
    yahooUserAgent: env.YAHOO_USER_AGENT || 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
    upstreamTimeoutMs: 15000,
  };
}

export function initConfig() {
  loadDotEnv(path.join(ROOT_DIR, '.env'));
  return loadConfig();
}
