// One-off diagnostic: which keyless price sources answer from GitHub Actions? (SPY / AGG only — benchmark tickers)
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'application/json, text/csv, */*' };
const tests = {
  cboe: 'https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/SPY.json',
  cboe_agg: 'https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/AGG.json',
  cnbc: 'https://ts-api.cnbc.com/harmony/app/charts/5Y.json?symbol=SPY',
  nasdaq_hist: 'https://api.nasdaq.com/api/quote/SPY/historical?assetclass=etf&fromdate=2025-01-01&limit=10',
  stooq_pl: 'https://stooq.pl/q/d/l/?s=spy.us&i=d',
  yahoo_v7: 'https://query1.finance.yahoo.com/v7/finance/download/SPY?period1=1735689600&period2=1800000000&interval=1d',
  yahoo_div: 'https://query2.finance.yahoo.com/v8/finance/chart/SPY?range=1y&interval=1mo&events=div',
  fred_api: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500',
  wsj: 'https://www.wsj.com/market-data/quotes/etf/SPY/historical-prices/download?num_rows=30&range_days=30',
  marketwatch: 'https://www.marketwatch.com/investing/fund/spy/downloaddatapartial?startdate=11/01/2026&enddate=12/18/2026&frequency=p1d&csvdownload=true',
  ishares: 'https://www.ishares.com/us/products/239458/ishares-core-total-us-bond-market-etf/1467271812596.ajax?fileType=xls&fileName=iShares-Core-US-Aggregate-Bond-ETF_fund&dataType=fund',
  alphav_demo: 'https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=IBM&apikey=demo',
  msft_money: 'https://assets.msn.com/service/Finance/Charts/TimeRange?apikey=0QfOX3Vn51YCzitbLaRkTTBadtWpgTN8NZLW0C1SEM&StartTime=2025-01-01T00:00:00.000Z&EndTime=2026-12-18T23:59:59.858Z&timeframe=1&ocid=finance-utils-peregrine&cm=en-us&ids=a1mou2',
  google: 'https://www.google.com/finance/quote/SPY:NYSEARCA',
  twelvedata_demo: 'https://api.twelvedata.com/time_series?symbol=SPY&interval=1day&outputsize=5&apikey=demo',
};
for (const [k, u] of Object.entries(tests)) {
  try {
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(12000) });
    const t = await r.text();
    console.log(`${k.padEnd(16)} HTTP ${r.status} len ${t.length} :: ${t.slice(0, 160).replace(/\s+/g, ' ')}`);
  } catch (e) { console.log(`${k.padEnd(16)} ${e.name} ${e.message.slice(0, 80)}`); }
}
