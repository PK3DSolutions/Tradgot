# Tradgot (Market Analyzer)

Lokalna aplikacja webowa do analizy wykresów instrumentów finansowych (akcje US i GPW, ETF, indeksy, forex, surowce, kryptowaluty) z zakładką **Wydarzenia**, która pokazuje zdarzenia wpływające na kurs i mierzy reakcję ceny.

## Uruchomienie

Wymagany Node.js ≥ 20.10 (bez innych zależności runtime poza biblioteką wykresów).

```bash
npm install
cp .env.example .env    # opcjonalnie: klucze Twelve Data / Finnhub
npm start               # http://127.0.0.1:8080
npm test                # testy jednostkowe i integracyjne (node:test)
```

Za korporacyjnym proxy: `NODE_USE_ENV_PROXY=1 npm start` (Node ≥ 22.21 / 24.5).

## Źródła danych

| Źródło | Klucz | Zakres | Uwagi |
|---|---|---|---|
| Yahoo Finance | nie | US, GPW (`PKN.WA`), indeksy (`^GSPC`), forex (`EURPLN=X`), surowce (`GC=F`), krypto (`BTC-USD`) | nieoficjalne API; dywidendy, splity, newsy; brak 4H; intraday: 1m ≤ 7 dni, 5–30m ≤ 59 dni, 1H ≤ 729 dni |
| Binance | nie | krypto spot (`BTCUSDT`) | oficjalne API; wszystkie interwały |
| Twelve Data | tak | US, forex (`EUR/USD`), surowce (`XAU/USD`) | oficjalne API; darmowy plan 8 zapytań/min |
| Finnhub | tak | tylko wydarzenia | newsy spółek US (≈1 rok), kalendarz EPS (z niespodzianką vs konsensus), newsy krypto |

Identyfikator instrumentu ma postać `źródło:SYMBOL`, np. `yahoo:CDR.WA`, `binance:ETHUSDT`, `td:AAPL@XNAS`. Na jednej liście obserwowanych można mieszać źródła. W wyszukiwarce Enter wczytuje wpisany symbol bezpośrednio.

## Funkcje

- **Wykres**: świece i linia, wolumen, interwały 1m–1M, zakresy, legenda OHLC i wartości wskaźników pod kursorem, czas lokalny dla intraday.
- **Wskaźniki wbudowane**: SMA, EMA, WMA, Bollinger, Donchian, VWAP, RSI, MACD, Stochastic, ATR, ADX/DMI, CCI, OBV, ROC. Oscylatory trafiają do osobnych paneli, a parametry można edytować.
- **Własne wskaźniki** (✎ Edytor): skrypty JavaScript z biblioteką funkcji i API rysowania. Wykonywane w Web Workerze z limitem 3 s, z eksportem i importem JSON.
- **Rysowanie**: poziomy i linie trendu, zapisywane osobno dla każdego instrumentu.
- **Wydarzenia**: newsy, wyniki (EPS), dywidendy, splity i anomalie statystyczne (|zmiana| ≥ 3σ lub wolumen ≥ 3× średniej z 60 sesji). Dla każdego wydarzenia liczona jest reakcja D0 i D+5 oraz z-score. Dostępne są filtry i statystyka per typ, wydarzenia widać jako markery na wykresie, a kliknięcie wydarzenia przewija do niego wykres.

### API skryptów własnych wskaźników

```js
// serie: open, high, low, close, volume, hl2, hlc3, ohlc4, time, n (liczba świec)
// funkcje: sma, ema, rma, wma, stdev, highest, lowest, change, roc, tr, atr, rsi, macd,
//          stoch, bollinger, donchian, cci, obv, adx, vwap, crossover, crossunder, offset, series(fn)
const len = input('length', 20, { min: 2, max: 300 });   // parametr edytowalny w UI
plot(ema(close, len), { title: 'EMA', color: '#2962ff' }); // style: 'line' | 'histogram'
hline(0);
marker(crossover(close, ema(close, len)), { text: 'BUY', position: 'below' });
```

Skrypty to kod JavaScript. Izolacja (worker bez DOM, zablokowane API sieciowe, CSP, timeout) utrudnia przypadkowe nadużycia, ale **nie jest** piaskownicą bezpieczeństwa. Importuj tylko zaufane skrypty.

## Metodologia reakcji na wydarzenia

- Liczona na notowaniach dziennych. Świeca reakcji to świeca zawierająca wydarzenie; dla wydarzeń z przerwy (weekend lub święto) i wyników „po sesji” (`amc`) jest to następna świeca.
- D0 = zamknięcie świecy reakcji / poprzednie zamknięcie − 1. D+5 = skumulowana zmiana do 5. świecy.
- z = D0 / σ dziennych stóp zwrotu z 60 świec przed wydarzeniem.
- Ograniczenie: dla newsów bez znanych godzin sesji news opublikowany po zamknięciu tego samego dnia jest przypisany do tej sesji.

## Architektura

```
server/            Node.js http (bez zależności): API JSON, cache TTL, statyczne pliki, CSP
  providers/       yahoo, binance, twelvedata, finnhub – wspólny interfejs
  services.js      walidacja, cache, agregacja wydarzeń (częściowe błędy → warnings)
public/js/
  indicators/      lib.js (czyste funkcje TA), builtin.js, script-runtime.js + worker
  analysis/        reakcje na wydarzenia, wykrywanie anomalii
  chart-view.js    lightweight-charts v5 (panele, markery, rysowanie)
test/              node:test; referencje wskaźników wygenerowane niezależnie (pandas)
```

Klucze API pozostają po stronie serwera (nagłówki HTTP, nie URL) i nie trafiają do przeglądarki. Serwer domyślnie nasłuchuje wyłącznie na `127.0.0.1`.
