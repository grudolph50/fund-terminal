// Nightly data feed for Fund Terminal. Runs in GitHub Actions (.github/workflows/data-feed.yml).
// PRIVACY: both lists are whole-market and fixed. Nothing here is derived from anyone's holdings,
// so the public data/ folder reveals nothing about the portfolio.
//   data/prices.json   — daily total-return closes (dividend-adjusted) for a fixed benchmark universe
//   data/earnings.json — the entire US earnings calendar for the next ~90 days
import { readFile, writeFile } from 'node:fs/promises';

const BENCH = [
  // US broad / style / size
  'SPY', 'VOO', 'IVV', 'VTI', 'QQQ', 'DIA', 'IWM', 'IWB', 'MDY', 'IJH', 'IJR', 'RSP', 'VUG', 'VTV', 'IWF', 'IWD', 'SCHG', 'SCHD', 'SCHB', 'MTUM', 'QUAL', 'USMV',
  // global / international
  'VT', 'ACWI', 'VXUS', 'VEA', 'EFA', 'IEFA', 'VWO', 'EEM', 'IEMG', 'EWJ', 'EWU', 'EWG', 'EWC', 'FXI', 'INDA',
  // fixed income / cash / real assets
  'AGG', 'BND', 'TLT', 'IEF', 'SHY', 'BIL', 'SGOV', 'LQD', 'HYG', 'TIP', 'MUB', 'GLD', 'IAU', 'SLV', 'DBC', 'VNQ',
  // sectors
  'XLK', 'XLF', 'XLV', 'XLE', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC', 'SMH', 'SOXX', 'IGV', 'KRE', 'XBI', 'ITA',
];
const FROM = '2025-01-01';
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'application/json, text/plain, */*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ymd = d => d.toISOString().slice(0, 10);

async function readJson(path, fallback) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; } }
const dead = {};   // source -> consecutive failures; after 3 the source is skipped for this run
async function get(url, src, tries = 2) {
  if ((dead[src] || 0) >= 3) return null;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(10000) });
      if (r.ok) { dead[src] = 0; return r; }
      console.log(`  ${src} HTTP ${r.status}`);
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { console.log(`  ${src} ${e.name}: ${e.message}`.slice(0, 160)); }
    await sleep(1000 * (i + 1));
  }
  dead[src] = (dead[src] || 0) + 1;
  return null;
}

async function yahoo(t) {
  const p1 = Math.floor(Date.parse(FROM) / 1000), p2 = Math.floor(Date.now() / 1000) + 86400;
  for (const host of ['query1', 'query2']) {
    const r = await get(`https://${host}.finance.yahoo.com/v8/finance/chart/${t}?period1=${p1}&period2=${p2}&interval=1d&events=div,split`, 'yahoo-' + host);
    if (!r || !r.ok) continue;
    const j = await r.json().catch(() => null); const res = j?.chart?.result?.[0];
    const ts = res?.timestamp, adj = res?.indicators?.adjclose?.[0]?.adjclose || res?.indicators?.quote?.[0]?.close;
    if (!ts || !adj) continue;
    const off = res.meta?.gmtoffset || 0, out = {};
    ts.forEach((s, i) => { if (adj[i] != null) out[ymd(new Date((s + off) * 1000))] = +adj[i].toFixed(4); });
    if (Object.keys(out).length) return out;
  }
  return null;
}
async function stooq(t) {   // fallback: unadjusted closes
  const r = await get(`https://stooq.com/q/d/l/?s=${t.toLowerCase()}.us&i=d&d1=${FROM.replace(/-/g, '')}`, 'stooq');
  if (!r || !r.ok) return null;
  const lines = (await r.text()).trim().split('\n'); if (!/^Date,/.test(lines[0] || '')) return null;
  const out = {}; for (const l of lines.slice(1)) { const c = l.split(','); if (c[4] && isFinite(+c[4])) out[c[0]] = +c[4]; }
  return Object.keys(out).length ? out : null;
}

// Keyed sources (free accounts; keys live in GitHub repo secrets, never in the code)
const TIINGO = process.env.TIINGO_API_KEY, FINNHUB = process.env.FINNHUB_API_KEY;
async function tiingo(t) {
  if (!TIINGO) return null;
  const r = await get(`https://api.tiingo.com/tiingo/daily/${t}/prices?startDate=${FROM}&token=${TIINGO}`, 'tiingo');
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  if (!Array.isArray(j) || !j.length) return null;
  const out = {}; for (const x of j) if (x.adjClose != null) out[x.date.slice(0, 10)] = +x.adjClose.toFixed(4);
  return out;
}
// FRED (St. Louis Fed): index levels, no key. Price-only (no dividends) — used as a fallback proxy.
const FRED = { SP500: 'SP500', NASDAQCOM: 'NASDAQCOM', DJIA: 'DJIA' };
async function fred(id) {
  const r = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${FROM}`, 'fred');
  if (!r || !r.ok) return null;
  const out = {}; for (const l of (await r.text()).trim().split('\n').slice(1)) { const [d, v] = l.split(','); if (v && isFinite(+v)) out[d] = +v; }
  return Object.keys(out).length ? out : null;
}

// CNBC chart API: keyless, answers from GitHub Actions. Daily closes (price-only for ETFs).
async function cnbcRange(sym, range) {
  const r = await get(`https://ts-api.cnbc.com/harmony/app/charts/${range}.json?symbol=${encodeURIComponent(sym)}`, 'cnbc');
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  const bars = j?.barData?.priceBars; if (!Array.isArray(bars) || !bars.length) return null;
  const out = {};
  for (const b of bars) { const d = String(b.tradeTime || ''); const day = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8); if (day >= FROM && isFinite(+b.close)) out[day] = +(+b.close).toFixed(4); }
  return Object.keys(out).length ? out : null;
}
// 5Y comes back weekly, 1Y daily: weekly bars fill older dates, daily bars override for the last year.
async function cnbc(sym) {
  const wk = await cnbcRange(sym, '5Y'), dy = await cnbcRange(sym, '1Y');
  if (!wk && !dy) return null;
  const out = { ...(wk || {}) };
  if (dy) { const first = Object.keys(dy).sort()[0]; for (const k of Object.keys(out)) if (k >= first) delete out[k]; Object.assign(out, dy); }
  return Object.fromEntries(Object.entries(out).sort());
}
// Total-return indexes (dividends reinvested) — preferred over price-only ETF closes for the S&P 500.
const TR_INDEX = { 'TR:SP500': '.SPXTR' };

async function prices() {
  const old = await readJson('data/prices.json', { prices: {} }), out = {}, src = {};
  for (const t of BENCH) {
    let s = await tiingo(t), from = 'tiingo';
    if (!s) { s = await cnbc(t); from = 'cnbc'; }
    if (!s) { s = await yahoo(t); from = 'yahoo'; }
    if (!s) { s = await stooq(t); from = 'stooq'; }
    console.log(t, s ? from + ' ' + Object.keys(s).length : 'FAILED');
    if (s) { out[t] = s; src[t] = from; } else if (old.prices?.[t]) { out[t] = old.prices[t]; src[t] = 'stale'; }
    await sleep(250);
  }
  for (const [key, sym] of Object.entries(TR_INDEX)) {
    const s = await cnbc(sym); console.log(key, s ? 'cnbc ' + Object.keys(s).length : 'FAILED');
    if (s) { out[key] = s; src[key] = 'cnbc'; } else if (old.prices?.[key]) { out[key] = old.prices[key]; src[key] = 'stale'; }
  }
  for (const [k, id] of Object.entries(FRED)) {
    const s = await fred(id); const key = 'FRED:' + k;
    console.log(key, s ? 'fred ' + Object.keys(s).length : 'FAILED');
    if (s) { out[key] = s; src[key] = 'fred'; } else if (old.prices?.[key]) { out[key] = old.prices[key]; src[key] = 'stale'; }
  }
  const ok = Object.values(src).filter(x => x !== 'stale').length;
  console.log(`prices: ${ok}/${BENCH.length} refreshed`, JSON.stringify(src));
  if (!ok) { console.log('prices: no source reachable, keeping previous file'); return; }
  await writeFile('data/prices.json', JSON.stringify({ updated: ymd(new Date()), sources: src, note: 'tiingo = dividend-adjusted; cnbc/stooq = price-only closes; TR:* = total-return index', tickers: BENCH, proxies: { SPY: 'TR:SP500', VOO: 'TR:SP500', IVV: 'TR:SP500' }, prices: out }) + '\n');
}

async function earnings() {
  const old = await readJson('data/earnings.json', { events: [] }), ev = new Map(), start = Date.now() - 7 * 864e5;
  let okDays = 0;
  if (FINNHUB) for (let w = 0; w < 14; w++) {
    const a = ymd(new Date(start + w * 7 * 864e5)), b = ymd(new Date(start + (w * 7 + 6) * 864e5));
    const r = await get(`https://finnhub.io/api/v1/calendar/earnings?from=${a}&to=${b}&token=${FINNHUB}`, 'finnhub');
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (j?.earningsCalendar) okDays += 5;
    for (const x of j?.earningsCalendar || []) {
      const t = String(x.symbol || '').toUpperCase(); if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) || !x.date) continue;
      ev.set(t + x.date, { ticker: t, date: x.date, time: x.hour === 'bmo' ? 'BMO' : x.hour === 'amc' ? 'AMC' : '' });
    }
    console.log('finnhub', a, j?.earningsCalendar ? j.earningsCalendar.length : 'no data');
    await sleep(1200);
  }
  for (let d = 0; d <= 97 && !FINNHUB; d++) {
    const day = new Date(start + d * 864e5), wd = day.getUTCDay(); if (wd === 0 || wd === 6) continue;
    const r = await get(`https://api.nasdaq.com/api/calendar/earnings?date=${ymd(day)}`, 'nasdaq');
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (j?.data !== undefined) okDays++;
    if (d % 10 === 0) console.log('earnings', ymd(day), r ? r.status : 'no response', (j?.data?.rows || []).length);
    for (const row of j?.data?.rows || []) {
      const t = String(row.symbol || '').trim().toUpperCase(); if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) continue;
      const time = /pre/i.test(row.time || '') ? 'BMO' : /after/i.test(row.time || '') ? 'AMC' : '';
      ev.set(t + ymd(day), { ticker: t, date: ymd(day), time });
    }
    await sleep(300);
  }
  console.log(`earnings: ${ev.size} events from ${okDays} trading days`);
  if (okDays < 20) {
    // Source unavailable: keep what we had (still-future events only) rather than wiping the calendar.
    const keep = (old.events || []).filter(e => e.date >= ymd(new Date(start)));
    if (!keep.length) return;
    await writeFile('data/earnings.json', JSON.stringify({ updated: old.updated, events: keep }) + '\n'); return;
  }
  const events = [...ev.values()].sort((a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker));
  await writeFile('data/earnings.json', JSON.stringify({ updated: ymd(new Date()), source: 'whole-market calendar', events }) + '\n');
}

// ---- whole-market latest closes (every US-listed stock/ETF) -> data/quotes.json ----
// The universe is the exchanges' full symbol directory, never anyone's holdings.
async function universe() {
  const syms = new Set(), ok = /^[A-Z]{1,5}(\.[A-Z])?$/;
  for (const [u, col, testCol] of [['https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt', 0, 3], ['https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt', 0, 6]]) {
    const r = await get(u, 'nasdaqtrader'); if (!r || !r.ok) continue;
    for (const line of (await r.text()).split('\n').slice(1)) { const c = line.split('|'); if (c.length < 7 || c[testCol] === 'Y') continue; const t = c[col].trim(); if (ok.test(t)) syms.add(t); }
  }
  console.log('universe: exchange directories', syms.size);
  if (syms.size < 1000) {   // fallback: index constituent lists published on GitHub
    for (const u of ['https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv']) {
      const r = await get(u, 'github'); if (!r || !r.ok) continue;
      for (const line of (await r.text()).split('\n').slice(1)) { const t = line.split(',')[0].trim().replace('-', '.'); if (ok.test(t)) syms.add(t); }
    }
    BENCH.forEach(t => syms.add(t));
    console.log('universe: with fallback lists', syms.size);
  }
  return [...syms].sort();
}
async function quotes() {
  const list = await universe(); if (!list.length) { console.log('quotes: no universe, keeping previous file'); return; }
  const out = {}; let asOf = '', okReq = 0, badReq = 0;
  for (let i = 0; i < list.length; i += 40) {
    const batch = list.slice(i, i + 40);
    const r = await get(`https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(batch.join('|'))}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=0&output=json`, 'cnbcq');
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    let qs = j?.FormattedQuoteResult?.FormattedQuote; if (qs && !Array.isArray(qs)) qs = [qs];
    if (!qs) { badReq++; if (badReq > 20 && !okReq) break; continue; }
    okReq++;
    for (const q of qs) {
      const t = String(q.symbol || '').toUpperCase(), px = parseFloat(String(q.last || '').replace(/,/g, ''));
      if (!t || !isFinite(px) || px <= 0) continue;
      out[t] = +px.toFixed(4);
      const d = String(q.last_time || '').slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > asOf) asOf = d;
    }
    if (i % 2000 === 0) console.log('quotes', i, '/', list.length, Object.keys(out).length);
    await sleep(150);
  }
  console.log(`quotes: ${Object.keys(out).length} prices from ${okReq} requests (${badReq} failed), as of ${asOf}`);
  if (Object.keys(out).length < 400) { console.log('quotes: too few, keeping previous file'); return; }
  await writeFile('data/quotes.json', JSON.stringify({ updated: ymd(new Date()), asOf: asOf || ymd(new Date()), source: 'whole US market (exchange symbol directories)', closes: out }) + '\n');
}

const which = process.argv[2] || 'all';
if (which === 'quotes') { await quotes(); process.exit(0); }
if (which !== 'earnings') await prices();
if (which !== 'prices') await earnings();
