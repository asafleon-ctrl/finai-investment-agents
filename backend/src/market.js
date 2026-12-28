import { FX_SOURCE, lastUsSession, PRICE_SOURCE, usClose } from './freshness.js';

const DAY = 86_400_000;

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

/**
 * Daily closes of a US stock from Alpha Vantage, and the USD/ILS rate from the Bank of Israel.
 * Each part is null when it is missing or out of date: nothing may fill a price in itself.
 */
export function createMarket({ priceKey, priceUrl = 'https://www.alphavantage.co/query', fxUrl = 'https://boi.org.il/PublicApi/GetExchangeRate?key=USD' }) {
  const attempt = (label, load) => load().catch((err) => {
    // The address holds the key, so only the kind of failure is logged.
    console.error(`${label} unavailable:`, err.name, /^(status \d+|no data)$/.test(err.message) ? err.message : '');
    return null;
  });

  /** Daily closes, newest first. A day that has not closed yet is left out: its number is not a closing price. */
  async function loadSeries(ticker, now) {
    const query = new URLSearchParams({ function: 'TIME_SERIES_DAILY', symbol: ticker, outputsize: 'compact', apikey: priceKey });
    const series = (await getJson(`${priceUrl}?${query}`))['Time Series (Daily)'];
    const days = Object.entries(series ?? {}).map(([date, d]) => ({ date, close: Number(d['4. close']) }))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.close > 0 && d.close < Infinity)
      .map((d) => ({ ...d, asOf: usClose(d.date) }))
      .filter((d) => Date.parse(d.asOf) <= now)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (!days.length) throw new Error('no data');
    return days;
  }

  async function loadPrice(ticker, now) {
    const days = await loadSeries(ticker, now);
    const session = lastUsSession(now);
    if (!session || days[0].date < session) throw new Error('no data');
    const change = (n) => days[n] ? Number(((days[0].close / days[n].close - 1) * 100).toFixed(2)) : null;
    return { close: days[0].close, currency: 'USD', closeDate: days[0].date, changePct5Days: change(5), changePct20Days: change(20), source: PRICE_SOURCE };
  }

  async function loadFx(now) {
    const data = await getJson(fxUrl);
    const rate = Number(data.currentExchangeRate);
    if (!(rate > 0) || !(now - Date.parse(data.lastUpdate) <= 6 * DAY)) throw new Error('no data');
    return { rate, asOf: new Date(data.lastUpdate).toISOString(), source: FX_SOURCE };
  }

  return {
    hasPrices: Boolean(priceKey),
    loadCloses: (ticker, now = Date.now()) => priceKey ? attempt('price', () => loadSeries(ticker, now)) : Promise.resolve(null),
    loadFx: (now = Date.now()) => attempt('exchange rate', () => loadFx(now)),
    async load(ticker, now = Date.now()) {
      const [price, fx] = await Promise.all([priceKey ? attempt('price', () => loadPrice(ticker, now)) : null, attempt('exchange rate', () => loadFx(now))]);
      return { price, fx };
    }
  };
}
