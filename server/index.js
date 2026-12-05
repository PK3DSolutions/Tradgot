#!/usr/bin/env node
/** Entry point: `npm start` */
import path from 'node:path';
import { initConfig, ROOT_DIR } from './config.js';
import { TtlCache } from './cache.js';
import { createServices } from './services.js';
import { createApp } from './app.js';
import { createYahooProvider } from './providers/yahoo.js';
import { createBinanceProvider } from './providers/binance.js';
import { createTwelveDataProvider } from './providers/twelvedata.js';
import { createFinnhubClient } from './providers/finnhub.js';

const cfg = initConfig();
const cache = new TtlCache({ maxEntries: 1000 });
const services = createServices({
  providers: [createYahooProvider(cfg), createBinanceProvider(cfg, cache), createTwelveDataProvider(cfg)],
  finnhub: createFinnhubClient(cfg),
  cache,
});

const app = createApp({
  services,
  publicDir: path.join(ROOT_DIR, 'public'),
  vendor: {
    '/vendor/lightweight-charts.mjs': path.join(ROOT_DIR, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs'),
  },
});

app.listen(cfg.port, cfg.host, () => {
  console.log(`Market Analyzer: http://${cfg.host}:${cfg.port}`);
  for (const p of services.listProviders()) console.log(`  - ${p.name}: ${p.enabled ? 'aktywne' : `nieaktywne (${p.reason})`}`);
});
