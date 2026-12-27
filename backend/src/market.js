const DAY = 86_400_000;

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

/**
 * Latest daily close of a US stock from Alpha Vantage, and the USD/ILS rate from the Bank of Israel.
 * Each part is null when it is missing or out of date: agents must never fill a price in themselves.
 */
export function createMarket({ priceKey, priceUrl = 'https://www.alphavantage.co/query', fxUrl = 'https://boi.org.il/PublicApi/GetExchangeRate?key=USD' }) {
  const attempt = (label, load) => load().catch((err) => {
    // The address holds the key, so only the kind of failure is logged.
    console.error(`${label} unavailable:`, err.name, /^(status \d+|no data)$/.test(err.message) ? err.message : '');
    return null;
  });

  async function loadPrice(ticker, now) {
    const query = new URLSearchParams({ function: 'TIME_SERIES_DAILY', symbol: ticker, outputsize: 'compact', apikey: priceKey });
    const series = (await getJson(`${priceUrl}?${query}`))['Time Series (Daily)'];
    const days = Object.entries(series ?? {}).map(([date, d]) => ({ date, close: Number(d['4. close']) }))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.close > 0).sort((a, b) => b.date.localeCompare(a.date));
    // Five days cover a weekend with a holiday.
    if (!days.length || now - Date.parse(days[0].date) > 5 * DAY) throw new Error('no data');
    const change = (n) => days[n] ? Number(((days[0].close / days[n].close - 1) * 100).toFixed(2)) : null;
    return { close: days[0].close, currency: 'USD', closeDate: days[0].date, changePct5Days: change(5), changePct20Days: change(20), source: 'Alpha Vantage' };
  }

  async function loadFx(now) {
    const data = await getJson(fxUrl);
    const rate = Number(data.currentExchangeRate);
    if (!(rate > 0) || !(now - Date.parse(data.lastUpdate) <= 6 * DAY)) throw new Error('no data');
    return { rate, asOf: new Date(data.lastUpdate).toISOString(), source: 'בנק ישראל' };
  }

  return {
    hasPrices: Boolean(priceKey),
    async load(ticker, now = Date.now()) {
      const [price, fx] = await Promise.all([priceKey ? attempt('price', () => loadPrice(ticker, now)) : null, attempt('exchange rate', () => loadFx(now))]);
      return { price, fx };
    }
  };
}
