'use strict';
/* =====================================================================
   FUND TERMINAL — a portfolio manager's companion
   All data lives on-device (IndexedDB). Backup with DATA > BACKUP.
   ===================================================================== */

// ---------- utilities ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ymd(new Date());
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const addDays = (d, n) => ymd(new Date(Date.parse(d + 'T12:00:00') + n * 864e5));
const num = v => { const x = parseFloat(String(v ?? '').replace(/[$,%\s]/g, '')); return isFinite(x) ? x : null; };
const fmt$ = (v, dp = 0) => v == null || !isFinite(v) ? '—' : (v < 0 ? '-' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtN = (v, dp = 2) => v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const pct = (v, dp = 2) => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + (v * 100).toFixed(dp) + '%';
const bps = v => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + Math.round(v * 1e4);
const cls = v => v == null || !isFinite(v) || Math.abs(v) < 1e-12 ? '' : v > 0 ? 'up' : 'dn';
const conv = n => n ? '■'.repeat(n) + '□'.repeat(5 - n) : '—';
const SHORT = { INTACT: 'INTACT', STRENGTHENED: 'STRONG', WEAKENED: 'WEAK', BROKEN: 'BROKEN' };
const ACT_CODE = { INITIATE: 'I', ADD: 'A', TRIM: 'T', EXIT: 'X' };
const FUNCS = ['HELP', 'CASH', 'WATCH', 'OPIN', 'MODEL', 'MODELS', 'PORT', 'POS', 'NEW', 'EDIT', 'THES', 'RVW', 'JRNL', 'EVTS', 'EARN', 'PERF', 'DECS', 'WHY', 'BMK', 'CNST', 'DATA', 'BACK', 'NAME', 'DEMO', 'STAT', 'LOCK', 'QUICK', 'TRIAGE', 'SYNC', 'CAT', 'CATS'];

// ---------- storage ----------
const DB = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('fund-terminal', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { this._db = r.result; res(r.result); };
      r.onerror = () => rej(r.error);
    });
  },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  async del(k) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); },
  async set(k, v) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); },
};

const emptyState = () => ({
  schema: 1,
  fund: { name: 'MY FUND', inception: today() },
  positions: {},          // TICKER -> {ticker,name,sector,status:WATCH|ACTIVE|CLOSED,created}
  theses: [],             // append-only versions {id,ticker,version,date,reason,thesis,variant,catalysts,risks,kill,target,horizon,conviction,targetWeight}
  reviews: [],            // {id,ticker,date,verdict,note}
  journal: [],            // {id,date,title,body,tickers:[]}
  catalysts: [],          // {id,ticker,title,detail,expected,precision:DAY|MONTH|QUARTER,status:PENDING|HIT|MISSED|DROPPED,slips,created,resolved,outcome,history:[]}
  events: [],             // {id,ticker,date,time,type:'EARN',source,pre:{expect,change},post:{what,action,impact}}
  statements: [],         // see STATEMENT_FORMAT.md
  rationales: {},         // txnId -> {text,date}
  benchmarks: [{ id: 'SPX', name: 'S&P 500', mix: [{ ticker: 'SPY', weight: 1 }] }],
  primaryBench: 'SPX',
  benchPrices: {},        // TICKER -> {date: close}
  prices: {},             // TICKER -> {date: close}  (any ticker; feeds decision scoring after exits)
  lastBackup: null,
  deleted: { statements: {} },
  opinions: [],           // dated opinions on ideas/positions: {id,ticker,date,stance,conviction,text,price,priceDate}
  models: [],             // extracted .xlsx model versions: {id,ticker,version,date,file,note,sheets,main,keys,targets}
  modelPrefs: {},         // ticker -> {sheet, rows[]} chosen for charts   // tombstones so a deleted statement isn't merged back in by sync
  meta: {},               // {updated, device} — last local change, used when resolving sync conflicts
});
let S = emptyState();

// ---------- encryption at rest (optional passphrase) ----------
// AES-256-GCM, key derived with PBKDF2-SHA256. The key lives only in memory while unlocked.
const te = new TextEncoder(), td = new TextDecoder();
function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const Vault = {
  ITER: 600000, key: null, salt: null, iter: 600000,
  async derive(pass, salt, iter) {
    const base = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  },
  async seal(text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, te.encode(text));
    return { fundTerminalVault: 1, kdf: 'PBKDF2-SHA256', iter: this.iter, salt: b64(this.salt), iv: b64(iv), ct: b64(ct) };
  },
  async open(rec, pass) {
    const salt = unb64(rec.salt), key = await this.derive(pass, salt, rec.iter);
    let pt;
    try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, key, unb64(rec.ct)); }
    catch (e) { throw new Error('WRONG PASSPHRASE'); }
    return { obj: JSON.parse(td.decode(pt)), key, salt, iter: rec.iter };
  },
  async openWithKey(rec) {
    if (!this.key || rec.salt !== b64(this.salt)) throw new Error('KEY MISMATCH');
    try { return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, this.key, unb64(rec.ct)))); }
    catch (e) { throw new Error('WRONG KEY'); }
  },
  adopt(r) { this.key = r.key; this.salt = r.salt; this.iter = r.iter; },
};
let LOCKED = false;

// Saves are serialized so a slow encrypt can never overwrite newer data with older data.
// Write the new copy first, then remove the old one, so a crash never leaves you with neither.
let saveChain = Promise.resolve();
function save(opts = {}) {
  if (!opts.quiet) S.meta = { updated: new Date().toISOString(), device: Sync.conf?.device || '' };
  const snap = JSON.stringify(S), key = Vault.key;
  saveChain = saveChain.then(async () => {
    if (key) { await DB.set('vault', await Vault.seal(snap)); await DB.del('state'); }
    else { await DB.set('state', snap); await DB.del('vault'); }
    if (!opts.quiet) Sync.touched();
  }).catch(e => status('SAVE FAILED: ' + e.message, true));
  return saveChain;
}

// ---------- encrypted sync via a PRIVATE GitHub repository ----------
// The file uploaded is the same AES-256-GCM vault stored on the device: GitHub only ever sees ciphertext.
// Writes use GitHub's compare-and-swap (sha), so one device can never silently overwrite another's changes.
const isEmptyState = x => !Object.keys(x.positions || {}).length && !(x.statements || []).length && !(x.journal || []).length && !(x.theses || []).length;
function mergeStates(L, R) {
  const M = JSON.parse(JSON.stringify(L));
  const union = (a = [], b = [], key = 'id') => { const m = new Map(a.map(x => [x[key], x])); for (const x of b) if (!m.has(x[key])) m.set(x[key], x); return [...m.values()]; };
  for (const k of ['theses', 'reviews', 'journal', 'events', 'benchmarks', 'catalysts', 'opinions', 'models']) M[k] = union(L[k], R[k]);
  M.modelPrefs = { ...(R.modelPrefs || {}), ...(L.modelPrefs || {}) };
  const tomb = { ...((R.deleted || {}).statements || {}) };
  for (const [k, v] of Object.entries((L.deleted || {}).statements || {})) if (!tomb[k] || v > tomb[k]) tomb[k] = v;
  M.deleted = { ...(M.deleted || {}), statements: tomb };
  // per period, the most recently imported copy wins; a deletion newer than the import removes it
  const st = new Map();
  for (const x of [...(R.statements || []), ...(L.statements || [])]) { const o = st.get(x.periodEnd); if (!o || (x.importedAt || '') >= (o.importedAt || '')) st.set(x.periodEnd, x); }
  M.statements = [...st.values()].filter(x => !tomb[x.periodEnd] || (x.importedAt || '') > tomb[x.periodEnd]);
  M.positions = { ...(R.positions || {}), ...(L.positions || {}) };
  M.rationales = { ...(R.rationales || {}), ...(L.rationales || {}) };
  for (const k of ['benchPrices', 'prices']) { M[k] = {}; for (const src of [R[k] || {}, L[k] || {}]) for (const [t, ser] of Object.entries(src)) M[k][t] = { ...(M[k][t] || {}), ...ser }; }
  const byT = {}; for (const v of M.theses) (byT[v.ticker] ||= []).push(v);
  for (const vs of Object.values(byT)) vs.sort((a, b) => a.date.localeCompare(b.date) || a.version - b.version || a.id.localeCompare(b.id)).forEach((v, i) => v.version = i + 1);
  if ((R.lastBackup || '') > (M.lastBackup || '')) M.lastBackup = R.lastBackup;
  return M;
}
function formsDirty() {
  const a = document.activeElement; if (a && a.closest && a.closest('#main') && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return true;
  return [...document.querySelectorAll('#main input, #main textarea, #main select')].some(el => el.type === 'file' ? false
    : el.tagName === 'SELECT' ? [...el.options].some(o => o.selected !== o.defaultSelected)
    : el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue);
}
const Sync = {
  API: 'https://api.github.com', DEBOUNCE: 20000,
  conf: null, state: 'OFF', detail: '', busy: false, again: false, timer: null, localRev: 0, pass: null, pending: null, lastOk: null,
  confChain: Promise.resolve(),
  set(st, detail = '') { this.state = st; this.detail = detail; paintSync(); },
  async load() {
    this.conf = null; const rec = await DB.get('sync');
    if (rec && Vault.key) { try { this.conf = await Vault.openWithKey(rec); this.set(this.conf.dirty ? 'PENDING' : 'OK'); } catch (e) { this.set('ERROR', 'SYNC SETTINGS UNREADABLE — RECONNECT IN SYNC'); } }
    else this.set('OFF');
  },
  saveConf() {
    const c = this.conf && JSON.stringify(this.conf);
    this.confChain = this.confChain.then(async () => { if (!c) return DB.del('sync'); if (Vault.key) await DB.set('sync', await Vault.seal(c)); });
    return this.confChain;
  },
  async gh(method, path, body, accept = 'application/vnd.github+json') {
    const c = this.conf; let r;
    try {
      r = await fetch(`${this.API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}${path}`, { method, cache: 'no-store',
        headers: { Authorization: 'Bearer ' + c.token, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    } catch (e) { const err = new Error('OFFLINE — WILL RETRY'); err.offline = true; throw err; }
    if (r.status === 401) throw new Error('GITHUB TOKEN REJECTED OR EXPIRED — RECONNECT IN SYNC');
    if (r.status === 403) throw new Error(r.headers.get('x-ratelimit-remaining') === '0' ? 'GITHUB RATE LIMIT — TRY LATER' : 'TOKEN LACKS ACCESS — IT NEEDS CONTENTS: READ AND WRITE ON THIS REPO');
    return r;
  },
  async fetchRemote() {
    const path = '/contents/' + this.conf.path, r = await this.gh('GET', path);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('GITHUB ERROR ' + r.status);
    const j = await r.json();
    let text = j.content ? td.decode(unb64(j.content.replace(/\s/g, ''))) : '';
    if (!text) { const r2 = await this.gh('GET', path, null, 'application/vnd.github.raw+json'); if (!r2.ok) throw new Error('GITHUB ERROR ' + r2.status); text = await r2.text(); }
    return { sha: j.sha, rec: JSON.parse(text) };
  },
  async openRemote(rec) {
    if (rec.salt === b64(Vault.salt)) return Vault.openWithKey(rec);
    // the passphrase was set or changed on another device: need it once to adopt the shared key
    if (!this.pass) { this.set('PASSPHRASE', 'ENTER THE PASSPHRASE USED ON YOUR OTHER DEVICE'); return null; }
    const r = await Vault.open(rec, this.pass);
    Vault.adopt(r); await save({ quiet: true }); await this.saveConf();   // re-encrypt this device under the shared key
    return r.obj;
  },
  async push(sha) {
    const rev = this.localRev;
    const rec = await Vault.seal(JSON.stringify(S));
    const body = { message: 'sync ' + new Date().toISOString(), content: b64(te.encode(JSON.stringify(rec))) };
    if (sha) body.sha = sha;
    const r = await this.gh('PUT', '/contents/' + this.conf.path, body);
    if (r.status === 409 || r.status === 422) return false;   // someone else wrote first
    if (!r.ok) throw new Error('GITHUB ERROR ' + r.status);
    const j = await r.json();
    this.conf.lastSha = j.content.sha;
    if (this.localRev === rev) this.conf.dirty = false;
    await this.saveConf(); this.lastOk = new Date(); this.set(this.conf.dirty ? 'PENDING' : 'OK');
    if (this.conf.dirty) this.schedule();
    return true;
  },
  async sync() {
    if (!this.conf || !Vault.key || LOCKED) return;
    if (this.busy) { this.again = true; return; }
    this.busy = true; clearTimeout(this.timer); this.set('SYNCING');
    try {
      for (let i = 0; i < 3; i++) {
        const remote = await this.fetchRemote();
        if (!remote) { if (await this.push(null)) return; continue; }
        if (remote.sha === this.conf.lastSha) {
          if (!this.conf.dirty) { this.lastOk = new Date(); return this.set('OK'); }
          if (await this.push(remote.sha)) return; continue;
        }
        const R = await this.openRemote(remote.rec); if (!R) return;
        if (this.conf.dirty || (!this.conf.lastSha && !isEmptyState(S))) { this.pending = { sha: remote.sha, R }; return this.set('CONFLICT', 'BOTH DEVICES HAVE CHANGES — OPEN SYNC'); }
        return await this.apply(R, remote.sha);
      }
      this.set('ERROR', 'COULD NOT SETTLE WITH THE CLOUD COPY — TRY SYNC NOW');
    } catch (e) { this.set(e.offline ? 'OFFLINE' : 'ERROR', e.message); }
    finally { this.busy = false; if (this.again) { this.again = false; this.schedule(1000); } }
  },
  async apply(R, sha) {
    S = Object.assign(emptyState(), R); migrate();
    this.conf.lastSha = sha; this.conf.dirty = false; this.pending = null;
    await save({ quiet: true }); await this.saveConf();
    this.lastOk = new Date(); this.set('OK'); paintHeader();
    if (!formsDirty()) refresh(); else status('UPDATED FROM YOUR OTHER DEVICE — REOPEN THIS SCREEN TO SEE IT');
  },
  async resolve(how) {
    const p = this.pending; if (!p || this.busy) return;
    if (how === 'REMOTE') return this.apply(p.R, p.sha);
    if (how === 'MERGE') { S = mergeStates(S, p.R); migrate(); }
    this.pending = null; this.conf.dirty = true; this.localRev++;
    await save({ quiet: true });
    this.busy = true;
    let ok = false;
    try { ok = await this.push(p.sha); } catch (e) { this.set(e.offline ? 'OFFLINE' : 'ERROR', e.message); }
    finally { this.busy = false; }
    if (!ok && this.state !== 'OFFLINE' && this.state !== 'ERROR') return this.sync();
  },
  touched() { this.localRev++; if (!this.conf) return; this.conf.dirty = true; this.saveConf(); if (!this.pending) this.set('PENDING'); this.schedule(); },
  schedule(ms = this.DEBOUNCE) { if (!this.conf) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.sync(), ms); },
  async flush() { if (this.conf?.dirty && !this.busy && !this.pending) await Promise.race([this.sync(), new Promise(r => setTimeout(r, 6000))]); },
  async connect(o) {
    const m = (o.repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/$/, '').split('/');
    if (m.length !== 2 || !m[0] || !m[1]) throw new Error('REPOSITORY MUST LOOK LIKE yourname/fund-terminal-data');
    if (!(o.token || '').trim()) throw new Error('PASTE YOUR GITHUB TOKEN');
    await Vault.open(await DB.get('vault'), o.pass);   // confirms the passphrase before anything else
    this.conf = { owner: m[0], repo: m[1], token: o.token.trim(), path: 'vault.json', device: (o.device || 'DEVICE').toUpperCase().slice(0, 20), lastSha: null, dirty: false };
    try {
      const r = await this.gh('GET', '');
      if (!r.ok) throw new Error(r.status === 404 ? 'REPOSITORY NOT FOUND, OR THE TOKEN CANNOT SEE IT' : 'GITHUB ERROR ' + r.status);
      const j = await r.json();
      if (!j.private) throw new Error('REFUSED: THAT REPOSITORY IS PUBLIC. SYNC ONLY WORKS WITH A PRIVATE REPOSITORY.');
    } catch (e) { this.conf = null; this.set('OFF'); throw e; }
    await this.saveConf();
    this.pass = o.pass; try { await this.sync(); } finally { this.pass = null; }
    if (this.state === 'ERROR') throw new Error(this.detail);
  },
  disconnect() { this.conf = null; this.pending = null; clearTimeout(this.timer); this.set('OFF'); return this.saveConf(); },
};
function paintSync() {
  const el = document.getElementById('sync'); if (!el) return;
  const m = { OFF: ['', ''], OK: ['SYNC ✓', 'up'], PENDING: ['SYNC ↑', 'y'], SYNCING: ['SYNC …', 'c'], OFFLINE: ['SYNC OFFLINE', 'muted'],
    ERROR: ['SYNC ERROR', 'dn'], CONFLICT: ['SYNC CONFLICT', 'dn blink'], PASSPHRASE: ['SYNC: PASSPHRASE?', 'dn blink'] }[Sync.state] || ['', ''];
  el.textContent = m[0]; el.className = m[1]; el.title = Sync.detail;
}

// ---------- coverage tiers ----------
// FULL     = full underwriting memo; reviews due every 90 days; every trade needs a reason.
// QUICK    = one-line thesis + conviction; reviews due every 180 days; every trade needs a reason.
// PASSIVE  = ETFs, funds, index exposure; no thesis needed; no flags.
// UNCOVERED= imported from a statement, not classified yet; performance tracked, never flagged.
const TIERS = { FULL: { review: 90, strict: true }, QUICK: { review: 180, strict: true }, PASSIVE: { review: null, strict: false }, UNCOVERED: { review: null, strict: false } };
const tierOf = t => S.positions[t]?.tier || 'UNCOVERED';
const strict = t => TIERS[tierOf(t)].strict;
const reviewDue = t => { const d = TIERS[tierOf(t)].review; if (!d || S.positions[t]?.status === 'CLOSED') return false; const r = lastReview(t), since = r ? r.date : (currentThesis(t)?.date || S.positions[t].created); return days(since, today()) > d; };
const tierBadge = t => { const x = tierOf(t), th = currentThesis(t); return x === 'FULL' ? `<span class="tag">FULL</span>v${th?.version || 0}` : x === 'QUICK' ? '<span class="tag">QUICK</span>' : x === 'PASSIVE' ? '<span class="muted">PASSIVE</span>' : '<span class="muted">—</span>'; };
function migrate() {
  S.deleted ||= {}; S.deleted.statements ||= {};
  S.opinions ||= []; S.models ||= []; S.modelPrefs ||= {};
  for (const m of S.models) { m.sheets = splitFreq(m.sheets); m.targets = (m.targets || []).filter(x => !/\b(except|in (millions|thousands)|growth|margin|multiple|wacc|rate)\b|%/i.test(x.label)); }
  // full benchmark price history now lives in memory (FEEDP), not in saved data — drop old copies
  for (const [t, ser] of Object.entries(S.benchPrices || {})) if (Object.keys(ser).length > 60) delete S.benchPrices[t];
  for (const t of Object.keys(S.positions)) {
    const p = S.positions[t]; if (p.tier) continue;
    const th = S.theses.filter(x => x.ticker === t).pop();
    p.tier = !th ? 'UNCOVERED' : (th.kill || th.variant || th.risks) ? 'FULL' : 'QUICK';
  }
}

// ---------- domain helpers ----------
const tickers = () => Object.keys(S.positions).sort();
const thesesFor = t => S.theses.filter(x => x.ticker === t).sort((a, b) => a.version - b.version);
const currentThesis = t => { const v = thesesFor(t); return v[v.length - 1] || null; };
const reviewsFor = t => S.reviews.filter(x => x.ticker === t).sort((a, b) => b.date.localeCompare(a.date));
const lastReview = t => reviewsFor(t)[0] || null;
const eventsFor = t => S.events.filter(e => e.ticker === t).sort((a, b) => a.date.localeCompare(b.date));
const nextEarn = t => eventsFor(t).find(e => e.date >= today()) || null;
const statementsSorted = () => [...S.statements].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
const latestStatement = () => { const s = statementsSorted(); return s[s.length - 1] || null; };
const primaryBench = () => S.benchmarks.find(b => b.id === S.primaryBench) || S.benchmarks[0];

// Latest price on or before `date`. A price older than `maxStale` days counts as missing,
// so gaps in data show as "—" instead of a fake 0% return.
function priceAt(series, date, maxStale = 10) {
  if (!series) return null;
  let best = null, bd = '';
  for (const d in series) if (d <= date && d > bd) { bd = d; best = series[d]; }
  return best != null && days(bd, date) <= maxStale ? best : null;
}
// every price we know for a ticker: statement marks + price feed + benchmark feed
function markSeries(t) {
  const s = Object.assign({}, FEEDP[t] || {}, S.benchPrices[t] || {}, S.prices[t] || {});
  for (const st of S.statements) for (const h of st.holdings || []) if (h.ticker === t && h.price) s[st.periodEnd] = h.price;
  return s;
}
function latestMark(t) {
  const s = markSeries(t); let bd = '', p = null;
  for (const d in s) if (d > bd) { bd = d; p = s[d]; }
  return p == null ? null : { date: bd, price: p };
}
// When an ETF's own prices are unavailable, an index level stands in (price-only: excludes dividends).
// S&P 500 trackers use the S&P 500 total-return index when the feed has it (dividends included, like the fund's
// own returns); otherwise the ETF's own closes, then a price-only index as a last resort.
const TR_FOR = { SPY: 'TR:SP500', VOO: 'TR:SP500', IVV: 'TR:SP500' }, PX_PROXY = { SPY: 'FRED:SP500', VOO: 'FRED:SP500', IVV: 'FRED:SP500' };
const benchSeries = t => (TR_FOR[t] && bp(TR_FOR[t])) || bp(t) || S.prices[t] || (PX_PROXY[t] && bp(PX_PROXY[t])) || null;
const usesProxy = b => b.mix.some(c => !(TR_FOR[c.ticker] && bp(TR_FOR[c.ticker])) && !bp(c.ticker) && !S.prices[c.ticker] && PX_PROXY[c.ticker] && bp(PX_PROXY[c.ticker]));
const benchIsTR = b => b.mix.every(c => TR_FOR[c.ticker] && bp(TR_FOR[c.ticker]));
function benchReturn(b, start, end) {
  if (!b) return null;
  let r = 0;
  for (const c of b.mix) {
    const s = benchSeries(c.ticker);
    const p0 = priceAt(s, start), p1 = priceAt(s, end);
    if (p0 == null || p1 == null) return null;
    r += c.weight * (p1 / p0 - 1);
  }
  return r;
}

// ---------- PERFORMANCE ENGINE ----------
// One statement = one period. Contribution per position uses Modified Dietz:
//   P&L_i   = MV_end - MV_start - buys + sells + income
//   denom   = NAV_start + Σ(external flow × fraction of period remaining)
//   contrib = P&L_i / denom ;  fund return = (NAV_end - NAV_start - flows) / denom
function analyzePeriod(prev, cur) {
  const h0 = {}, h1 = {};
  for (const h of prev.holdings || []) h0[h.ticker] = h;
  for (const h of cur.holdings || []) h1[h.ticker] = h;
  const start = prev.periodEnd, end = cur.periodEnd;
  const len = Math.max(1, days(start, end));
  const txns = [...(cur.transactions || [])].sort((a, b) => a.date.localeCompare(b.date));
  const set = new Set([...Object.keys(h0), ...Object.keys(h1)]);
  txns.forEach(t => t.ticker && ['BUY', 'SELL', 'DIV'].includes(t.type) && set.add(t.ticker));
  const pos = {};
  for (const t of set) pos[t] = { ticker: t, qty0: h0[t]?.qty || 0, px0: h0[t]?.price || 0, qty1: h1[t]?.qty || 0, px1: h1[t]?.price || 0, buys: 0, sells: 0, income: 0, actions: [] };
  const running = {}; for (const t of set) running[t] = pos[t].qty0;
  let flows = 0, wflows = 0; const decisions = [];
  for (const t of txns) {
    const w = Math.min(1, Math.max(0, days(t.date, end) / len));
    if (t.type === 'DEP' || t.type === 'WD') { const f = t.type === 'DEP' ? Math.abs(t.amount) : -Math.abs(t.amount); flows += f; wflows += f * w; continue; }
    const p = t.ticker && pos[t.ticker]; if (!p) continue;
    if (t.type === 'BUY') {
      p.buys += Math.abs(t.amount);
      const action = running[t.ticker] <= 1e-9 ? 'INITIATE' : 'ADD';
      running[t.ticker] += Math.abs(t.qty);
      p.actions.push(action);
      decisions.push({ id: t.id, date: t.date, ticker: t.ticker, action, qty: Math.abs(t.qty), price: t.price ?? Math.abs(t.amount / t.qty), amount: Math.abs(t.amount), periodEnd: end, posAfter: running[t.ticker] });
    } else if (t.type === 'SELL') {
      p.sells += Math.abs(t.amount);
      running[t.ticker] -= Math.abs(t.qty);
      const action = running[t.ticker] <= 1e-9 ? 'EXIT' : 'TRIM';
      p.actions.push(action);
      decisions.push({ id: t.id, date: t.date, ticker: t.ticker, action, qty: Math.abs(t.qty), price: t.price ?? Math.abs(t.amount / t.qty), amount: Math.abs(t.amount), periodEnd: end, posAfter: Math.max(0, running[t.ticker]) });
    } else if (t.type === 'DIV') p.income += t.amount;
  }
  const nav0 = prev.nav, nav1 = cur.nav, denom = nav0 + wflows;
  const rows = Object.values(pos).map(p => {
    const mv0 = p.qty0 * p.px0, mv1 = p.qty1 * p.px1, pnl = mv1 - mv0 - p.buys + p.sells + p.income;
    return { ...p, mv0, mv1, pnl, contrib: denom ? pnl / denom : 0, w0: nav0 ? mv0 / nav0 : 0, w1: nav1 ? mv1 / nav1 : 0 };
  }).sort((a, b) => b.contrib - a.contrib);
  const fundPnl = nav1 - nav0 - flows, posPnl = rows.reduce((s, r) => s + r.pnl, 0);
  const ret = denom ? fundPnl / denom : 0;
  return { start, end, nav0, nav1, flows, ret, fundPnl, rows, other: fundPnl - posPnl, otherContrib: denom ? (fundPnl - posPnl) / denom : 0, decisions, bench: benchReturn(primaryBench(), start, end) };
}
function history() {
  const st = statementsSorted(), out = [];
  for (let i = 0; i < st.length; i++) {
    const prev = i ? st[i - 1] : (st[i].opening ? { nav: st[i].opening.nav, holdings: st[i].opening.holdings || [], periodEnd: st[i].periodStart } : null);
    if (prev) out.push(analyzePeriod(prev, st[i]));
  }
  return out;
}
const chain = rs => { const g = rs.reduce((a, r) => r == null || a == null ? null : a * (1 + r), 1); return g == null ? null : g - 1; };
function scoreDecision(d, asOf) {
  const series = markSeries(d.ticker);
  const at = asOf || latestMark(d.ticker)?.date;
  const pNow = at ? priceAt(series, at) : null;
  if (pNow == null || !d.price || at <= d.date) return { pNow: null };
  const sign = (d.action === 'INITIATE' || d.action === 'ADD') ? 1 : -1;
  const move = pNow / d.price - 1;
  const b = benchReturn(primaryBench(), d.date, at);
  return { pNow, at, move, impact: sign * d.qty * (pNow - d.price), rel: b == null ? null : sign * (move - b), good: sign * move > 0 };
}

// ---------- live data feed (nightly GitHub Action writes data/*.json) ----------
async function pullFeeds() {
  let msg = [];
  try {
    const r = await fetch('data/earnings.json', { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json(); const mine = new Set(tickers()); let n = 0;
      for (const e of j.events || []) {
        if (!mine.has(e.ticker)) continue;
        const ex = S.events.find(x => x.ticker === e.ticker && x.type === 'EARN' && Math.abs(days(x.date, e.date)) <= 20 && x.source === 'feed');
        if (ex) { if (ex.date !== e.date || ex.time !== e.time) { ex.date = e.date; ex.time = e.time; n++; } }
        else if (!S.events.some(x => x.ticker === e.ticker && x.date === e.date)) { S.events.push({ id: uid(), ticker: e.ticker, date: e.date, time: e.time || '', type: 'EARN', source: 'feed', pre: {}, post: {} }); n++; }
      }
      if (n) msg.push(n + ' EARNINGS DATES UPDATED');
    }
  } catch (e) { /* offline or no feed yet */ }
  try {
    const r = await fetch('data/prices.json', { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json();
      const before = Object.keys(FEEDP).length;
      for (const [t, ser] of Object.entries(j.prices || {})) FEEDP[t] = ser;   // in memory only: re-fetched each launch
      feedInfo.prices = j.updated || ''; if (Object.keys(FEEDP).length !== before) feedInfo.changed = true;
    }
  } catch (e) { }
  try {
    // Whole-market closes: keep only tickers this fund has held or traded (filtered here, on the device).
    const r = await fetch('data/quotes.json', { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json(), d = j.asOf, want = new Set([...tickers(), ...S.statements.flatMap(s => (s.transactions || []).map(t => t.ticker).filter(Boolean))]);
      let n = 0;
      for (const t of want) {
        const px = j.closes?.[t] ?? j.closes?.[t.replace('/', '.')];
        if (px == null || !d) continue;
        const ser = S.benchPrices[t] ||= {}; if (ser[d] !== px) { ser[d] = px; n++; }
      }
      feedInfo.quotes = d; if (n) feedInfo.changed = true;
      // "price then" = the latest close at the time (within 5 days before), else the first close after
      const addDays = (ymdStr, n) => ymd(new Date(Date.parse(ymdStr) + n * 864e5));
      let filled = 0;
      for (const t of watchList()) { const p = S.positions[t], px = j.closes?.[t]; if (!p.addedPrice && px && d >= addDays(p.added || p.created, -5)) { p.addedPrice = px; p.addedPriceDate = d; filled++; } }
      for (const o of S.opinions) { const px = j.closes?.[o.ticker]; if (!o.price && px && d >= addDays(o.date, -5)) { o.price = px; o.priceDate = d; filled++; } }
      if (filled) { msg.push(filled + ' IDEA PRICES RECORDED'); }
    }
  } catch (e) { }
  feedInfo.at = Date.now();
  if (msg.length) { await save(); status(msg.join(' · ')); }
  // redraw screens that show benchmark/earnings data once the feed has arrived
  if ((msg.length || feedInfo.changed) && ['PORT', 'PERF', 'BMK', 'CASH', 'EVTS', 'DECS'].includes(current) && !formsDirty() && !LOCKED) go(current, false);
  feedInfo.changed = false;
}
const feedInfo = { at: 0, prices: '', changed: false };
const FEEDP = {};   // benchmark price history from data/prices.json (not saved, not synced)
const bp = t => S.benchPrices[t] || FEEDP[t] ? Object.assign({}, FEEDP[t] || {}, S.benchPrices[t] || {}) : null;
// returning to the app after an hour re-checks the nightly feed
document.addEventListener('visibilitychange', () => { if (!document.hidden && !LOCKED && Date.now() - feedInfo.at > 36e5) pullFeeds().then(paintHeader); });

// ---------- router ----------
const hist = [];
let current = 'PORT';
function status(m, err) { const el = $('#status'); el.textContent = m || ''; el.className = err ? 'err' : ''; }
function go(raw, push = true) {
  raw = String(raw || '').trim().replace(/^\/+\s*/, '');
  hideSuggest();
  if (LOCKED) return status('LOCKED — ENTER PASSPHRASE', true);
  const parts = String(raw || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return;
  if (parts[0] === 'BACK') { hist.pop(); const p = hist.pop(); return go(p || 'PORT'); }
  let fn, tk, args;
  if (FUNCS.includes(parts[0])) { fn = parts[0]; tk = parts[1]; args = parts.slice(1); }
  else if (parts[1] && FUNCS.includes(parts[1])) { tk = parts[0]; fn = parts[1]; args = [parts[0], ...parts.slice(2)]; }
  else { tk = parts[0]; fn = 'POS'; args = [tk]; }
  const screen = SCREENS[fn];
  if (!screen) return status('UNKNOWN FUNCTION: ' + fn, true);
  const key = [fn, ...args].join(' ');
  try {
    const html = screen(args, String(raw).trim());
    if (html === false) return;
    $('#main').innerHTML = html;
    $('#main').scrollTop = 0;
    current = key;
    if (push && hist[hist.length - 1] !== key) hist.push(key);
    if (hist.length > 60) hist.shift();
    $('#cmd').value = ''; $('#cmd').blur();
    status('');
    const first = $('#main [autofocus]'); if (first && !('ontouchstart' in window)) first.focus();
  } catch (e) { console.error(e); status('ERROR: ' + e.message, true); }
}
const refresh = () => go(current, false);
const need = t => { if (!t) throw new Error('TICKER REQUIRED, E.G. "AAPL POS"'); if (!S.positions[t]) throw new Error(t + ' NOT FOUND — CREATE WITH "NEW ' + t + '"'); return t; };

// ---------- screens ----------
const SCREENS = {};
const bar = (l, r = '') => `<div class="bar"><span>${l}</span><span class="r">${r}</span></div>`;
const stat = (k, v, c = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div></div>`;
const btn = (label, cmd, color = 'yel') => `<button class="key sm ${color}" type="button" data-cmd="${esc(cmd)}">${label}</button>`;
const act = a => `<span class="act ${ACT_CODE[a]}" title="${a}">${ACT_CODE[a]}</span>`;

SCREENS.HELP = () => `
<div class="title"><h1>HELP &lt;GO&gt;</h1><span class="sub">TYPE A COMMAND, OR "TICKER FUNCTION" (E.G. NVDA THES)</span></div>
<pre class="help">${esc(`FUND
  PORT                 Fund overview: positions, conviction, weights, reviews
  PERF                 Returns vs benchmark + contribution by position, every statement
  CASH                 Cash flow by statement, dividend yield and income by holding
  WATCH                Watch list: ideas, buy-below levels, dated opinions scored vs the benchmark
  TICKER OPIN          Log a dated opinion (price is recorded, later scored right/wrong)
  TICKER MODEL         Upload an .xlsx model (each upload = new version), charts + estimate revisions
  MODELS               Every model, price target and upside
  PERF 2026-11-30      Detail for one statement period
  DECS                 Decision ledger: every INITIATE / ADD / TRIM / EXIT, scored to date
  CNST                 Consistency scorecard
  BMK                  Benchmarks, incl. custom mixes (e.g. 60% SPY / 40% AGG)

POSITIONS
  QUICK XYZ            The lazy option: one-line thesis + conviction (or mark PASSIVE)
  TRIAGE               Classify all unclassified positions on one screen
  NEW XYZ              Full underwriting memo (or watchlist idea)
  XYZ                  Position page  (same as XYZ POS)
  XYZ EDIT             Revise thesis -> creates a new, permanent version
  XYZ THES             Thesis history with changes highlighted
  XYZ RVW              Thesis review: INTACT / STRENGTHENED / WEAKENED / BROKEN

NOTES & CALENDAR
  CATS                 Catalyst tracker: overdue, upcoming, hit rate, slips
  XYZ CAT              Dated catalyst checklist for one position
  JRNL                 Strategy journal
  EVTS                 Calendar: earnings + catalysts     EVTS 2027-01  jumps to a month
  XYZ EARN             Earnings prep (before) and debrief (after)
  WHY <id>             Write the rationale for a trade

DATA
  DATA                 Import statements, backup / restore, settings
  LOCK                 Passphrase encryption, auto-lock      LOCK NOW  locks immediately
  SYNC                 Encrypted sync between iPad and computer   SYNC NOW  syncs immediately
  NAME MY CAPITAL      Rename the fund
  DEMO                 Load sample data (only when empty)

KEYS: press / anywhere (or tap the / key) to start a command · suggestions appear as you type
      ↑↓ choose · TAB completes · ENTER runs · ESC closes · BACK (red) returns · tap any cyan text or row to open it`)}</pre>`;

// ---------- INCOME & CASH FLOW ----------
// Trailing-12-month dividends per share for each current holding.
//  1) 'dps' supplied with the statement (computed by Claude from a full year of activity) → TTM
//  2) otherwise: dividends seen in loaded statements ÷ shares held, annualized if < ~10 months of history → EST
function incomeModel() {
  const ls = latestStatement(); if (!ls) return null;
  const H = history(), win = H.filter(p => days(p.end, ls.periodEnd) < 365);
  const span = win.length ? days(win[0].start, ls.periodEnd) : 0;
  const rows = ls.holdings.map(h => {
    let dps = null, basis = '';
    if (h.dpsBasis === 'NO DATA') { basis = ''; }
    else if (h.dps != null) { dps = h.dps; basis = h.dpsBasis === 'EST' ? 'EST' : 'TTM'; }
    else if (win.length) {
      let ps = 0, seen = false;
      for (const p of win) { const r = p.rows.find(x => x.ticker === h.ticker); if (!r) continue; seen = true; const q = r.qty0 || r.qty1; if (r.income && q) ps += r.income / q; }
      if (seen) { dps = span >= 300 ? ps : ps * 365 / Math.max(span, 1); basis = span >= 300 ? 'TTM' : 'EST'; }
    }
    const mv = h.qty * h.price;
    return { ticker: h.ticker, type: h.type, qty: h.qty, price: h.price, mv, dps, basis, yld: dps != null && h.price ? dps / h.price : null, income: dps != null ? dps * h.qty : null };
  }).sort((a, b) => (b.income || 0) - (a.income || 0));
  const income = rows.reduce((a, r) => a + (r.income || 0), 0), invested = rows.reduce((a, r) => a + r.mv, 0);
  const received = H.reduce((a, p) => a + p.rows.reduce((x, r) => x + (r.income || 0), 0), 0);
  return { asOf: ls.periodEnd, rows, income, yld: ls.nav ? income / ls.nav : null, yldInvested: invested ? income / invested : null,
    payers: rows.filter(r => r.dps > 0).length, est: rows.some(r => r.basis === 'EST'), received, since: H[0]?.start };
}
function cashFlows() {
  const st = statementsSorted();
  return st.map((s, i) => {
    const f = { end: s.periodEnd, start: i ? st[i - 1].periodEnd : s.periodStart, open: i ? st[i - 1].cash : null, close: s.cash, dep: 0, wd: 0, div: 0, int: 0, fee: 0, buy: 0, sell: 0 };
    for (const t of s.transactions || []) {
      const a = Math.abs(t.amount || 0);
      if (t.type === 'DEP') f.dep += a; else if (t.type === 'WD') f.wd += a; else if (t.type === 'DIV') f.div += t.amount || 0;
      else if (t.type === 'INT') f.int += t.amount || 0; else if (t.type === 'FEE') f.fee -= a; else if (t.type === 'BUY') f.buy -= a; else if (t.type === 'SELL') f.sell += a;
    }
    f.net = f.dep - f.wd + f.div + f.int + f.fee + f.buy + f.sell;
    f.other = f.open == null ? null : f.close - f.open - f.net;
    f.baseline = !i;
    return f;
  });
}

SCREENS.PORT = () => {
  const ls = latestStatement(), H = history(), lastP = H[H.length - 1];
  const held = {}; (ls?.holdings || []).forEach(h => held[h.ticker] = h);
  const cum = {}; H.forEach(p => p.rows.forEach(r => cum[r.ticker] = (cum[r.ticker] || 0) + r.contrib));
  const ytdStart = new Date().getFullYear() + '-01-01';
  const ytd = chain(H.filter(p => p.end >= ytdStart).map(p => p.ret));
  const ytdB = chain(H.filter(p => p.end >= ytdStart).map(p => p.bench));
  const order = { ACTIVE: 0, WATCH: 1, CLOSED: 2 };
  const ts = tickers().filter(t => S.positions[t].status !== 'WATCH').sort((a, b) => (order[S.positions[a].status] - order[S.positions[b].status]) || (((held[b]?.qty || 0) * (held[b]?.price || 0)) - ((held[a]?.qty || 0) * (held[a]?.price || 0))) || a.localeCompare(b));
  const IM = incomeModel();
  const rows = ts.map(t => {
    const p = S.positions[t], th = currentThesis(t), rv = lastReview(t), ne = nextEarn(t), h = held[t];
    const aw = h && ls.nav ? (h.qty * h.price) / ls.nav : null;
    const inc = IM?.rows.find(r => r.ticker === t);
    const stale = !rv || days(rv.date, today()) > 90;
    return `<tr data-cmd="${t} POS">
      <td class="y">${t}${S.catalysts.some(c => c.ticker === t && isOverdue(c)) ? ' <span class="flag" title="CATALYST OVERDUE">!</span>' : ''}</td><td>${esc(p.name || '')}</td><td class="muted">${p.status}</td>
      <td class="conv">${conv(th?.conviction)}</td>
      <td class="n">${th?.targetWeight != null ? th.targetWeight.toFixed(1) + '%' : '—'}</td>
      <td class="n">${aw != null ? (aw * 100).toFixed(1) + '%' : '—'}</td>
      <td class="n ${cls(cum[t])}">${cum[t] != null ? bps(cum[t]) : '—'}</td>
      <td class="n">${inc && inc.yld != null ? (inc.yld * 100).toFixed(2) + '%' : '—'}</td>
      <td>${tierBadge(t)}${strict(t) && !th ? ' <span class="flag">NO THESIS</span>' : ''}</td>
      <td>${rv ? `<span class="verdict ${rv.verdict}">${SHORT[rv.verdict]}</span> <span class="${reviewDue(t) ? 'flag' : 'muted'}">${rv.date}</span>` : reviewDue(t) ? '<span class="flag">DUE</span>' : '<span class="muted">—</span>'}</td>
      <td>${ne ? `<span class="c">${ne.date}</span> <span class="muted">${ne.time || ''}</span>` : '—'}</td></tr>`;
  }).join('');
  return `
<div class="title"><h1>${esc(S.fund.name)}</h1><span class="sub">PORTFOLIO OVERVIEW · PORT &lt;GO&gt;</span></div>
<div class="stats">
  ${stat('NAV' + (ls ? ' @ ' + ls.periodEnd : ''), ls ? fmt$(ls.nav) : '—')}
  ${stat('LAST PERIOD', lastP ? pct(lastP.ret) : '—', cls(lastP?.ret))}
  ${stat('YTD', H.length ? pct(ytd) : '—', cls(ytd))}
  ${stat('YTD ' + esc(primaryBench()?.id || 'BMK'), ytdB != null && H.length ? pct(ytdB) : '—', cls(ytdB))}
  ${(() => { const n = S.catalysts.filter(isOverdue).length, nx = S.catalysts.filter(c => c.status === 'PENDING' && !isOverdue(c)).sort((a, b) => a.expected.localeCompare(b.expected))[0];
    return stat('<span class="link" data-cmd="CATS">CATALYSTS</span>', n ? `<span class="dn link" data-cmd="CATS">${n} OVERDUE</span>` : nx ? `<span class="link" data-cmd="CAT ${nx.id}">${nx.ticker} ${whenLabel(nx)}</span>` : '—'); })()}
  ${stat('ACTIVE / <span class="link" data-cmd="WATCH">WATCH</span>', ts.filter(t => S.positions[t].status === 'ACTIVE').length + ' / ' + watchList().length)}
  ${stat('CASH', ls ? fmt$(ls.cash) : '—')}
  ${(() => { const I = incomeModel(); return I ? stat('<span class="link" data-cmd="CASH">DIV YIELD' + (I.est ? ' (EST)' : '') + '</span>', `<span class="link" data-cmd="CASH">${pct(I.yld, 2).replace('+', '')}</span>`) + stat('EST. ANNUAL INCOME', fmt$(I.income)) : ''; })()}
</div>
${(() => { const F = cashFlows().filter(f => !f.baseline); if (!F.length) return '';
  const T = k => F.reduce((a, f) => a + f[k], 0);
  return `${bar('CASH FLOW SINCE ' + F[0].start, btn('DETAIL', 'CASH'))}<div class="stats">${stat('MONEY ADDED', fmt$(T('dep')))}${stat('WITHDRAWN', fmt$(T('wd')))}${stat('DIVIDENDS', fmt$(T('div'), 2), 'up')}${stat('INTEREST', fmt$(T('int'), 2))}${stat('FEES', fmt$(T('fee'), 2), T('fee') < 0 ? 'dn' : '')}${stat('BOUGHT', fmt$(-T('buy')))}${stat('SOLD', fmt$(T('sell')))}</div>`; })()}
${(() => { const u = ts.filter(t => tierOf(t) === 'UNCOVERED' && S.positions[t].status === 'ACTIVE').length; return u ? `<p class="c">${u} POSITION${u > 1 ? 'S' : ''} NOT CLASSIFIED YET — PERFORMANCE IS TRACKED EITHER WAY. <span class="link" data-cmd="TRIAGE">[ TRIAGE IN ONE SCREEN ]</span></p>` : ''; })()}
${watchList().length ? `<p><span class="link" data-cmd="WATCH">${watchList().length} IDEA${watchList().length > 1 ? 'S' : ''} ON THE WATCH LIST →</span></p>` : ''}
${bar('POSITIONS', btn('TRIAGE', 'TRIAGE') + ' ' + btn('+ QUICK', 'QUICK') + ' ' + btn('+ FULL', 'NEW', 'grn'))}
${ts.length ? `<div class="scrollx"><table><tr><th>TKR</th><th>NAME</th><th>STATUS</th><th>CONV</th><th class="n">TGT WT</th><th class="n">ACT WT</th><th class="n">CTR bps</th><th class="n">YIELD</th><th>COVERAGE</th><th>LAST REVIEW</th><th>NEXT EARN</th></tr>${rows}</table></div>`
      : `<p class="muted">NO POSITIONS YET. TYPE <span class="y">NEW TICKER</span> TO UNDERWRITE ONE, OR <span class="link" data-cmd="DEMO">DEMO</span> TO EXPLORE WITH SAMPLE DATA.</p>`}`;
};

const thesisFields = [
  ['thesis', 'THESIS — WHY DO WE OWN IT?', 'textarea'],
  ['variant', 'VARIANT VIEW — WHERE IS THE MARKET WRONG?', 'textarea'],
  ['catalysts', 'CATALYSTS — NARRATIVE (TRACK DATED ITEMS IN THE CATALYST CHECKLIST)', 'textarea'],
  ['risks', 'KEY RISKS', 'textarea'],
  ['kill', 'KILL CRITERIA — WHAT PROVES ME WRONG?', 'textarea'],
];
function thesisForm(t, cur, isNew) {
  const p = S.positions[t] || {};
  return `<form class="f" data-form="thesis" data-ticker="${t}" data-new="${isNew ? 1 : 0}">
  ${isNew ? `<div class="row">
    <div><label>TICKER</label><input name="ticker" value="${esc(t)}" required ${t ? 'readonly' : 'autofocus'}></div>
    <div><label>COMPANY NAME</label><input name="name" value="${esc(p.name || '')}"></div>
    <div><label>SECTOR</label><input name="sector" value="${esc(p.sector || '')}"></div>
    <div><label>STATUS</label><select name="status"><option>ACTIVE</option><option>WATCH</option></select></div>
  </div>` : `<label>REASON FOR CHANGE (REQUIRED — THIS IS WHAT YOU'LL JUDGE YOURSELF ON LATER)</label><input name="reason" required autofocus>`}
  ${thesisFields.map(([k, l]) => `<label>${l}</label><textarea name="${k}">${esc(cur?.[k] || '')}</textarea>`).join('')}
  <div class="row">
    <div><label>PRICE TARGET</label><input name="target" inputmode="decimal" value="${cur?.target ?? ''}"></div>
    <div><label>HORIZON</label><input name="horizon" value="${esc(cur?.horizon || '')}" placeholder="E.G. 18-24 MONTHS"></div>
    <div><label>CONVICTION (1-5)</label><select name="conviction">${[1, 2, 3, 4, 5].map(n => `<option ${cur?.conviction === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div><label>TARGET WEIGHT %</label><input name="targetWeight" inputmode="decimal" value="${cur?.targetWeight ?? ''}"></div>
  </div>
  <div class="btns"><button class="key grn" type="submit">SAVE ${isNew ? 'UNDERWRITING' : 'NEW VERSION'}</button>${btn('CANCEL', 'BACK', 'red')}</div>
</form>`;
}
SCREENS.NEW = ([t]) => {
  if (t && S.positions[t]) { status(t + ' ALREADY EXISTS — USE ' + t + ' EDIT'); return SCREENS.POS([t]); }
  return `<div class="title"><h1>UNDERWRITE ${esc(t || 'NEW POSITION')}</h1><span class="sub">INITIAL MEMO · VERSION 1</span></div>${thesisForm(t || '', null, true)}`;
};
SCREENS.EDIT = ([t]) => { need(t); return `<div class="title"><h1>${t} — REVISE THESIS</h1><span class="sub">CURRENT v${currentThesis(t)?.version || 0} STAYS ON RECORD; THIS CREATES v${(currentThesis(t)?.version || 0) + 1}</span></div>${thesisForm(t, currentThesis(t), false)}`; };

SCREENS.POS = ([t]) => {
  need(t);
  const p = S.positions[t], th = currentThesis(t), rv = reviewsFor(t), ne = nextEarn(t);
  const ls = latestStatement(), h = ls?.holdings.find(x => x.ticker === t);
  const H = history();
  const per = H.map(P => ({ end: P.end, r: P.rows.find(r => r.ticker === t) })).filter(x => x.r);
  const cumC = per.reduce((s, x) => s + x.r.contrib, 0), cumP = per.reduce((s, x) => s + x.r.pnl, 0);
  const decs = H.flatMap(P => P.decisions).filter(d => d.ticker === t).reverse();
  const lm = latestMark(t);
  const up = th?.target && lm ? th.target / lm.price - 1 : null;
  return `
<div class="title"><h1>${t}</h1><span class="w">${esc(p.name || '')}</span><span class="sub">${esc(p.sector || '')} · ${p.status}</span>
  <span style="margin-left:auto" class="btns">${btn('EDIT THESIS', t + ' EDIT')}${btn('REVIEW', t + ' RVW')}${btn('HISTORY', t + ' THES')}${btn('EARNINGS', t + ' EARN')}${btn('OPINION', t + ' OPIN')}${btn('MODEL', t + ' MODEL')}${btn('STATUS', t + ' STAT')}</span></div>
<div class="grid2"><div>
  ${bar('INVESTMENT MEMO · ' + tierOf(t), th ? 'v' + th.version + ' · ' + th.date : '')}
  ${tierOf(t) === 'UNCOVERED' && !th ? `<p class="c">NOT UNDERWRITTEN — PERFORMANCE, CONTRIBUTION AND DECISIONS ARE STILL TRACKED BELOW.</p><div class="btns">${btn('QUICK NOTE (20 SEC)', 'QUICK ' + t, 'grn')}${btn('FULL UNDERWRITE', t + ' EDIT')}${btn('MARK PASSIVE / ETF', 'QUICK ' + t + ' PASSIVE')}</div>`
    : tierOf(t) === 'PASSIVE' && !th?.thesis ? `<p class="muted">PASSIVE HOLDING — NO THESIS REQUIRED.</p><div class="btns">${btn('ADD A NOTE', 'QUICK ' + t)}</div>`
    : th ? thesisFields.filter(([k]) => tierOf(t) === 'FULL' || th[k]).map(([k, l]) => `<div class="field"><div class="k">${l.split(' — ')[0]}</div><div class="v">${esc(th[k]) || '<span class="muted">—</span>'}</div></div>`).join('') + (tierOf(t) !== 'FULL' ? `<div class="btns">${btn('UPDATE QUICK NOTE', 'QUICK ' + t)}${btn('UPGRADE TO FULL MEMO', t + ' EDIT')}</div>` : '')
    : `<p class="flag">NO THESIS ON FILE.</p><div class="btns">${btn('QUICK NOTE', 'QUICK ' + t, 'grn')}${btn('FULL MEMO', t + ' EDIT')}</div>`}
</div><div>
  ${bar('SNAPSHOT')}
  <div class="kv">
    <span class="k">CONVICTION</span><span class="v conv">${conv(th?.conviction)}</span>
    <span class="k">PRICE TARGET</span><span class="v">${th?.target ? fmt$(th.target, 2) : '—'} ${up != null ? `<span class="${cls(up)}">(${pct(up, 1)} vs last mark)</span>` : ''}</span>
    <span class="k">HORIZON</span><span class="v">${esc(th?.horizon || '—')}</span>
    <span class="k">TARGET / ACTUAL WT</span><span class="v">${th?.targetWeight != null ? th.targetWeight + '%' : '—'} / ${h && ls.nav ? (h.qty * h.price / ls.nav * 100).toFixed(1) + '%' : '—'}</span>
    <span class="k">SHARES · LAST MARK</span><span class="v">${h ? fmtN(h.qty, 0) : '—'} · ${lm ? fmt$(lm.price, 2) + ' <span class="muted">' + lm.date + '</span>' : '—'}</span>
    <span class="k">CUM. CONTRIBUTION</span><span class="v ${cls(cumC)}">${per.length ? bps(cumC) + ' bps · ' + fmt$(cumP) : '—'}</span>
    <span class="k">THESIS VERSIONS</span><span class="v">${thesesFor(t).length}</span>
    <span class="k">NEXT EARNINGS</span><span class="v">${ne ? `<span class="link" data-cmd="${t} EARN">${ne.date} ${ne.time || ''}</span>` : '—'}</span>
  </div>
  ${bar('CATALYST CHECKLIST', btn('+', t + ' CAT', 'grn'))}
  ${catsFor(t).length ? catTable(catsFor(t).slice(0, 8), false) : `<p class="muted">NO DATED CATALYSTS. <span class="link" data-cmd="${t} CAT">ADD ONE</span></p>`}
  ${bar('REVIEWS', btn('+', t + ' RVW', 'grn'))}
  ${rv.length ? rv.slice(0, 6).map(r => `<div class="field"><span class="verdict ${r.verdict}">${r.verdict}</span> <span class="muted">${r.date}</span><div class="v">${esc(r.note)}</div></div>`).join('') : '<p class="muted">NO REVIEWS YET.</p>'}
  ${bar('CONTRIBUTION BY STATEMENT', 'bps OF FUND')}
  ${per.length > 1 ? columnChart(per.map(x => x.end), [{ name: t, values: per.map(x => x.r.contrib) }], { h: 160, w: 470, fmt: bpsTick, tip: v => bps(v) + ' bps', polar: true, cmd: d => 'PERF ' + d }) : ''}
  ${per.length ? `<table><tr><th>PERIOD</th><th class="n">P&L</th><th class="n">bps</th><th>ACTIONS</th></tr>${per.slice().reverse().map(x => `<tr data-cmd="PERF ${x.end}"><td>${x.end}</td><td class="n ${cls(x.r.pnl)}">${fmt$(x.r.pnl)}</td><td class="n ${cls(x.r.contrib)}">${bps(x.r.contrib)}</td><td>${x.r.actions.map(act).join('')}</td></tr>`).join('')}</table>` : '<p class="muted">NO STATEMENT DATA YET.</p>'}
  ${(() => { const m = latestModel(t); if (!m) return ''; const tg = modelTarget(m)?.value, u = tg && lm ? tg / lm.price - 1 : null, { sheet, rows } = modelView(m);
    return bar('MODEL v' + m.version + ' · ' + m.date, btn('OPEN', t + ' MODEL')) + `<div class="stats">${stat('PRICE TARGET', tg ? fmt$(tg, 2) : '—')}${stat('UPSIDE', pct(u, 1), cls(u))}${rows.slice(0, 3).map(r => { const i = sheet.periods.findIndex(p => p.est); return i < 0 ? '' : stat(esc(r.label.slice(0, 18)) + ' ' + esc(sheet.periods[i].label), fmtM(r.values[i], r.label)); }).join('')}</div>`; })()}
  ${bar('OPINIONS', btn('+', t + ' OPIN', 'grn'))}
  ${opinionsFor(t).length ? `<table>${opinionsFor(t).slice().reverse().slice(0, 6).map(o => { const sc = scoreOpinion(o); return `<tr data-cmd="${t} OPIN"><td style="white-space:nowrap">${o.date}<br>${stanceTag(o.stance)}</td><td>${esc(o.text)}<br><span class="muted">${o.price ? 'AT ' + fmt$(o.price, 2) : ''}${sc.rel != null ? ' · VS ' + esc(primaryBench().id) + ' ' : ''}</span>${sc.rel != null ? `<span class="${cls(sc.rel)}">${pct(sc.rel, 1)}</span>` : ''}${sc.right == null ? '' : sc.right ? ' <span class="up">✓</span>' : ' <span class="dn">✗</span>'}</td></tr>`; }).join('')}</table>` : `<p class="muted">NO OPINIONS LOGGED. <span class="link" data-cmd="${t} OPIN">ADD ONE</span></p>`}
  ${bar('DECISIONS')}
  ${decs.length ? decTable(decs, true) : '<p class="muted">NO TRADES RECORDED.</p>'}
</div></div>`;
};

// ---------- catalysts: dated checklist ----------
const CAT_ICON = { PENDING: '☐', HIT: '✓', MISSED: '✗', DROPPED: '–' };
const CAT_CLS = { PENDING: 'w', HIT: 'up', MISSED: 'dn', DROPPED: 'muted' };
const isOverdue = c => c.status === 'PENDING' && c.expected < today();
const catsFor = t => S.catalysts.filter(c => c.ticker === t).sort((a, b) => (a.status === 'PENDING' ? 0 : 1) - (b.status === 'PENDING' ? 0 : 1) || (a.status === 'PENDING' ? a.expected.localeCompare(b.expected) : (b.resolved || '').localeCompare(a.resolved || '')));
// MONTH/QUARTER precision store the LAST day of the period, so nothing is "overdue" until the window has fully passed
function periodEnd(d, precision) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7);
  if (precision === 'MONTH') return ymd(new Date(y, m, 0));
  if (precision === 'QUARTER') return ymd(new Date(y, Math.ceil(m / 3) * 3, 0));
  return d;
}
function whenLabel(c) {
  const d = c.expected;
  if (c.precision === 'QUARTER') return 'Q' + Math.ceil(+d.slice(5, 7) / 3) + ' ' + d.slice(0, 4);
  if (c.precision === 'MONTH') return new Date(d + 'T12:00:00').toLocaleString('en-US', { month: 'short', year: 'numeric' }).toUpperCase();
  return d;
}
function catTable(cs, showT) {
  if (!cs.length) return '<p class="muted">NO CATALYSTS.</p>';
  return `<div class="scrollx"><table><tr><th></th>${showT ? '<th>TKR</th>' : ''}<th>CATALYST</th><th>EXPECTED</th><th>SLIPS</th><th>OUTCOME</th></tr>${cs.map(c => {
    const od = isOverdue(c), dd = Math.round(days(today(), c.expected));
    return `<tr data-cmd="CAT ${c.id}"><td class="${CAT_CLS[c.status]}" style="font-size:16px">${CAT_ICON[c.status]}</td>${showT ? `<td class="y">${c.ticker}</td>` : ''}<td class="${c.status === 'DROPPED' ? 'muted' : ''}">${esc(c.title)}</td>
      <td style="white-space:nowrap">${whenLabel(c)} ${c.status === 'PENDING' ? (od ? '<span class="flag">OVERDUE</span>' : `<span class="muted">${dd}D</span>`) : ''}</td>
      <td>${c.slips ? `<span class="${c.slips > 1 ? 'flag' : 'y'}">↻${c.slips}</span>` : ''}</td>
      <td class="muted">${c.status !== 'PENDING' ? `<span class="${CAT_CLS[c.status]}">${c.status}</span> ${c.resolved || ''} ${esc((c.outcome || '').slice(0, 50))}` : ''}</td></tr>`; }).join('')}</table></div>`;
}
function catForm(t) {
  return `<form class="f" data-form="catadd" data-ticker="${t || ''}">
  <div class="row">${t ? '' : '<div><label>TICKER</label><input name="ticker" required autocapitalize="characters"></div>'}
  <div style="grid-column:span 2"><label>CATALYST — WHAT SHOULD HAPPEN</label><input name="title" required placeholder="E.G. SECOND PLANT CLOSURE COMPLETED"></div>
  <div><label>EXPECTED BY</label><input name="date" type="date" required></div>
  <div><label>PRECISION</label><select name="precision"><option value="DAY">EXACT DAY</option><option value="MONTH">THAT MONTH</option><option value="QUARTER" selected>THAT QUARTER</option></select></div></div>
  <label>WHY IT MATTERS / WHAT IT PROVES (OPTIONAL)</label><input name="detail">
  <div class="btns"><button class="key grn">ADD CATALYST</button></div></form>`;
}
SCREENS.CAT = ([a, sub]) => {
  const c = S.catalysts.find(x => x.id.toUpperCase() === a);
  if (!c) {   // "XYZ CAT" -> that position's checklist
    need(a);
    return `<div class="title"><h1>${a} — CATALYSTS</h1><span class="sub">DATED CHECKLIST · TAP AN ITEM TO MARK HIT / MISSED / DELAYED</span><span style="margin-left:auto">${btn('POSITION', a + ' POS')}</span></div>
    ${catTable(catsFor(a), false)}${bar('ADD CATALYST')}${catForm(a)}`;
  }
  if (sub === 'DELETE') { if (!confirm('DELETE THIS CATALYST AND ITS HISTORY?')) return false; S.catalysts = S.catalysts.filter(x => x !== c); save(); return SCREENS.CAT([c.ticker]); }
  if (sub === 'REOPEN') { c.history.push({ date: today(), action: 'REOPENED', from: c.status }); c.status = 'PENDING'; c.resolved = null; save(); }
  return `<div class="title"><h1>${c.ticker} — ${esc(c.title)}</h1><span class="sub ${CAT_CLS[c.status]}">${CAT_ICON[c.status]} ${c.status} · EXPECTED ${whenLabel(c)}${c.slips ? ' · SLIPPED ' + c.slips + '×' : ''}${isOverdue(c) ? ' · <span class="flag">OVERDUE</span>' : ''}</span></div>
  ${c.detail ? `<div class="field"><div class="k">WHY IT MATTERS</div><div class="v">${esc(c.detail)}</div></div>` : ''}
  ${c.status === 'PENDING' ? `
  ${bar('RESOLVE')}
  <form class="f" data-form="catresolve" data-id="${c.id}"><div class="row">
    <div><label>RESULT</label><select name="status"><option value="HIT">✓ HIT — HAPPENED AS EXPECTED</option><option value="MISSED">✗ MISSED — DIDN'T HAPPEN / WENT AGAINST ME</option><option value="DROPPED">– DROPPED — NO LONGER RELEVANT</option></select></div>
    <div><label>DATE</label><input name="date" type="date" value="${today()}"></div></div>
    <label>WHAT HAPPENED (OPTIONAL)</label><input name="outcome">
    <div class="btns"><button class="key grn">SAVE RESULT</button></div></form>
  ${bar('DELAY — STILL EXPECTED, BUT LATER', 'COUNTS AS A SLIP')}
  <form class="f" data-form="catdelay" data-id="${c.id}"><div class="row">
    <div><label>NEW EXPECTED DATE</label><input name="date" type="date" required></div>
    <div><label>PRECISION</label><select name="precision">${['DAY', 'MONTH', 'QUARTER'].map(x => `<option ${c.precision === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div></div>
    <label>WHY IT SLIPPED</label><input name="reason" required>
    <div class="btns"><button class="key yel">RECORD DELAY</button></div></form>`
  : `<div class="field"><div class="k">OUTCOME (${c.resolved || ''})</div><div class="v">${esc(c.outcome) || '—'}</div></div><div class="btns">${btn('REOPEN', 'CAT ' + c.id + ' REOPEN')}</div>`}
  ${bar('HISTORY')}
  <table>${[{ date: c.created, action: 'ADDED', expected: c.history[0]?.fromExpected || c.originalExpected }, ...c.history].map(h => `<tr><td>${h.date}</td><td class="y">${h.action}</td><td>${h.action === 'DELAYED' ? `${esc(h.fromLabel)} → <span class="y">${esc(h.toLabel)}</span> · ${esc(h.reason || '')}` : h.action === 'ADDED' ? 'EXPECTED ' + esc(c.originalLabel || whenLabel(c)) : esc(h.note || '')}</td></tr>`).join('')}</table>
  <div class="btns">${btn('ALL ' + c.ticker + ' CATALYSTS', c.ticker + ' CAT')}${btn('DELETE', 'CAT ' + c.id + ' DELETE', 'red')}</div>`;
};
SCREENS.CATS = () => {
  const P = S.catalysts.filter(c => c.status === 'PENDING').sort((a, b) => a.expected.localeCompare(b.expected));
  const od = P.filter(isOverdue), up = P.filter(c => !isOverdue(c));
  const res = S.catalysts.filter(c => c.status !== 'PENDING' && c.resolved && days(c.resolved, today()) <= 365).sort((a, b) => b.resolved.localeCompare(a.resolved));
  const hit = S.catalysts.filter(c => c.status === 'HIT').length, miss = S.catalysts.filter(c => c.status === 'MISSED').length;
  const slips = S.catalysts.reduce((s, c) => s + (c.slips || 0), 0);
  return `<div class="title"><h1>CATALYST TRACKER</h1><span class="sub">EVERY DATED EVENT YOUR THESES DEPEND ON</span></div>
  <div class="stats">${stat('PENDING', P.length)}${stat('OVERDUE', od.length, od.length ? 'dn' : 'up')}${stat('HIT RATE', hit + miss ? Math.round(hit / (hit + miss) * 100) + '%' : '—')}${stat('HIT / MISSED', hit + ' / ' + miss)}${stat('TOTAL SLIPS', slips, slips ? 'y' : '')}</div>
  ${od.length ? bar('OVERDUE — RESOLVE OR DELAY') + catTable(od, true) : ''}
  ${bar('UPCOMING')}${catTable(up, true)}
  ${bar('RESOLVED — LAST 12 MONTHS')}${catTable(res, true)}
  ${bar('ADD CATALYST')}${catForm('')}`;
};
SCREENS.QUICK = ([t, mode]) => {
  const p = t && S.positions[t], th = t && currentThesis(t);
  return `<div class="title"><h1>${t ? 'QUICK NOTE — ' + t : 'QUICK ADD'}</h1><span class="sub">THE LAZY VERSION: ONE LINE + CONVICTION. UPGRADE TO A FULL MEMO ANY TIME; HISTORY IS KEPT.</span></div>
  <form class="f" data-form="quick" data-ticker="${t || ''}">
  <div class="row"><div><label>TICKER</label><input name="ticker" value="${esc(t || '')}" ${t ? 'readonly' : 'autofocus required'} autocapitalize="characters"></div>
  <div><label>COVERAGE</label><select name="tier"><option ${mode !== 'PASSIVE' ? 'selected' : ''}>QUICK</option><option ${mode === 'PASSIVE' ? 'selected' : ''}>PASSIVE</option></select></div>
  <div><label>CONVICTION</label><select name="conviction"><option value="">—</option>${[1, 2, 3, 4, 5].map(n => `<option ${th?.conviction === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
  ${p ? '' : '<div><label>STATUS</label><select name="status"><option>ACTIVE</option><option>WATCH</option></select></div>'}</div>
  <label>WHY I OWN IT — ONE LINE ${mode === 'PASSIVE' ? '(OPTIONAL)' : ''}</label><input name="thesis" value="${esc(th?.thesis || '')}" ${t ? 'autofocus' : ''} placeholder="${mode === 'PASSIVE' ? 'E.G. CORE US EQUITY EXPOSURE' : 'E.G. BEST-IN-CLASS COMPOUNDER, BOUGHT ON A 20% PULLBACK'}">
  <label>WHAT WOULD MAKE ME SELL? (OPTIONAL)</label><input name="kill" value="${esc(th?.kill || '')}">
  <div class="btns"><button class="key grn">SAVE</button>${btn('CANCEL', 'BACK', 'red')}</div></form>`;
};
SCREENS.TRIAGE = () => {
  const ls = latestStatement(), held = {}; (ls?.holdings || []).forEach(h => held[h.ticker] = h);
  const ts = tickers().filter(t => S.positions[t].status !== 'CLOSED' && (tierOf(t) === 'UNCOVERED' || (tierOf(t) === 'QUICK' && !currentThesis(t))))
    .sort((a, b) => ((held[b]?.qty || 0) * (held[b]?.price || 0)) - ((held[a]?.qty || 0) * (held[a]?.price || 0)));
  if (!ts.length) return `<div class="title"><h1>TRIAGE</h1></div><p class="up">EVERY POSITION IS CLASSIFIED. NICE.</p>`;
  return `<div class="title"><h1>TRIAGE</h1><span class="sub">CLASSIFY EVERYTHING AT ONCE · BLANK ROWS STAY UNCOVERED (STILL TRACKED, NEVER FLAGGED)</span></div>
  <form class="f" data-form="triage" style="max-width:none"><div class="scrollx"><table><tr><th>TKR</th><th>NAME</th><th class="n">WT</th><th>COVERAGE</th><th>CONV</th><th style="width:45%">ONE-LINE THESIS (OPTIONAL)</th></tr>
  ${ts.map(t => { const h = held[t]; return `<tr><td class="y">${t}</td><td>${esc(S.positions[t].name || '')}</td><td class="n">${h && ls.nav ? (h.qty * h.price / ls.nav * 100).toFixed(1) + '%' : '—'}</td>
    <td><select name="tier_${t}"><option value="">LEAVE</option><option>QUICK</option><option>PASSIVE</option><option value="FULL">FULL (WRITE LATER)</option></select></td>
    <td><select name="conv_${t}"><option value="">—</option>${[1, 2, 3, 4, 5].map(n => `<option>${n}</option>`).join('')}</select></td>
    <td><input name="line_${t}"></td></tr>`; }).join('')}</table></div>
  <div class="btns"><button class="key grn">SAVE ALL</button></div></form>`;
};
SCREENS.STAT = ([t]) => {
  need(t);
  return `<div class="title"><h1>${t} — STATUS</h1></div><form class="f" data-form="status" data-ticker="${t}">
  <div class="row"><div><label>STATUS</label><select name="status">${['ACTIVE', 'WATCH', 'CLOSED'].map(s => `<option ${S.positions[t].status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
  <div><label>COVERAGE</label><select name="tier">${Object.keys(TIERS).map(s => `<option ${tierOf(t) === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div>
  <div class="row"><div><label>NAME</label><input name="name" value="${esc(S.positions[t].name || '')}"></div><div><label>SECTOR</label><input name="sector" value="${esc(S.positions[t].sector || '')}"></div></div>
  <div class="btns"><button class="key grn">SAVE</button>${btn('DELETE POSITION', t + ' STAT DELETE', 'red')}</div></form>`;
};

function wdiff(a, b) {
  const A = String(a || '').split(/(\s+)/), B = String(b || '').split(/(\s+)/), n = A.length, m = B.length;
  if (n * m > 600000) return esc(b);
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0, out = '';
  while (i < n && j < m) {
    if (A[i] === B[j]) { out += esc(A[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out += '<del>' + esc(A[i++]) + '</del>';
    else out += '<ins>' + esc(B[j++]) + '</ins>';
  }
  while (i < n) out += '<del>' + esc(A[i++]) + '</del>';
  while (j < m) out += '<ins>' + esc(B[j++]) + '</ins>';
  return out;
}
SCREENS.THES = ([t]) => {
  need(t);
  const vs = thesesFor(t);
  const blocks = vs.slice().reverse().map(v => {
    const prev = vs.find(x => x.version === v.version - 1);
    const changes = thesisFields.filter(([k]) => !prev || (prev[k] || '') !== (v[k] || ''));
    const scal = [['conviction', 'CONVICTION'], ['target', 'TARGET'], ['targetWeight', 'TGT WT %'], ['horizon', 'HORIZON']]
      .filter(([k]) => prev && prev[k] !== v[k]).map(([k, l]) => `<span class="tag">${l}: ${esc(prev[k] ?? '—')} → <span class="y">${esc(v[k] ?? '—')}</span></span>`).join('');
    return `<div class="ver"><div><span class="y">v${v.version}</span> <span class="muted">${v.date}</span> — <span class="w">${esc(v.reason)}</span></div>
      <div style="margin:4px 0">${scal}</div>
      ${prev ? (changes.length ? changes.map(([k, l]) => `<div class="field"><div class="k">${l.split(' — ')[0]}</div><div class="v">${wdiff(prev[k], v[k])}</div></div>`).join('') : '<div class="muted">NO TEXT CHANGES.</div>')
        : '<div class="muted">ORIGINAL UNDERWRITING.</div>'}</div>`;
  }).join('');
  return `<div class="title"><h1>${t} — THESIS HISTORY</h1><span class="sub">${vs.length} VERSIONS · <ins>ADDED</ins> <del>REMOVED</del></span><span style="margin-left:auto">${btn('REVISE', t + ' EDIT')}</span></div>${blocks || '<p class="muted">NONE.</p>'}`;
};

SCREENS.RVW = ([t]) => {
  need(t); const th = currentThesis(t);
  return `<div class="title"><h1>${t} — THESIS REVIEW</h1><span class="sub">IS THE THESIS STILL TRUE? CHECK IT AGAINST THE KILL CRITERIA.</span></div>
  ${th ? `<div class="field"><div class="k">KILL CRITERIA (v${th.version})</div><div class="v">${esc(th.kill) || '—'}</div></div>` : ''}
  <form class="f" data-form="review" data-ticker="${t}">
  <div class="row"><div><label>VERDICT</label><select name="verdict" autofocus><option>INTACT</option><option>STRENGTHENED</option><option>WEAKENED</option><option>BROKEN</option></select></div>
  <div><label>CONVICTION NOW (CHANGING IT CREATES A NEW THESIS VERSION)</label><select name="conviction">${[1, 2, 3, 4, 5].map(n => `<option ${th?.conviction === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
  <div><label>DATE</label><input name="date" type="date" value="${today()}"></div></div>
  <label>WHAT DID YOU LEARN? WHAT CHANGED?</label><textarea name="note" required></textarea>
  <div class="btns"><button class="key grn">SAVE REVIEW</button>${btn('CANCEL', 'BACK', 'red')}</div></form>`;
};

SCREENS.JRNL = () => `
<div class="title"><h1>STRATEGY JOURNAL</h1><span class="sub">MARKET VIEWS, PROCESS NOTES, LESSONS</span></div>
<form class="f" data-form="journal">
  <div class="row"><div><label>TITLE</label><input name="title" required></div><div><label>TICKERS (OPTIONAL, SPACE-SEPARATED)</label><input name="tickers" autocapitalize="characters"></div></div>
  <label>ENTRY</label><textarea name="body" required></textarea>
  <div class="btns"><button class="key grn">SAVE ENTRY</button></div>
</form>
${bar('ENTRIES', S.journal.length + '')}
${S.journal.slice().sort((a, b) => b.date.localeCompare(a.date)).map(j => `<div class="ver"><span class="muted">${j.date}</span> <span class="y">${esc(j.title)}</span> ${(j.tickers || []).map(t => `<span class="tag link" data-cmd="${esc(t)} POS">${esc(t)}</span>`).join('')}<div class="field"><div class="v">${esc(j.body)}</div></div></div>`).join('') || '<p class="muted">NO ENTRIES.</p>'}`;

SCREENS.EVTS = ([m]) => {
  const base = /^\d{4}-\d{2}$/.test(m || '') ? m : today().slice(0, 7);
  const [Y, M] = base.split('-').map(Number);
  const first = new Date(Y, M - 1, 1), startDow = first.getDay();
  const prevM = ymd(new Date(Y, M - 2, 1)).slice(0, 7), nextM = ymd(new Date(Y, M, 1)).slice(0, 7);
  const held = new Set((latestStatement()?.holdings || []).map(h => h.ticker));
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = ymd(new Date(Y, M - 1, 1 - startDow + i));
    const evs = S.events.filter(e => e.date === d);
    const cts = S.catalysts.filter(c => c.status === 'PENDING' && c.expected === d);
    cells += `<div class="d ${d.slice(0, 7) !== base ? 'o' : ''} ${d === today() ? 't' : ''}"><span class="dn">${+d.slice(8)}</span>${evs.map(e => `<span class="ev ${held.has(e.ticker) ? 'held' : ''}" data-cmd="${e.ticker} EARN ${e.id}">${e.ticker} ${e.time || ''}</span>`).join('')}${cts.map(c => `<span class="ev cat ${isOverdue(c) ? 'od' : ''}" data-cmd="CAT ${c.id}">${c.precision === 'DAY' ? '◆' : '◇'} ${c.ticker} ${esc(c.title)}</span>`).join('')}</div>`;
  }
  const up = S.events.filter(e => e.date >= today()).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20);
  return `<div class="title"><h1>CALENDAR</h1><span class="sub">EARNINGS + CATALYSTS</span><span class="sub">${first.toLocaleString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()}</span>
  <span style="margin-left:auto" class="btns">${btn('◀', 'EVTS ' + prevM)}${btn('TODAY', 'EVTS')}${btn('▶', 'EVTS ' + nextM)}</span></div>
  <div class="cal">${['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map(d => `<div class="h">${d}</div>`).join('')}${cells}</div>
  <p class="muted"><span class="ev held" style="display:inline;background:#7a4a00;color:#fff">&nbsp;HELD&nbsp;</span> <span style="background:#1d3f9e;color:#fff">&nbsp;WATCH&nbsp;</span> <span class="ev cat" style="display:inline">&nbsp;◆ CATALYST&nbsp;</span> (◇ = DUE BY END OF MONTH/QUARTER) · DATES AUTO-UPDATE NIGHTLY ONCE THE DATA FEED IS LIVE</p>
  <div class="grid2"><div>${bar('UPCOMING')}
  ${up.length ? `<table><tr><th>DATE</th><th>TKR</th><th>TIME</th><th>PREP</th><th>IN</th></tr>${up.map(e => `<tr data-cmd="${e.ticker} EARN ${e.id}"><td>${e.date}</td><td class="y">${e.ticker}</td><td>${e.time || ''}</td><td>${e.pre?.expect ? '<span class="up">DONE</span>' : '<span class="flag">TODO</span>'}</td><td class="muted">${Math.round(days(today(), e.date))}D</td></tr>`).join('')}</table>` : '<p class="muted">NOTHING SCHEDULED.</p>'}
  </div><div>${bar('ADD EVENT MANUALLY')}
  <form class="f" data-form="event"><div class="row"><div><label>TICKER</label><input name="ticker" required autocapitalize="characters"></div><div><label>DATE</label><input name="date" type="date" required></div><div><label>TIME</label><select name="time"><option>BMO</option><option>AMC</option><option></option></select></div></div>
  <div class="btns"><button class="key grn">ADD</button></div></form></div></div>`;
};

SCREENS.EARN = ([t, id]) => {
  need(t);
  const evs = eventsFor(t);
  const e = (id && evs.find(x => x.id.toUpperCase() === id)) || nextEarn(t) || evs[evs.length - 1];
  if (!e) return `<div class="title"><h1>${t} — EARNINGS</h1></div><p class="muted">NO EARNINGS EVENTS FOR ${t}. ADD ONE IN <span class="link" data-cmd="EVTS">EVTS</span>.</p>`;
  const past = e.date < today(), th = currentThesis(t);
  return `<div class="title"><h1>${t} — EARNINGS ${e.date} ${e.time || ''}</h1><span class="sub">${past ? 'REPORTED — WRITE THE DEBRIEF' : Math.round(days(today(), e.date)) + ' DAYS OUT — WRITE THE PREP'}</span></div>
  ${th ? `<div class="field"><div class="k">CURRENT THESIS (v${th.version})</div><div class="v">${esc(th.thesis)}</div></div>` : ''}
  <form class="f" data-form="earn" data-ticker="${t}" data-id="${e.id}">
  ${bar('BEFORE THE PRINT')}
  <label>WHAT I EXPECT / WHAT MATTERS MOST</label><textarea name="expect">${esc(e.pre?.expect || '')}</textarea>
  <label>WHAT WOULD CHANGE MY MIND</label><textarea name="change">${esc(e.pre?.change || '')}</textarea>
  ${bar('AFTER THE PRINT')}
  <label>WHAT ACTUALLY HAPPENED</label><textarea name="what">${esc(e.post?.what || '')}</textarea>
  <div class="row"><div><label>THESIS IMPACT</label><select name="impact">${['', 'INTACT', 'STRENGTHENED', 'WEAKENED', 'BROKEN'].map(v => `<option ${e.post?.impact === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
  <div><label>ACTION TAKEN</label><input name="action" value="${esc(e.post?.action || '')}" placeholder="E.G. HELD / ADDED 1% / TRIMMED"></div></div>
  <div class="btns"><button class="key grn">SAVE</button>${btn('DELETE EVENT', t + ' EARN ' + e.id + ' DELETE', 'red')}</div></form>
  ${evs.length > 1 ? bar('ALL ' + t + ' EVENTS') + evs.slice().reverse().map(x => `<div class="link" data-cmd="${t} EARN ${x.id}">${x.date} ${x.time || ''} ${x.post?.impact ? `<span class="verdict ${x.post.impact}">${x.post.impact}</span>` : ''}</div>`).join('') : ''}`;
};

// ---------- CHARTS (inline SVG; the tables under each chart are the table view) ----------
// Colors validated for the black surface (dark band, CVD, contrast): fund/bench and gain/loss pairs.
const CC = { fund: '#e0801a', bench: '#2aa0d8', gain: '#10a37a', loss: '#f04a3a', grid: '#1e1e1e', zero: '#555', ink: '#e8e8e8', ink2: '#8a8a8a' };
const CHARTS = {};
let chartSeq = 0;
function niceTicks(lo, hi, n = 4) {
  if (hi - lo < 1e-9) { lo -= 0.005; hi += 0.005; }
  const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw * 0.999);
  const out = [];
  for (let v = Math.floor(lo / step + 1e-9) * step; v <= Math.ceil(hi / step - 1e-9) * step + step / 2; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : +v.toPrecision(10));
  return out;
}
const pctTick = v => (v > 0 ? '+' : '') + (+(v * 100).toFixed(1)) + '%';
const bpsTick = v => (v > 0 ? '+' : '') + Math.round(v * 1e4);
const r1 = v => +v.toFixed(1);
// Column / bar rounded on the data end only, square at the baseline.
function colPath(x, w, y0, y1) {
  const h = Math.abs(y1 - y0); if (h < 0.5) return `M${r1(x)},${r1(y0)}h${r1(w)}`;
  const r = Math.min(4, w / 2, h), s = y1 < y0 ? 1 : -1;
  return `M${r1(x)},${r1(y0)}V${r1(y1 + s * r)}Q${r1(x)},${r1(y1)} ${r1(x + r)},${r1(y1)}H${r1(x + w - r)}Q${r1(x + w)},${r1(y1)} ${r1(x + w)},${r1(y1 + s * r)}V${r1(y0)}Z`;
}
function rowPath(y, h, x0, x1) {
  const w = Math.abs(x1 - x0); if (w < 0.5) return `M${r1(x0)},${r1(y)}v${r1(h)}`;
  const r = Math.min(4, h / 2, w), s = x1 > x0 ? 1 : -1;
  return `M${r1(x0)},${r1(y)}H${r1(x1 - s * r)}Q${r1(x1)},${r1(y)} ${r1(x1)},${r1(y + r)}V${r1(y + h - r)}Q${r1(x1)},${r1(y + h)} ${r1(x1 - s * r)},${r1(y + h)}H${r1(x0)}Z`;
}
const legend = items => `<div class="lgd">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')}</div>`;
const tipRows = (head, rows) => `<b>${esc(head)}</b>` + rows.map(([k, v, c]) => `<div class="tr">${c ? `<i style="background:${c}"></i>` : '<i></i>'}<span>${esc(k)}</span><span class="tv">${esc(v)}</span></div>`).join('');
const dateTick = (d, span) => span > 400 ? d.slice(0, 7) : d.slice(5).replace('-', '/');
function pickTicks(n, max) { if (n <= max) return [...Array(n).keys()]; const k = Math.ceil((n - 1) / (max - 1)), out = []; for (let i = 0; i < n; i += k) out.push(i); if (out[out.length - 1] !== n - 1) { if (n - 1 - out[out.length - 1] < k / 2) out.pop(); out.push(n - 1); } return out; }

// Cumulative-return line chart, x = calendar time. series: [{name,color,values:[v|null]}]
function lineChart(dates, series, { h = 250, fmt = pctTick, tip = pct } = {}) {
  const id = 'c' + (++chartSeq), W = 720, L = 50, R = 118, T = 12, B = 24, H = h;
  const t0 = Date.parse(dates[0]), t1 = Date.parse(dates[dates.length - 1]), span = (t1 - t0) / 864e5;
  const X = d => L + (t1 > t0 ? (Date.parse(d) - t0) / (t1 - t0) : 0.5) * (W - L - R);
  const vals = series.flatMap(s => s.values).filter(v => v != null).concat(0);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals)), lo = ticks[0], hi = ticks[ticks.length - 1];
  const Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  let g = ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${r1(Y(v))}" y2="${r1(Y(v))}" stroke="${v === 0 ? CC.zero : CC.grid}" stroke-width="1"/><text x="${L - 6}" y="${r1(Y(v) + 4)}" text-anchor="end" fill="${CC.ink2}">${fmt(v)}</text>`).join('');
  g += pickTicks(dates.length, 6).map(i => `<text x="${r1(X(dates[i]))}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle'}" fill="${CC.ink2}">${dateTick(dates[i], span)}</text>`).join('');
  const ends = [];
  for (const s of series) {
    let d = '', pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + r1(X(dates[i])) + ',' + r1(Y(v)); pen = true; });
    if (d) g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    const li = s.values.map((v, i) => v == null ? -1 : i).filter(i => i >= 0).pop();
    if (li != null) ends.push({ s, x: X(dates[li]), y: Y(s.values[li]), v: s.values[li] });
  }
  ends.forEach(e => g += `<circle cx="${r1(e.x)}" cy="${r1(e.y)}" r="4" fill="${e.s.color}" stroke="#000" stroke-width="2"/>`);
  ends.sort((a, b) => a.y - b.y).forEach((e, i, a) => { e.ly = i ? Math.max(e.y, a[i - 1].ly + 15) : e.y; });
  ends.forEach(e => g += `<text x="${r1(e.x + 9)}" y="${r1(e.ly + 4)}" fill="${CC.ink}">${esc(e.s.short || e.s.name)} ${tip(e.v)}</text>`);
  g += `<g class="xh" display="none"><line y1="${T}" y2="${H - B}" stroke="${CC.ink2}" stroke-width="1"/>${series.map(s => `<circle r="4" fill="${s.color}" stroke="#000" stroke-width="2"/>`).join('')}</g>`;
  g += `<rect class="hit" x="${L}" y="0" width="${W - L - R + 8}" height="${H}" fill="transparent"/>`;
  CHARTS[id] = { type: 'x', W, xs: dates.map(X), ys: series.map(s => s.values.map(v => v == null ? null : Y(v))),
    tips: dates.map((d, i) => tipRows(d, series.map(s => [s.name, tip(s.values[i]), s.color]).concat(series.length === 2 && series[0].values[i] != null && series[1].values[i] != null ? [['EXCESS', tip(series[0].values[i] - series[1].values[i])]] : []))) };
  return `<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map(s => s.name).join(' vs '))} cumulative return">${g}</svg>`;
}

// Grouped columns per period. series: [{name,color,values}]; polar=true colors by sign instead.
function columnChart(labels, series, { h = 190, w = 720, fmt = pctTick, tip = pct, cmd = null, polar = false, colorAt = null, rawLabels = false, tipExtra = null } = {}) {
  const id = 'c' + (++chartSeq), W = w, L = 50, R = 12, T = 12, B = 24, H = h, n = labels.length;
  const vals = series.flatMap(s => s.values).filter(v => v != null).concat(0);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals)), lo = ticks[0], hi = ticks[ticks.length - 1];
  const Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const band = (W - L - R) / n, k = series.length, bw = Math.max(2, Math.min(24, (band * 0.72 - 2 * (k - 1)) / k)), gw = k * bw + 2 * (k - 1);
  let g = ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${r1(Y(v))}" y2="${r1(Y(v))}" stroke="${v === 0 ? CC.zero : CC.grid}" stroke-width="1"/><text x="${L - 6}" y="${r1(Y(v) + 4)}" text-anchor="end" fill="${CC.ink2}">${fmt(v)}</text>`).join('');
  const span = !rawLabels && n > 1 ? days(labels[0], labels[n - 1]) : 0;
  g += pickTicks(n, 8).map(i => `<text x="${r1(L + band * (i + 0.5))}" y="${H - 6}" text-anchor="middle" fill="${CC.ink2}">${rawLabels ? esc(labels[i]) : dateTick(labels[i], span)}</text>`).join('');
  labels.forEach((lab, i) => {
    const x0 = L + band * (i + 0.5) - gw / 2;
    series.forEach((s, j) => { const v = s.values[i]; if (v == null) return; g += `<path d="${colPath(x0 + j * (bw + 2), bw, Y(0), Y(v))}" fill="${polar ? (v >= 0 ? CC.gain : CC.loss) : colorAt ? colorAt(i) : s.color}"/>`; });
    const t = tipRows(lab, series.map(s => [s.name, tip(s.values[i]), polar ? null : colorAt ? colorAt(i) : s.color]).concat(tipExtra ? tipExtra(i) : []).concat(k === 2 && series[0].values[i] != null && series[1].values[i] != null ? [['EXCESS', tip(series[0].values[i] - series[1].values[i])]] : []));
    g += `<rect class="hit" x="${r1(L + band * i)}" y="0" width="${r1(band)}" height="${H}" fill="transparent" data-tip="${esc(t)}"${cmd ? ` data-cmd="${esc(cmd(lab))}"` : ''}/>`;
  });
  return `<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map(s => s.name).join(' vs '))} by period">${g}</svg>`;
}

// Horizontal diverging bars (contribution). rows: [{label, value, cmd, tip:[[k,v]]}]
function divergeBars(rows, { fmt = v => bps(v) + ' bps', head = '' } = {}) {
  const id = 'c' + (++chartSeq), W = 720, LBL = 70, VAL = 84, RH = 22, BH = 14, H = rows.length * RH + 6;
  const vs = rows.map(r => r.value).concat(0), lo = Math.min(...vs), hi = Math.max(...vs);
  const X = v => LBL + VAL + (hi > lo ? (v - lo) / (hi - lo) : 0.5) * (W - LBL - 2 * VAL);
  let g = `<line x1="${r1(X(0))}" x2="${r1(X(0))}" y1="0" y2="${H}" stroke="${CC.zero}" stroke-width="1"/>`;
  rows.forEach((r, i) => {
    const y = 3 + i * RH, x1 = X(r.value), pos = r.value >= 0;
    g += `<text x="4" y="${y + 15}" fill="${CC.ink}">${esc(r.label)}</text>`;
    g += `<path d="${rowPath(y + (RH - BH) / 2, BH, X(0), x1)}" fill="${pos ? CC.gain : CC.loss}"/>`;
    g += `<text x="${r1(pos ? x1 + 6 : x1 - 6)}" y="${y + 15}" text-anchor="${pos ? 'start' : 'end'}" fill="${CC.ink}">${esc(fmt(r.value))}</text>`;
    g += `<rect class="hit" x="0" y="${y}" width="${W}" height="${RH}" fill="transparent" data-tip="${esc(tipRows(r.label + (head ? ' · ' + head : ''), r.tip || [['CONTRIBUTION', fmt(r.value)]]))}"${r.cmd ? ` data-cmd="${esc(r.cmd)}"` : ''}/>`;
  });
  return `<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="contribution by position">${g}</svg>`;
}

// hover / touch layer (one tooltip, crosshair for line charts)
const tipEl = Object.assign(document.createElement('div'), { id: 'tip', hidden: true });
document.body.appendChild(tipEl);
let xhOn = null;
function placeTip(html, x, y) {
  tipEl.innerHTML = html; tipEl.hidden = false;
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  tipEl.style.left = Math.max(4, Math.min(innerWidth - w - 4, x + 14)) + 'px';
  tipEl.style.top = (y - h - 12 < 4 ? y + 18 : y - h - 12) + 'px';
}
function chartHover(e) {
  const t = e.target instanceof Element ? e.target : null;
  const svg = t && t.closest('svg[data-chart]'), c = svg && CHARTS[svg.dataset.chart];
  if (xhOn && xhOn !== svg) { xhOn.querySelector('.xh')?.setAttribute('display', 'none'); xhOn = null; }
  if (c && c.type === 'x') {
    const b = svg.getBoundingClientRect(), vx = (e.clientX - b.left) / b.width * c.W;
    let i = 0; c.xs.forEach((x, j) => { if (Math.abs(x - vx) < Math.abs(c.xs[i] - vx)) i = j; });
    const xh = svg.querySelector('.xh'), [ln, ...dots] = xh.children;
    ln.setAttribute('x1', c.xs[i]); ln.setAttribute('x2', c.xs[i]);
    dots.forEach((d, s) => { const y = c.ys[s][i]; d.setAttribute('visibility', y == null ? 'hidden' : 'visible'); if (y != null) { d.setAttribute('cx', c.xs[i]); d.setAttribute('cy', y); } });
    xh.removeAttribute('display'); xhOn = svg;
    return placeTip(c.tips[i], b.left + c.xs[i] / c.W * b.width, e.clientY);
  }
  const tt = t && t.closest('[data-tip]');
  if (tt) return placeTip(tt.dataset.tip, e.clientX, e.clientY);
  tipEl.hidden = true;
}
['pointermove', 'pointerdown'].forEach(ev => document.addEventListener(ev, chartHover, { passive: true }));
document.addEventListener('scroll', () => { tipEl.hidden = true; }, { passive: true, capture: true });

SCREENS.CASH = () => {
  const F = cashFlows(), I = incomeModel();
  if (!F.length) return `<div class="title"><h1>CASH FLOW & INCOME</h1></div><p class="muted">NO STATEMENTS YET. SEE <span class="link" data-cmd="DATA">DATA</span>.</p>`;
  const P = F.filter(f => !f.baseline), T = k => P.reduce((a, f) => a + f[k], 0);
  const inc = P.map(f => f.div + f.int);
  return `<div class="title"><h1>CASH FLOW & INCOME</h1><span class="sub">FROM STATEMENT ACTIVITY · YIELD AS OF ${I.asOf}</span></div>
  <div class="stats">${stat('DIVIDEND YIELD' + (I.est ? ' (EST)' : ''), pct(I.yld).replace('+', ''))}${stat('YIELD ON INVESTED', pct(I.yldInvested).replace('+', ''))}${stat('EST. ANNUAL INCOME', fmt$(I.income))}${stat('MONTHLY RUN-RATE', fmt$(I.income / 12))}${stat('PAYERS', I.payers + ' / ' + I.rows.length)}${stat('RECEIVED SINCE ' + (I.since || '—'), fmt$(I.received, 2), 'up')}</div>
  ${P.length ? `${bar('INCOME RECEIVED BY STATEMENT PERIOD', 'DIVIDENDS + INTEREST')}
  ${columnChart(P.map(f => f.end), [{ name: 'INCOME', color: CC.gain, values: inc }], { h: 160, fmt: v => '$' + Math.round(v), tip: v => fmt$(v, 2), cmd: d => 'PERF ' + d })}` : ''}
  ${bar('CASH FLOW BY STATEMENT', 'OPENING CASH + FLOWS = CLOSING CASH')}
  <div class="scrollx"><table><tr><th>PERIOD END</th><th class="n">OPENING</th><th class="n">ADDED</th><th class="n">WITHDRAWN</th><th class="n">DIVIDENDS</th><th class="n">INTEREST</th><th class="n">FEES</th><th class="n">BOUGHT</th><th class="n">SOLD</th><th class="n">OTHER</th><th class="n">CLOSING</th></tr>
  ${F.slice().reverse().map(f => f.baseline ? `<tr><td>${f.end}</td><td colspan="9" class="muted">STARTING POINT</td><td class="n">${fmt$(f.close, 2)}</td></tr>` : `<tr data-cmd="PERF ${f.end}"><td>${f.end}</td><td class="n">${fmt$(f.open, 2)}</td><td class="n">${f.dep ? fmt$(f.dep, 2) : '—'}</td><td class="n">${f.wd ? fmt$(-f.wd, 2) : '—'}</td><td class="n up">${fmt$(f.div, 2)}</td><td class="n">${fmt$(f.int, 2)}</td><td class="n ${f.fee ? 'dn' : ''}">${f.fee ? fmt$(f.fee, 2) : '—'}</td><td class="n">${fmt$(f.buy, 2)}</td><td class="n">${fmt$(f.sell, 2)}</td><td class="n muted">${Math.abs(f.other) < 0.005 ? '—' : fmt$(f.other, 2)}</td><td class="n">${fmt$(f.close, 2)}</td></tr>`).join('')}
  ${P.length ? `<tr><td class="y">TOTAL</td><td></td><td class="n">${fmt$(T('dep'), 2)}</td><td class="n">${fmt$(-T('wd'), 2)}</td><td class="n up">${fmt$(T('div'), 2)}</td><td class="n">${fmt$(T('int'), 2)}</td><td class="n">${fmt$(T('fee'), 2)}</td><td class="n">${fmt$(T('buy'), 2)}</td><td class="n">${fmt$(T('sell'), 2)}</td><td class="n muted">${fmt$(T('other'), 2)}</td><td></td></tr>` : ''}</table></div>
  <p class="muted">ADDED/WITHDRAWN = MONEY MOVED IN OR OUT OF THE FUND (NOT TRADES). OTHER = ROUNDING, ACCRUALS AND ITEMS THE STATEMENT DOESN'T ITEMIZE.</p>
  ${bar('DIVIDEND YIELD BY HOLDING', 'TTM = LAST 12 MONTHS PAID · EST = HELD < 1 YEAR, ANNUALIZED FROM PAYMENTS SEEN')}
  <div class="scrollx"><table><tr><th>TKR</th><th class="n">SHARES</th><th class="n">PRICE</th><th class="n">DIV/SHARE (12M)</th><th class="n">YIELD</th><th class="n">EST. ANNUAL</th><th class="n">% OF INCOME</th><th>BASIS</th></tr>
  ${I.rows.map(r => `<tr data-cmd="${r.ticker} POS"><td class="y">${r.ticker}</td><td class="n">${fmtN(r.qty, r.qty % 1 ? 3 : 0)}</td><td class="n">${fmt$(r.price, 2)}</td><td class="n">${r.dps != null ? fmt$(r.dps, 2) : '—'}</td><td class="n">${r.yld != null ? (r.yld * 100).toFixed(2) + '%' : '—'}</td><td class="n">${r.income != null ? fmt$(r.income, 2) : '—'}</td><td class="n">${r.income && I.income ? (r.income / I.income * 100).toFixed(1) + '%' : '—'}</td><td class="muted">${r.dps === 0 ? 'NONE' : r.basis || 'NO DATA'}</td></tr>`).join('')}
  <tr><td class="y">FUND</td><td colspan="3"></td><td class="n">${pct(I.yld).replace('+', '')}</td><td class="n">${fmt$(I.income, 2)}</td><td></td><td class="muted">OF NAV ${fmt$(latestStatement().nav)}</td></tr></table></div>`;
};

// ---------- WATCH LIST & OPINIONS ----------
const STANCES = ['BULLISH', 'NEUTRAL', 'BEARISH'];
const opinionsFor = t => S.opinions.filter(o => o.ticker === t).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const watchList = () => tickers().filter(t => S.positions[t].status === 'WATCH');
const benchSince = d => { const lm = latestMark('SPY') || latestMark('TR:SP500'); return d && lm ? benchReturn(primaryBench(), d, lm.date) : null; };
function scoreOpinion(o) {
  const lm = latestMark(o.ticker); if (!o.price || !lm || lm.date <= o.date) return { move: null };
  const move = lm.price / o.price - 1, b = benchReturn(primaryBench(), o.priceDate || o.date, lm.date), rel = b == null ? null : move - b;
  const sign = o.stance === 'BULLISH' ? 1 : o.stance === 'BEARISH' ? -1 : 0;
  return { move, rel, now: lm.price, right: sign && rel != null ? sign * rel > 0 : null };
}
const stanceTag = s => s ? `<span class="verdict ${s === 'BULLISH' ? 'STRENGTHENED' : s === 'BEARISH' ? 'BROKEN' : 'INTACT'}">${s}</span>` : '';
function opinionTable(list, withTicker) {
  return `<div class="scrollx"><table><tr><th>DATE</th>${withTicker ? '<th>TKR</th>' : ''}<th>STANCE</th><th>CONV</th><th class="n">PRICE THEN</th><th class="n">NOW</th><th class="n">MOVE</th><th class="n">VS ${esc(primaryBench().id)}</th><th>CALL</th><th>OPINION</th></tr>
  ${list.map(o => { const s = scoreOpinion(o); return `<tr data-cmd="${o.ticker} OPIN"><td style="white-space:nowrap">${o.date}</td>${withTicker ? `<td class="y">${o.ticker}</td>` : ''}<td>${stanceTag(o.stance)}</td><td class="conv">${conv(o.conviction)}</td>
    <td class="n">${o.price ? fmt$(o.price, 2) : '—'}</td><td class="n">${s.now != null ? fmt$(s.now, 2) : '—'}</td><td class="n ${cls(s.move)}">${pct(s.move, 1)}</td><td class="n ${cls(s.rel)}">${pct(s.rel, 1)}</td>
    <td>${s.right == null ? '<span class="muted">—</span>' : s.right ? '<span class="up">✓ RIGHT</span>' : '<span class="dn">✗ WRONG</span>'}</td><td>${esc(o.text)}</td></tr>`; }).join('')}</table></div>`;
}
SCREENS.WATCH = () => {
  const ts = watchList();
  const rows = ts.map(t => {
    const p = S.positions[t], ops = opinionsFor(t), last = ops[ops.length - 1], lm = latestMark(t), ne = nextEarn(t), m = latestModel(t);
    const move = p.addedPrice && lm ? lm.price / p.addedPrice - 1 : null, b = p.addedPrice && lm ? benchReturn(primaryBench(), p.addedPriceDate || p.added, lm.date) : null;
    const gap = p.buyBelow && lm ? lm.price / p.buyBelow - 1 : null;
    return `<tr data-cmd="${t} POS"><td class="y">${t}</td><td>${esc(p.name || '')}</td><td style="white-space:nowrap">${p.added || p.created || '—'}</td>
      <td class="n">${p.addedPrice ? fmt$(p.addedPrice, 2) : '—'}</td><td class="n">${lm ? fmt$(lm.price, 2) : '—'}</td><td class="n ${cls(move)}">${pct(move, 1)}</td><td class="n ${cls(move != null && b != null ? move - b : null)}">${move != null && b != null ? pct(move - b, 1) : '—'}</td>
      <td class="n">${p.buyBelow ? fmt$(p.buyBelow, 2) : '—'}</td><td class="n">${gap == null ? '—' : gap <= 0 ? '<span class="up">IN RANGE</span>' : '+' + (gap * 100).toFixed(1) + '%'}</td>
      <td>${last ? stanceTag(last.stance) : '—'}</td><td class="conv">${conv(last?.conviction)}</td><td>${last ? `<span class="muted">${last.date}</span> ${esc(last.text.slice(0, 50))}${last.text.length > 50 ? '…' : ''}` : '—'}</td>
      <td>${ne ? `<span class="c">${ne.date}</span>` : '—'}</td><td>${m ? `<span class="link" data-cmd="${t} MODEL">v${m.version}</span>` : '—'}</td></tr>`;
  }).join('');
  return `<div class="title"><h1>WATCH LIST</h1><span class="sub">IDEAS NOT (YET) OWNED · PRICES FROM THE NIGHTLY WHOLE-MARKET FEED</span></div>
  <div class="stats">${stat('IDEAS', ts.length)}${stat('IN BUY RANGE', ts.filter(t => { const p = S.positions[t], lm = latestMark(t); return p.buyBelow && lm && lm.price <= p.buyBelow; }).length)}${stat('OPINIONS LOGGED', S.opinions.length)}
  ${(() => { const sc = S.opinions.map(scoreOpinion).filter(s => s.right != null); return stat('OPINION HIT RATE', sc.length ? Math.round(sc.filter(s => s.right).length / sc.length * 100) + '% (' + sc.length + ')' : '—'); })()}</div>
  ${bar('IDEAS', 'TAP A ROW FOR THE FULL PAGE')}
  ${ts.length ? `<div class="scrollx"><table><tr><th>TKR</th><th>NAME</th><th>ADDED</th><th class="n">PRICE THEN</th><th class="n">NOW</th><th class="n">MOVE</th><th class="n">VS ${esc(primaryBench().id)}</th><th class="n">BUY BELOW</th><th class="n">GAP</th><th>STANCE</th><th>CONV</th><th>LATEST OPINION</th><th>EARN</th><th>MODEL</th></tr>${rows}</table></div>` : '<p class="muted">NO IDEAS YET. ADD ONE BELOW.</p>'}
  ${bar('ADD AN IDEA')}
  <form class="f" data-form="watchadd"><div class="row"><div><label>TICKER</label><input name="ticker" required autocapitalize="characters"></div><div><label>NAME (OPTIONAL)</label><input name="name"></div>
  <div><label>STANCE</label><select name="stance">${STANCES.map(s => `<option>${s}</option>`).join('')}</select></div><div><label>CONVICTION</label><select name="conviction"><option value="">—</option>${[1, 2, 3, 4, 5].map(n => `<option>${n}</option>`).join('')}</select></div>
  <div><label>BUY BELOW $ (OPTIONAL)</label><input name="buyBelow" inputmode="decimal"></div></div>
  <label>MY OPINION — WHY IT'S INTERESTING, WHAT I'D NEED TO SEE</label><textarea name="text" required></textarea>
  <div class="btns"><button class="key grn">ADD TO WATCH LIST</button></div></form>
  ${S.opinions.length ? bar('ALL OPINIONS', 'NEWEST FIRST · ✓/✗ = DID THE STOCK BEAT THE BENCHMARK IN THE DIRECTION YOU CALLED') + opinionTable(S.opinions.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40), true) : ''}
  <p class="muted">PRICE THEN IS FILLED FROM THE NIGHTLY CLOSE AFTER YOU ADD THE IDEA. WHEN YOU BUY IT, THE NEXT STATEMENT MOVES IT TO ACTIVE AUTOMATICALLY — YOUR OPINIONS STAY WITH IT.</p>`;
};
SCREENS.OPIN = ([t]) => {
  need(t); const p = S.positions[t], ops = opinionsFor(t), lm = latestMark(t);
  return `<div class="title"><h1>${t} — OPINIONS</h1><span class="w">${esc(p.name || '')}</span><span class="sub">${p.status}${lm ? ' · LAST ' + fmt$(lm.price, 2) + ' (' + lm.date + ')' : ''}</span></div>
  <form class="f" data-form="opin" data-ticker="${t}"><div class="row"><div><label>STANCE</label><select name="stance">${STANCES.map(s => `<option ${ops[ops.length - 1]?.stance === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
  <div><label>CONVICTION</label><select name="conviction"><option value="">—</option>${[1, 2, 3, 4, 5].map(n => `<option ${ops[ops.length - 1]?.conviction === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
  <div><label>BUY BELOW $</label><input name="buyBelow" inputmode="decimal" value="${p.buyBelow ?? ''}"></div></div>
  <label>OPINION (DATED, PRICE RECORDED)</label><textarea name="text" required autofocus></textarea>
  <div class="btns"><button class="key grn">LOG OPINION</button>${p.status === 'WATCH' ? btn('UNDERWRITE (FULL MEMO)', t + ' EDIT') + btn('DROP FROM WATCH LIST', 'WATCH DROP ' + t, 'red') : ''}${btn('BACK', 'BACK', 'red')}</div></form>
  ${ops.length ? bar('HISTORY') + opinionTable(ops.slice().reverse(), false) : ''}`;
};
const _WATCH = SCREENS.WATCH;
SCREENS.WATCH = ([sub, t]) => {
  if (sub === 'DROP' && t && S.positions[t]) {
    if (!confirm('DROP ' + t + ' FROM THE WATCH LIST? ITS OPINIONS ARE KEPT.')) return false;
    S.positions[t].status = 'CLOSED'; S.opinions.push({ id: uid(), ticker: t, date: today(), stance: 'NEUTRAL', text: 'DROPPED FROM WATCH LIST', price: latestMark(t)?.price || null, priceDate: latestMark(t)?.date || null }); save(); go('WATCH', false); status(t + ' DROPPED'); return false;
  }
  return _WATCH();
};

// ---------- FINANCIAL MODELS (.xlsx) ----------
// annual + quarterly columns in one sheet (older uploads) -> two tables
function splitFreq(sheets) {
  return sheets.flatMap(sh => {
    const qi = sh.periods.map((p, i) => p.q ? i : -1).filter(i => i >= 0), ai = sh.periods.map((p, i) => p.q ? -1 : i).filter(i => i >= 0);
    if (!qi.length || !ai.length) return [sh];
    const [maj, min] = ai.length >= qi.length ? [ai, qi] : [qi, ai];
    const pick = (idx, name) => ({ name, periods: idx.map(i => sh.periods[i]), rows: sh.rows.map(r => ({ label: r.label, values: idx.map(i => r.values[i]) })).filter(r => r.values.some(v => v != null)) });
    return [pick(maj, sh.name), pick(min, sh.name + (maj === ai ? ' · QUARTERLY' : ' · ANNUAL'))].filter(t => t.periods.length >= 2 && t.rows.length);
  });
}
const modelTarget = m => { const o = S.modelPrefs[m.ticker]?.targets?.[m.id]; return o != null ? { value: o, label: 'ENTERED BY YOU', manual: true } : m.targets?.[0] || null; };
const modelsFor = t => S.models.filter(m => m.ticker === t).sort((a, b) => a.version - b.version);
const latestModel = t => { const m = modelsFor(t); return m[m.length - 1] || null; };
const isPctRow = l => /%|margin|growth|rate|yield|y\/y|yoy|return on|roic|roe/i.test(l);
const fmtTk = label => v => isPctRow(label) && Math.abs(v) <= 2 ? Math.round(v * 100) + '%' : Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(1).replace(/\.0$/, '') + 'B' : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : Math.abs(v) >= 1e4 ? Math.round(v / 1e3) + 'K' : Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-US') : +v.toFixed(2) + '';
const fmtM = (v, label, vals) => {
  if (v == null || !isFinite(v)) return '—';
  if (isPctRow(label) && Math.abs(v) <= 2) return (v * 100).toFixed(1) + '%';
  const mx = Math.max(...(vals || [v]).filter(x => x != null && isFinite(x)).map(Math.abs)), d = mx < 50 ? 2 : mx < 1000 ? 1 : 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};
function modelView(m) {
  const pref = S.modelPrefs[m.ticker] || {};
  const sheet = m.sheets.find(s => s.name === pref.sheet) || m.sheets.find(s => s.name === m.main) || m.sheets[0];
  const def = () => (m.keys.length && sheet.name === m.main ? m.keys : sheet.rows.slice(0, 4).map(r => r.label));
  const pick = ls => ls.map(l => sheet.rows.find(r => r.label === l)).filter(Boolean);
  let rows = sheet ? pick(pref.sheet === sheet.name && pref.rows?.length ? pref.rows : def()) : [];
  if (sheet && !rows.length) rows = pick(def());
  return { sheet, rows };
}
async function storeModelFile(id, buf) {
  const s = b64(buf);
  await DB.set('model:' + id, Vault.key ? await Vault.seal(s) : s);
}
async function loadModelFile(id) {
  const rec = await DB.get('model:' + id); if (!rec) return null;
  return unb64(typeof rec === 'string' ? rec : JSON.parse(JSON.stringify(await Vault.openWithKey(rec))));
}
async function uploadModel(t, file, note) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error('PLEASE UPLOAD AN .XLSX FILE (EXCEL → SAVE AS → .XLSX)');
  if (file.size > 25e6) throw new Error('FILE TOO LARGE (25 MB MAX)');
  const buf = await file.arrayBuffer();
  const x = await XLSX.extract(buf, new Date().getFullYear());
  if (!x.sheets.length) throw new Error('NO PERIOD TABLE FOUND — THE MODEL NEEDS A ROW OF YEARS OR QUARTERS (E.G. 2025A 2026E) ABOVE ITS NUMBERS');
  const prev = latestModel(t), id = uid();
  const m = { id, ticker: t, version: (prev?.version || 0) + 1, date: today(), file: file.name.slice(0, 80), size: file.size, note: (note || '').slice(0, 300), sheets: splitFreq(x.sheets), main: x.main, keys: x.keys, targets: x.targets, device: true };
  S.models.push(m);
  try { await storeModelFile(id, buf); } catch (e) { m.device = false; }
  return m;
}
SCREENS.MODEL = ([t, sub, arg]) => {
  need(t);
  const ms = modelsFor(t), lm = latestMark(t);
  if (sub === 'DELETE' && arg) {
    const m = ms.find(x => String(x.version) === arg); if (!m) throw new Error('NO VERSION ' + arg);
    if (!confirm(`DELETE ${t} MODEL v${m.version}? THIS CANNOT BE UNDONE.`)) return false;
    S.models = S.models.filter(x => x.id !== m.id); DB.del('model:' + m.id); save(); go(t + ' MODEL', false); status('DELETED v' + m.version); return false;
  }
  if (sub === 'RESET') { const tg = S.modelPrefs[t]?.targets; S.modelPrefs[t] = tg ? { targets: tg } : {}; save(); go(t + ' MODEL', false); status('CHART CHOICES RESET'); return false; }
  if (sub === 'REREAD' && arg) {
    const m = ms.find(x => String(x.version) === arg); if (!m) throw new Error('NO VERSION ' + arg);
    loadModelFile(m.id).then(async bytes => {
      if (!bytes) return status('THE ORIGINAL FILE IS ON THE DEVICE IT WAS UPLOADED FROM — RE-READ IT THERE, OR UPLOAD IT AGAIN', true);
      const x = await XLSX.extract(bytes.buffer, +m.date.slice(0, 4));
      Object.assign(m, { sheets: splitFreq(x.sheets), main: x.main, keys: x.keys, targets: x.targets }); await save(); go(t + ' MODEL', false); status('RE-READ v' + m.version + ' WITH THE LATEST READER');
    }).catch(e => status(e.message, true));
    return false;
  }
  if (sub === 'FILE' && arg) {
    const m = ms.find(x => String(x.version) === arg); if (!m) throw new Error('NO VERSION ' + arg);
    loadModelFile(m.id).then(bytes => { if (!bytes) return status('THE ORIGINAL FILE IS ON THE DEVICE IT WAS UPLOADED FROM', true);
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = m.file; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }).catch(e => status(e.message, true));
    return false;
  }
  const m = (sub === 'V' && arg ? ms.find(x => String(x.version) === arg) : null) || ms[ms.length - 1];
  const upload = `<div class="row"><div><label>NOTE FOR THIS VERSION (OPTIONAL)</label><input id="model-note" placeholder="E.G. POST-Q3 UPDATE, RAISED MARGINS"></div>
    <div><label>&nbsp;</label><label class="key sm grn" style="display:inline-block;margin:0">UPLOAD .XLSX${ms.length ? ' (NEW VERSION)' : ''}<input type="file" id="f-model" data-ticker="${t}" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none"></label></div></div>`;
  const head = `<div class="title"><h1>${t} — MODEL</h1><span class="w">${esc(S.positions[t].name || '')}</span><span class="sub">${ms.length ? ms.length + ' VERSION' + (ms.length > 1 ? 'S' : '') : 'NO MODEL YET'}</span></div>`;
  if (!m) return head + upload + `<p>UPLOAD YOUR EXCEL MODEL. THE APP READS IT ON THIS DEVICE (NOTHING IS SENT ANYWHERE), FINDS THE ESTIMATES TABLE — A ROW OF YEARS OR QUARTERS SUCH AS <span class="y">2025A 2026E 2027E</span> ABOVE LABELLED ROWS — AND CHARTS THE KEY LINES. EACH UPLOAD IS SAVED AS A NEW VERSION SO YOU CAN SEE HOW YOUR ESTIMATES CHANGE.</p>
    <p class="muted">IT READS THE VALUES AS LAST SAVED IN EXCEL; FORMULAS AREN'T RE-CALCULATED. A PRICE TARGET IS PICKED UP FROM ANY CELL LABELLED "PRICE TARGET", "FAIR VALUE" OR "IMPLIED SHARE PRICE".</p>`;
  const { sheet, rows } = modelView(m), prev = ms[ms.indexOf(m) - 1];
  const tgt = modelTarget(m), up = tgt && lm ? tgt.value / lm.price - 1 : null, ptgt = prev && modelTarget(prev);
  const P = sheet.periods;
  const charts = rows.slice(0, 6).map(r => `<div class="mchart"><div class="mct">${esc(r.label)}</div>${columnChart(P.map(p => p.label), [{ name: r.label, values: r.values }], { h: 150, w: 470, fmt: fmtTk(r.label), tip: v => fmtM(v, r.label, r.values), colorAt: i => P[i].est ? CC.bench : CC.fund, rawLabels: true, tipExtra: i => [['TYPE', P[i].est ? 'ESTIMATE' : 'ACTUAL']] })}</div>`).join('');
  // revisions vs the previous version: same row label + same period label
  let rev = '';
  if (prev) {
    const ps = prev.sheets.find(s => s.name === sheet.name) || prev.sheets.find(s => s.name === prev.main);
    const lines = [];
    if (ps) for (const r of rows) {
      const pr = ps.rows.find(x => x.label === r.label); if (!pr) continue;
      P.forEach((p, i) => { if (!p.est) return; const j = ps.periods.findIndex(q => q.label.replace(/[AEFPB]$/, '') === p.label.replace(/[AEFPB]$/, '')); if (j < 0) return;
        const a = pr.values[j], b = r.values[i]; if (a == null || b == null || a === b) return; lines.push({ label: r.label, period: p.label, a, b, ch: a ? b / a - 1 : null }); });
    }
    rev = `${bar(`ESTIMATE REVISIONS · v${prev.version} (${prev.date}) → v${m.version} (${m.date})`)}
    ${ptgt && tgt && ptgt.value !== tgt.value ? `<p>PRICE TARGET ${fmt$(ptgt.value, 2)} → <b>${fmt$(tgt.value, 2)}</b> <span class="${cls(tgt.value - ptgt.value)}">${pct(tgt.value / ptgt.value - 1, 1)}</span></p>` : ''}
    ${lines.length ? `<div class="scrollx"><table><tr><th>LINE</th><th>PERIOD</th><th class="n">WAS</th><th class="n">NOW</th><th class="n">CHANGE</th></tr>${lines.map(l => `<tr><td>${esc(l.label)}</td><td>${esc(l.period)}</td><td class="n">${fmtM(l.a, l.label)}</td><td class="n">${fmtM(l.b, l.label)}</td><td class="n ${cls(l.ch)}">${isPctRow(l.label) ? ((l.b - l.a) * 1e4).toFixed(0) + ' bps' : pct(l.ch, 1)}</td></tr>`).join('')}</table></div>` : '<p class="muted">NO ESTIMATE CHANGES IN THE CHARTED LINES.</p>'}`;
  }
  return `${head}
  <div class="stats">${stat('VERSION', 'v' + m.version + ' · ' + m.date)}${stat('PRICE TARGET', tgt ? fmt$(tgt.value, 2) : '—')}${stat('LAST PRICE', lm ? fmt$(lm.price, 2) : '—')}${stat('UPSIDE', pct(up, 1), cls(up))}${stat('ESTIMATE PERIODS', P.filter(p => p.est).length + ' / ' + P.length)}</div>
  ${m.note ? `<p class="c">NOTE: ${esc(m.note)}</p>` : ''}
  ${tgt ? `<p class="muted">PRICE TARGET FROM: ${tgt.manual ? 'ENTERED BY YOU' : `"${esc(tgt.label)}" · ${esc(tgt.sheet)}${tgt.cell ? ' ' + tgt.cell : ''}`} — WRONG CELL? SET IT UNDER "CHOOSE WHAT TO CHART".</p>` : ''}
  ${bar('KEY LINES — ' + esc(sheet.name), legend([['ACTUAL', CC.fund], ['ESTIMATE', CC.bench]]).replace('class="lgd"', 'class="lgd inbar"'))}
  <div class="mgrid">${charts || '<p class="muted">PICK LINES TO CHART BELOW.</p>'}</div>
  ${bar('ESTIMATES TABLE')}
  <div class="scrollx"><table><tr><th>LINE</th>${P.map(p => `<th class="n ${p.est ? 'est' : ''}">${esc(p.label)}</th>`).join('')}</tr>
  ${rows.map(r => `<tr><td class="y">${esc(r.label)}</td>${r.values.map((v, i) => `<td class="n ${P[i].est ? 'est' : ''}">${fmtM(v, r.label, r.values)}</td>`).join('')}</tr>`).join('')}</table></div>
  ${rev}
  ${bar('CHOOSE WHAT TO CHART')}
  <form class="f" data-form="modelprefs" data-ticker="${t}" data-id="${m.id}"><div class="row"><div><label>TABLE</label><select name="sheet" id="model-sheet">${m.sheets.map(s => `<option value="${esc(s.name)}" ${s.name === sheet.name ? 'selected' : ''}>${esc(s.name)} (${s.periods[0].label}–${s.periods[s.periods.length - 1].label})</option>`).join('')}</select></div>
  <div><label>PRICE TARGET $ (BLANK = FROM MODEL${m.targets?.length ? ': ' + m.targets.slice(0, 3).map(x => fmt$(x.value, 2)).join(' / ') : ''})</label><input name="target" inputmode="decimal" value="${S.modelPrefs[t]?.targets?.[m.id] ?? ''}"></div></div>
  <label>LINES TO CHART (UP TO 12)</label>
  <div class="picks">${sheet.rows.map(r => `<label class="pick"><input type="checkbox" name="row" value="${esc(r.label)}" ${rows.includes(r) ? 'checked' : ''}><span>${esc(r.label)}</span></label>`).join('')}</div>
  <div class="btns"><button class="key grn">SAVE CHOICES</button>${btn('RESET TO DEFAULT', t + ' MODEL RESET')}${btn('RE-READ FILE', t + ' MODEL REREAD ' + m.version)}</div></form>
  <details><summary class="link">FULL TABLE — ${esc(sheet.name)} (${sheet.rows.length} LINES)</summary><div class="scrollx"><table><tr><th>LINE</th>${P.map(p => `<th class="n ${p.est ? 'est' : ''}">${esc(p.label)}</th>`).join('')}</tr>
  ${sheet.rows.map(r => `<tr><td>${esc(r.label)}</td>${r.values.map((v, i) => `<td class="n ${P[i].est ? 'est' : ''}">${fmtM(v, r.label, r.values)}</td>`).join('')}</tr>`).join('')}</table></div></details>
  ${bar('VERSIONS')}
  ${upload}
  <table><tr><th>VER</th><th>DATE</th><th>FILE</th><th>NOTE</th><th class="n">TARGET</th><th></th></tr>
  ${ms.slice().reverse().map(x => `<tr><td class="y">v${x.version}</td><td>${x.date}</td><td>${esc(x.file)}</td><td>${esc(x.note || '')}</td><td class="n">${modelTarget(x) ? fmt$(modelTarget(x).value, 2) : '—'}</td>
    <td style="white-space:nowrap">${x === m ? '<span class="muted">VIEWING</span> ' : btn('VIEW', t + ' MODEL V ' + x.version)} ${btn('DOWNLOAD', t + ' MODEL FILE ' + x.version)} ${btn('DEL', t + ' MODEL DELETE ' + x.version, 'red')}</td></tr>`).join('')}</table>
  <p class="muted">THE ORIGINAL .XLSX IS KEPT ON THE DEVICE YOU UPLOADED IT FROM${Vault.key ? ' (ENCRYPTED)' : ''}. THE EXTRACTED NUMBERS ARE PART OF YOUR DATA, SO THEY SYNC AND ARE INCLUDED IN BACKUPS.</p>`;
};
SCREENS.MODELS = () => {
  const ts = [...new Set(S.models.map(m => m.ticker))].sort();
  return `<div class="title"><h1>MODELS</h1><span class="sub">EVERY POSITION OR IDEA WITH AN UPLOADED .XLSX MODEL · TO ADD ONE: <span class="y">TICKER MODEL</span></span></div>
  ${ts.length ? `<table><tr><th>TKR</th><th>STATUS</th><th class="n">VERSIONS</th><th>UPDATED</th><th class="n">TARGET</th><th class="n">LAST</th><th class="n">UPSIDE</th><th class="n">TARGET CHANGE</th></tr>
  ${ts.map(t => { const ms = modelsFor(t), m = ms[ms.length - 1], pv = ms[ms.length - 2], tg = modelTarget(m)?.value, ptg = pv && modelTarget(pv)?.value, lm = latestMark(t), up = tg && lm ? tg / lm.price - 1 : null;
    return `<tr data-cmd="${t} MODEL"><td class="y">${t}</td><td class="muted">${S.positions[t]?.status || ''}</td><td class="n">${ms.length}</td><td>${m.date}</td><td class="n">${tg ? fmt$(tg, 2) : '—'}</td><td class="n">${lm ? fmt$(lm.price, 2) : '—'}</td><td class="n ${cls(up)}">${pct(up, 1)}</td><td class="n ${cls(tg && ptg ? tg - ptg : null)}">${tg && ptg ? pct(tg / ptg - 1, 1) : '—'}</td></tr>`; }).join('')}</table>`
    : '<p class="muted">NO MODELS YET. OPEN ANY POSITION OR IDEA AND TAP MODEL, OR TYPE <span class="y">TICKER MODEL</span>.</p>'}`;
};

function perfCharts(H, tot, all) {
  const B = primaryBench(), dates = [H[0].start, ...H.map(p => p.end)];
  let cf = 1, cb = 1;
  const fund = [0, ...H.map(p => (cf *= 1 + p.ret) - 1)];
  const bench = [0, ...H.map(p => cb == null || p.bench == null ? (cb = null) : (cb *= 1 + p.bench) - 1)];
  const hasB = bench.slice(1).some(v => v != null);
  const F = { name: 'FUND', color: CC.fund, values: fund }, Bs = { name: B.name.toUpperCase(), short: B.id, color: CC.bench, values: bench };
  const lines = hasB ? [F, Bs] : [F];
  const note = hasB ? '' : `<p class="muted">BENCHMARK LINE APPEARS ONCE PRICES FOR ${esc(B.mix.map(c => c.ticker).join(', '))} ARE IN THE NIGHTLY FEED (OR THE BENCHMARK USES TICKERS THE FEED DOESN'T CARRY — SEE <span class="link" data-cmd="BMK">BMK</span>).</p>`;
  const per = hasB ? [{ name: 'FUND', color: CC.fund, values: H.map(p => p.ret) }, { name: B.id, color: CC.bench, values: H.map(p => p.bench) }] : [{ name: 'FUND', color: CC.fund, values: H.map(p => p.ret) }];
  const ctr = all.map(t => ({ label: t, value: tot[t], cmd: t + ' POS', tip: [['TOTAL CONTRIBUTION', bps(tot[t]) + ' bps'], ['STATEMENTS HELD', String(H.filter(p => p.rows.some(r => r.ticker === t)).length)]] }))
    .concat([{ label: 'CASH/FEES', value: H.reduce((s, p) => s + p.otherContrib, 0) }]);
  const proxyNote = !hasB ? '' : benchIsTR(B) ? `<p class="muted">BENCHMARK = S&P 500 TOTAL RETURN INDEX (DIVIDENDS REINVESTED), MATCHING HOW YOUR FUND'S RETURN COUNTS DIVIDENDS.</p>`
    : `<p class="muted">BENCHMARK USES PRICE-ONLY CLOSES (DIVIDENDS EXCLUDED — ROUGHLY 0.1%/MONTH LOW FOR STOCKS, MORE FOR BONDS).</p>`;
  return `${bar('CUMULATIVE RETURN — FUND VS ' + esc(B.id), 'GROWTH SINCE ' + H[0].start + ' · HOVER OR TAP FOR VALUES')}
  ${legend(lines.map(s => [s.name, s.color]))}${lineChart(dates, lines)}${note}${proxyNote}
  ${bar('RETURN BY STATEMENT PERIOD', 'TAP A PERIOD FOR DETAIL')}
  ${per.length > 1 ? legend(per.map(s => [s.name, s.color])) : ''}${columnChart(H.map(p => p.end), per, { cmd: d => 'PERF ' + d })}
  ${bar('CUMULATIVE CONTRIBUTION BY POSITION', 'bps OF FUND · SUM OF EVERY STATEMENT · TAP TO OPEN')}
  ${divergeBars(ctr, { head: 'SINCE ' + H[0].start })}`;
}
SCREENS.PERF = ([d]) => {
  const H = history();
  if (!H.length) return `<div class="title"><h1>PERFORMANCE</h1></div><p class="muted">NEEDS AT LEAST ONE STATEMENT WITH OPENING BALANCES, OR TWO STATEMENTS. SEE <span class="link" data-cmd="DATA">DATA</span>.</p>`;
  if (d) {
    const P = H.find(p => p.end === d); if (!P) throw new Error('NO PERIOD ENDING ' + d);
    return `<div class="title"><h1>PERIOD ${P.start} → ${P.end}</h1></div>
    <div class="stats">${stat('START NAV', fmt$(P.nav0))}${stat('END NAV', fmt$(P.nav1))}${stat('NET FLOWS', fmt$(P.flows))}${stat('RETURN', pct(P.ret), cls(P.ret))}${stat(esc(primaryBench().id), pct(P.bench), cls(P.bench))}${stat('EXCESS', P.bench == null ? '—' : pct(P.ret - P.bench), cls(P.ret - P.bench))}</div>
    ${bar('CONTRIBUTION BY POSITION', 'bps OF FUND · TAP A BAR TO OPEN THE POSITION')}
    ${divergeBars(P.rows.filter(r => Math.abs(r.contrib) >= 5e-6 || r.actions.length).map(r => ({ label: r.ticker, value: r.contrib, cmd: r.ticker + ' POS', tip: [['P&L', fmt$(r.pnl)], ['CONTRIBUTION', bps(r.contrib) + ' bps'], ['WEIGHT', pct(r.w0, 1) + ' → ' + pct(r.w1, 1)]].concat(r.actions.length ? [['ACTIONS', r.actions.join(', ')]] : []) })).concat([{ label: 'CASH/FEES', value: P.otherContrib }]), { head: P.end })}
    <div class="scrollx"><table><tr><th>TKR</th><th class="n">WT START</th><th class="n">WT END</th><th class="n">MV START</th><th class="n">BUYS</th><th class="n">SELLS</th><th class="n">INCOME</th><th class="n">MV END</th><th class="n">P&L</th><th class="n">CTR bps</th><th>ACTIONS</th></tr>
    ${P.rows.map(r => `<tr data-cmd="${r.ticker} POS"><td class="y">${r.ticker}</td><td class="n">${pct(r.w0, 1)}</td><td class="n">${pct(r.w1, 1)}</td><td class="n">${fmt$(r.mv0)}</td><td class="n">${fmt$(r.buys)}</td><td class="n">${fmt$(r.sells)}</td><td class="n">${fmt$(r.income)}</td><td class="n">${fmt$(r.mv1)}</td><td class="n ${cls(r.pnl)}">${fmt$(r.pnl)}</td><td class="n ${cls(r.contrib)}">${bps(r.contrib)}</td><td>${r.actions.map(act).join('')}</td></tr>`).join('')}
    <tr><td class="muted">CASH/FEES</td><td colspan="7"></td><td class="n ${cls(P.other)}">${fmt$(P.other)}</td><td class="n ${cls(P.otherContrib)}">${bps(P.otherContrib)}</td><td></td></tr>
    <tr><td class="y">FUND</td><td colspan="7"></td><td class="n ${cls(P.fundPnl)}">${fmt$(P.fundPnl)}</td><td class="n ${cls(P.ret)}">${bps(P.ret)}</td><td></td></tr></table></div>`;
  }
  const twr = chain(H.map(p => p.ret)), bt = chain(H.map(p => p.bench));
  const yrs = Math.max(days(H[0].start, H[H.length - 1].end) / 365.25, 1e-9);
  const ann = yrs >= 1 ? Math.pow(1 + twr, 1 / yrs) - 1 : null;
  const all = [...new Set(H.flatMap(p => p.rows.map(r => r.ticker)))];
  const tot = {}; H.forEach(p => p.rows.forEach(r => tot[r.ticker] = (tot[r.ticker] || 0) + r.contrib));
  all.sort((a, b) => tot[b] - tot[a]);
  const cols = H.slice().reverse();
  return `<div class="title"><h1>PERFORMANCE</h1><span class="sub">TIME-WEIGHTED · MODIFIED DIETZ PER STATEMENT · BENCHMARK: ${esc(primaryBench().name)}</span></div>
  <div class="stats">${stat('SINCE ' + H[0].start, pct(twr), cls(twr))}${stat(esc(primaryBench().id), pct(bt), cls(bt))}${stat('EXCESS', bt == null ? '—' : pct(twr - bt), cls(twr - bt))}${stat('ANNUALIZED', ann == null ? '<1Y' : pct(ann), cls(ann))}${stat('PERIODS', H.length)}${stat('HIT RATE VS BMK', H.filter(p => p.bench != null).length ? Math.round(H.filter(p => p.bench != null && p.ret > p.bench).length / H.filter(p => p.bench != null).length * 100) + '%' : '—')}</div>
  ${perfCharts(H, tot, all)}
  ${bar('CONTRIBUTION MATRIX (bps) — EVERY STATEMENT', 'I=INITIATE A=ADD T=TRIM X=EXIT')}
  <div class="scrollx"><table><tr><th>TKR</th><th class="n">TOTAL</th>${cols.map(p => `<th class="n link" data-cmd="PERF ${p.end}">${p.end.slice(2, 7)}</th>`).join('')}</tr>
  ${all.map(t => `<tr><td class="y link" data-cmd="${t} POS">${t}</td><td class="n ${cls(tot[t])}"><b>${bps(tot[t])}</b></td>${cols.map(p => { const r = p.rows.find(x => x.ticker === t); return `<td class="cell-c ${r ? cls(r.contrib) : 'muted'}">${r ? bps(r.contrib) + r.actions.map(act).join('') : '·'}</td>`; }).join('')}</tr>`).join('')}
  <tr><td class="muted">CASH/FEES</td><td class="n">${bps(H.reduce((s, p) => s + p.otherContrib, 0))}</td>${cols.map(p => `<td class="cell-c muted">${bps(p.otherContrib)}</td>`).join('')}</tr>
  <tr><td class="y">FUND</td><td></td>${cols.map(p => `<td class="cell-c ${cls(p.ret)}"><b>${bps(p.ret)}</b></td>`).join('')}</tr>
  <tr><td class="muted">${esc(primaryBench().id)}</td><td></td>${cols.map(p => `<td class="cell-c muted">${bps(p.bench)}</td>`).join('')}</tr></table></div>
  ${bar('PERIODS')}
  <div class="scrollx"><table><tr><th>PERIOD END</th><th class="n">NAV</th><th class="n">NET FLOWS</th><th class="n">P&L</th><th class="n">RETURN</th><th class="n">BMK</th><th class="n">EXCESS</th><th class="n">CUM</th></tr>
  ${(() => { let c = 1; return H.map(p => { c *= 1 + p.ret; return { p, c: c - 1 }; }).reverse().map(({ p, c }) => `<tr data-cmd="PERF ${p.end}"><td>${p.end}</td><td class="n">${fmt$(p.nav1)}</td><td class="n">${fmt$(p.flows)}</td><td class="n ${cls(p.fundPnl)}">${fmt$(p.fundPnl)}</td><td class="n ${cls(p.ret)}">${pct(p.ret)}</td><td class="n">${pct(p.bench)}</td><td class="n ${cls(p.bench == null ? null : p.ret - p.bench)}">${p.bench == null ? '—' : pct(p.ret - p.bench)}</td><td class="n ${cls(c)}">${pct(c)}</td></tr>`).join(''); })()}</table></div>
  <p class="muted">NOTE: MULTI-PERIOD POSITION TOTALS ARE SUMMED PERIOD CONTRIBUTIONS (STANDARD APPROXIMATION); FUND RETURN IS GEOMETRICALLY LINKED.</p>`;
};

function decTable(ds, compact) {
  return `<div class="scrollx"><table><tr><th>DATE</th>${compact ? '' : '<th>TKR</th>'}<th>ACTION</th><th class="n">QTY</th><th class="n">PRICE</th><th class="n">NOW</th><th class="n">MOVE</th><th class="n">VS BMK</th><th class="n">$ IMPACT</th><th>WHY</th></tr>
  ${ds.map(d => { const s = scoreDecision(d); const r = S.rationales[d.id];
    return `<tr data-cmd="WHY ${d.id}"><td style="white-space:nowrap">${d.date}</td>${compact ? '' : `<td class="y">${d.ticker}</td>`}<td style="white-space:nowrap">${act(d.action)} ${d.action}</td><td class="n">${fmtN(d.qty, 0)}</td><td class="n">${fmt$(d.price, 2)}</td><td class="n">${s.pNow != null ? fmt$(s.pNow, 2) : '—'}</td><td class="n">${pct(s.move, 1)}</td><td class="n ${cls(s.rel)}">${pct(s.rel, 1)}</td><td class="n ${cls(s.impact)}">${fmt$(s.impact)}</td><td>${r ? '<span class="up">✓</span> <span class="muted">' + esc(r.text.slice(0, 40)) + (r.text.length > 40 ? '…' : '') + '</span>' : strict(d.ticker) ? '<span class="flag">UNEXPLAINED</span>' : '<span class="muted">— (TAP TO ADD)</span>'}</td></tr>`; }).join('')}</table></div>`;
}
SCREENS.DECS = () => {
  const ds = history().flatMap(p => p.decisions).sort((a, b) => b.date.localeCompare(a.date));
  const by = {};
  for (const d of ds) { const s = scoreDecision(d); const g = by[d.action] ||= { n: 0, scored: 0, good: 0, impact: 0, rel: [], }; g.n++; if (s.pNow != null) { g.scored++; g.good += s.good ? 1 : 0; g.impact += s.impact; if (s.rel != null) g.rel.push(s.rel); } }
  const unexpl = ds.filter(d => !S.rationales[d.id] && strict(d.ticker)).length;
  return `<div class="title"><h1>DECISION LEDGER</h1><span class="sub">EVERY TRADE, SCORED FROM ITS PRICE TO TODAY'S LAST MARK · TRIM/EXIT SCORE POSITIVE IF THE STOCK FELL AFTERWARD</span></div>
  <div class="stats">${stat('DECISIONS', ds.length)}${stat('UNEXPLAINED', unexpl, unexpl ? 'dn' : 'up')}</div>
  ${bar('SCORECARD BY ACTION')}
  <table><tr><th>ACTION</th><th class="n">COUNT</th><th class="n">HIT RATE</th><th class="n">AVG VS BMK</th><th class="n">$ IMPACT TO DATE</th></tr>
  ${['INITIATE', 'ADD', 'TRIM', 'EXIT'].map(a => { const g = by[a]; if (!g) return `<tr><td>${act(a)} ${a}</td><td class="n">0</td><td colspan="3"></td></tr>`; const avg = g.rel.length ? g.rel.reduce((s, x) => s + x, 0) / g.rel.length : null;
    return `<tr><td>${act(a)} ${a}</td><td class="n">${g.n}</td><td class="n">${g.scored ? Math.round(g.good / g.scored * 100) + '%' : '—'}</td><td class="n ${cls(avg)}">${pct(avg, 1)}</td><td class="n ${cls(g.impact)}">${fmt$(g.impact)}</td></tr>`; }).join('')}</table>
  ${bar('ALL DECISIONS', 'TAP A ROW TO RECORD WHY')}
  ${ds.length ? decTable(ds, false) : '<p class="muted">NO TRADES YET — IMPORT A STATEMENT IN DATA.</p>'}
  <p class="muted">$ IMPACT = SHARES × (LAST MARK − TRADE PRICE), SIGN-FLIPPED FOR SELLS. LAST MARK = LATEST NIGHTLY CLOSE${feedInfo.quotes ? ' (' + feedInfo.quotes + ')' : ''}, SO EXITS AND TRIMS KEEP BEING SCORED AFTER THE STOCK LEAVES YOUR STATEMENTS.</p>`;
};
const QUICK_REASONS = ['THESIS PLAYING OUT', 'THESIS WEAKENING', 'VALUATION', 'REBALANCE / SIZING', 'NEW CAPITAL', 'NEED CASH', 'TAX', 'RISK REDUCTION'];
SCREENS.WHY = ([id, ...rest]) => {
  if (rest.length) {
    const text = rest.join(' ');
    if (QUICK_REASONS.includes(text)) { S.rationales[history().flatMap(p => p.decisions).find(x => String(x.id).toUpperCase() === id).id] = { text, date: today(), quick: true }; save(); status('SAVED: ' + text); go('BACK'); return false; }
  }
  const d = history().flatMap(p => p.decisions).find(x => String(x.id).toUpperCase() === id);
  if (!d) throw new Error('TRADE NOT FOUND');
  const r = S.rationales[d.id], th = currentThesis(d.ticker);
  return `<div class="title"><h1>${d.ticker} — ${d.action} ${fmtN(d.qty, 0)} @ ${fmt$(d.price, 2)}</h1><span class="sub">${d.date}</span></div>
  ${th ? `<div class="field"><div class="k">THESIS AT THE TIME OF RECORDING (v${th.version}, CONVICTION ${th.conviction})</div><div class="v">${esc(th.thesis)}</div></div>` : ''}
  <label class="muted">ONE TAP:</label><div class="btns">${QUICK_REASONS.map(q => btn(q, 'WHY ' + d.id + ' ' + q)).join('')}</div>
  <form class="f" data-form="why" data-id="${esc(d.id)}"><label>OR IN YOUR OWN WORDS — WHY DID YOU MAKE THIS TRADE? (SIZING, VALUATION, THESIS CHANGE, RISK, CASH NEED…)</label><textarea name="text" required autofocus>${esc(r?.text || '')}</textarea>
  <div class="btns"><button class="key grn">SAVE</button>${btn('CANCEL', 'BACK', 'red')}</div></form>`;
};

SCREENS.BMK = () => `
<div class="title"><h1>BENCHMARKS</h1><span class="sub">PRIMARY BENCHMARK DRIVES PERF AND DECISION SCORING</span></div>
<table><tr><th>ID</th><th>NAME</th><th>MIX (REBALANCED EACH PERIOD)</th><th>DATA</th><th></th></tr>
${S.benchmarks.map(b => `<tr><td class="y">${esc(b.id)}</td><td>${esc(b.name)}</td><td>${b.mix.map(c => `${esc(c.ticker)} ${(c.weight * 100).toFixed(0)}%`).join(' / ')}</td><td>${!b.mix.every(c => benchSeries(c.ticker)) ? '<span class="flag">NO PRICES — RELOAD THE APP</span>' : benchIsTR(b) ? '<span class="up">OK · TOTAL RETURN</span>' : usesProxy(b) ? '<span class="c">OK · S&P INDEX, EX-DIVIDENDS</span>' : '<span class="up">OK · PRICE ONLY</span>'}</td>
<td>${b.id === S.primaryBench ? '<span class="verdict STRENGTHENED">PRIMARY</span>' : btn('MAKE PRIMARY', 'BMK PRIMARY ' + b.id) + ' ' + btn('DEL', 'BMK DELETE ' + b.id, 'red')}</td></tr>`).join('')}</table>
${bar('NEW CUSTOM BENCHMARK')}
<form class="f" data-form="bmk"><div class="row"><div><label>ID (SHORT)</label><input name="id" required placeholder="6040" autocapitalize="characters"></div><div><label>NAME</label><input name="name" required placeholder="60/40 SPY/AGG"></div></div>
<label>COMPONENTS — TICKER WEIGHT, COMMA SEPARATED</label><input name="mix" required placeholder="SPY 60, AGG 40" autocapitalize="characters">
<div class="btns"><button class="key grn">ADD BENCHMARK</button></div></form>
<p class="muted">PRICES ARRIVE NIGHTLY (DIVIDEND-ADJUSTED, SO BENCHMARKS ARE TOTAL RETURN). THE FEED CARRIES A FIXED, WHOLE-MARKET LIST — NEVER YOUR HOLDINGS. ${Object.keys(FEEDP).length ? 'AVAILABLE NOW: ' + Object.keys(FEEDP).filter(k => !k.includes(':')).sort().join(' ') + (FEEDP['TR:SP500'] ? ' · S&P 500 TOTAL RETURN INDEX (USED FOR SPY/VOO/IVV)' : '') + '. OTHER ETFS ARE PRICE-ONLY (EXCLUDE DIVIDENDS).' : 'NO PRICES LOADED YET.'}</p>`;

SCREENS.CNST = () => {
  const ts = tickers().filter(t => S.positions[t].status !== 'CLOSED');
  const noThesis = ts.filter(t => strict(t) && !currentThesis(t));
  const stale = ts.filter(reviewDue);
  const uncovered = ts.filter(t => tierOf(t) === 'UNCOVERED');
  const ds = history().flatMap(p => p.decisions);
  const unexpl = ds.filter(d => !S.rationales[d.id] && strict(d.ticker));
  const pastE = S.events.filter(e => e.date < today() && days(e.date, today()) < 365);
  const noPre = pastE.filter(e => !e.pre?.expect), noPost = pastE.filter(e => !e.post?.what);
  const catOD = S.catalysts.filter(isOverdue);
  const catHit = S.catalysts.filter(c => c.status === 'HIT').length, catMiss = S.catalysts.filter(c => c.status === 'MISSED').length;
  const slipped = S.catalysts.filter(c => c.slips).sort((a, b) => b.slips - a.slips);
  const drift = ts.map(t => ({ t, n: thesesFor(t).length - 1 })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
  // conviction vs outcome
  const H = history(), byC = {};
  for (const P of H) for (const r of P.rows) { const th = S.theses.filter(x => x.ticker === r.ticker && x.date <= P.start).sort((a, b) => b.version - a.version)[0] || thesesFor(r.ticker)[0]; const key = th?.conviction || (tierOf(r.ticker) === 'PASSIVE' ? 'P' : 'U'); const g = byC[key] ||= { c: 0, n: 0 }; g.c += r.contrib; g.n++; }
  const line = (label, arr, fmtr) => `<tr><td>${label}</td><td class="n ${arr.length ? 'dn' : 'up'}">${arr.length}</td><td>${arr.slice(0, 12).map(fmtr).join(' ')}</td></tr>`;
  return `<div class="title"><h1>CONSISTENCY SCORECARD</h1><span class="sub">ARE YOU DOING WHAT YOU SAID YOU WOULD?</span></div>
  ${bar('PROCESS GAPS')}
  <table><tr><th>CHECK</th><th class="n">#</th><th>ITEMS</th></tr>
  ${line('FULL/QUICK POSITIONS WITHOUT A THESIS', noThesis, t => `<span class="link" data-cmd="QUICK ${t}">${t}</span>`)}
  ${line('REVIEW OVERDUE (FULL 90D · QUICK 180D)', stale, t => `<span class="link" data-cmd="${t} RVW">${t}</span>`)}
  ${line('TRADES WITHOUT A RATIONALE', unexpl, d => `<span class="link" data-cmd="WHY ${d.id}">${d.ticker} ${ACT_CODE[d.action]} ${d.date.slice(5)}</span>`)}
  ${line('EARNINGS WITHOUT PREP (12M)', noPre, e => `<span class="link" data-cmd="${e.ticker} EARN ${e.id}">${e.ticker} ${e.date.slice(5)}</span>`)}
  ${line('EARNINGS WITHOUT DEBRIEF (12M)', noPost, e => `<span class="link" data-cmd="${e.ticker} EARN ${e.id}">${e.ticker} ${e.date.slice(5)}</span>`)}
  ${line('CATALYSTS OVERDUE (RESOLVE OR DELAY)', catOD, c => `<span class="link" data-cmd="CAT ${c.id}">${c.ticker} ${whenLabel(c)}</span>`)}</table>
  ${bar('CATALYST DISCIPLINE', `<span class="link" data-cmd="CATS">OPEN TRACKER</span>`)}
  <div class="stats">${stat('HIT RATE', catHit + catMiss ? Math.round(catHit / (catHit + catMiss) * 100) + '%' : '—')}${stat('HIT / MISSED', catHit + ' / ' + catMiss)}${stat('AVG SLIPS PER CATALYST', S.catalysts.length ? (S.catalysts.reduce((s, c) => s + (c.slips || 0), 0) / S.catalysts.length).toFixed(2) : '—')}</div>
  ${slipped.length ? '<p>MOST-SLIPPED: ' + slipped.slice(0, 8).map(c => `<span class="tag link" data-cmd="CAT ${c.id}">${c.ticker} ↻${c.slips} ${esc(c.title.slice(0, 30))}</span>`).join(' ') + '</p><p class="muted">REPEATED SLIPS ON THE SAME NAME ARE AN EARLY SIGN THE THESIS IS DECAYING. CHECK THEM AGAINST YOUR KILL CRITERIA.</p>' : ''}
  <p class="muted">NOT COUNTED AS GAPS: ${uncovered.length} UNCOVERED${uncovered.length ? ' (<span class="link" data-cmd="TRIAGE">TRIAGE</span>)' : ''} · ${ts.filter(t => tierOf(t) === 'PASSIVE').length} PASSIVE. COVERAGE: ${['FULL', 'QUICK', 'PASSIVE', 'UNCOVERED'].map(x => x + ' ' + ts.filter(t => tierOf(t) === x).length).join(' · ')}</p>
  ${bar('CONVICTION VS. OUTCOME', 'AVG CONTRIBUTION PER POSITION-PERIOD')}
  <table><tr><th>CONVICTION</th><th class="n">POSITION-PERIODS</th><th class="n">AVG bps</th><th class="n">TOTAL bps</th></tr>
  ${[5, 4, 3, 2, 1, 'P', 'U'].map(c => byC[c] ? `<tr><td class="conv">${c === 'P' ? 'PASSIVE' : c === 'U' ? 'NO CONVICTION SET' : conv(c)}</td><td class="n">${byC[c].n}</td><td class="n ${cls(byC[c].c / byC[c].n)}">${bps(byC[c].c / byC[c].n)}</td><td class="n ${cls(byC[c].c)}">${bps(byC[c].c)}</td></tr>` : '').join('') || '<tr><td colspan="4" class="muted">NEEDS STATEMENT HISTORY.</td></tr>'}</table>
  ${bar('THESIS DRIFT', 'REVISIONS SINCE UNDERWRITING')}
  ${drift.length ? drift.map(x => `<span class="tag link" data-cmd="${x.t} THES">${x.t} ×${x.n}</span>`).join(' ') : '<p class="muted">NO REVISIONS YET.</p>'}`;
};

SCREENS.DATA = () => `
<div class="title"><h1>DATA</h1><span class="sub">STORED ON THIS DEVICE${Sync.conf ? ' · SYNCED (ENCRYPTED)' : ' ONLY'}</span></div>
${bar('IMPORT STATEMENT', 'JSON PREPARED BY CLAUDE FROM YOUR BAIRD STATEMENTS')}
<p>UPLOAD BAIRD STATEMENTS TO CLAUDE → RECEIVE A <span class="y">statement-YYYY-MM.json</span> → IMPORT IT HERE. RE-IMPORTING THE SAME PERIOD REPLACES IT.</p>
<input type="file" id="f-import" accept=".json,application/json" multiple>
${S.statements.length ? `<table><tr><th>PERIOD END</th><th>SOURCE</th><th class="n">NAV</th><th class="n">HOLDINGS</th><th class="n">TRADES</th><th>IMPORTED</th><th></th></tr>
${statementsSorted().map(s => `<tr><td class="y">${s.periodEnd}</td><td>${esc(s.source || '—')}</td><td class="n">${fmt$(s.nav)}</td><td class="n">${s.holdings.length}</td><td class="n">${(s.transactions || []).length}</td><td class="muted">${(s.importedAt || '').slice(0, 10) || '—'}</td><td>${btn('DELETE', 'DATA DELSTMT ' + s.periodEnd, 'red')}</td></tr>`).join('')}</table>
<div class="btns">${btn('DELETE ALL STATEMENTS (KEEP MY NOTES)', 'DATA DELSTMT ALL', 'red')}</div>` : '<p class="muted">NO STATEMENTS LOADED.</p>'}
${bar('BACKUP & RESTORE', 'LAST BACKUP: ' + (S.lastBackup || 'NEVER'))}
<p>SAVE BACKUPS TO iCLOUD DRIVE (FILES APP). DO THIS AFTER EVERY SESSION OF WRITING.</p>
<p>${Vault.key ? '<span class="up">BACKUPS ARE ENCRYPTED WITH YOUR PASSPHRASE.</span>' : '<span class="flag">BACKUPS ARE NOT ENCRYPTED.</span> SET A PASSPHRASE IN <span class="link" data-cmd="LOCK">LOCK</span> FIRST.'}</p>
<div class="btns">${btn('BACKUP NOW', 'DATA BACKUP', 'grn')}</div>
<form class="f"><div class="row"><div><label>PASSPHRASE OF THE BACKUP (IF ENCRYPTED)</label><input type="password" id="restore-pass" autocomplete="off"></div>
<div><label>&nbsp;</label><label class="key sm yel" style="display:inline-block;margin:0">RESTORE FROM FILE<input type="file" id="f-restore" accept=".json,application/json" style="display:none"></label></div></div></form>
${bar('SECURITY', Vault.key ? 'ENCRYPTED · AUTO-LOCK ON' : 'NOT ENCRYPTED')}
<div class="btns">${btn('PASSPHRASE & LOCK SETTINGS', 'LOCK')}${btn('SYNC ACROSS DEVICES', 'SYNC')}</div>
${bar('SETTINGS')}
<form class="f" data-form="settings"><div class="row"><div><label>FUND NAME</label><input name="name" value="${esc(S.fund.name)}"></div><div><label>INCEPTION</label><input name="inception" type="date" value="${S.fund.inception}"></div></div>
<div class="btns"><button class="key grn">SAVE</button></div></form>
${bar('DANGER ZONE')}
<div class="btns">${btn('ERASE ALL DATA', 'DATA ERASE', 'red')}</div>`;

SCREENS.LOCK = ([sub]) => {
  if (sub === 'NOW') { if (Vault.key) { lockNow(); return false; } }
  if (!Vault.key) return `<div class="title"><h1>SECURITY</h1><span class="sub">ENCRYPT EVERYTHING ON THIS iPAD WITH A PASSPHRASE</span></div>
  <p>WITH A PASSPHRASE SET: YOUR DATA IS STORED ENCRYPTED (AES-256), BACKUPS ARE ENCRYPTED, AND THE APP LOCKS AFTER ${AUTOLOCK_MIN} MIN IDLE OR 5 MIN IN THE BACKGROUND.</p>
  <p class="flag">THERE IS NO RECOVERY. IF YOU FORGET THE PASSPHRASE, THE DATA AND BACKUPS CANNOT BE OPENED BY ANYONE, INCLUDING YOU. STORE IT IN A PASSWORD MANAGER (E.G. iCLOUD KEYCHAIN / PASSWORDS APP).</p>
  <form class="f" data-form="setpass"><div class="row"><div><label>NEW PASSPHRASE (10+ CHARACTERS)</label><input type="password" name="p1" autocomplete="new-password" required></div><div><label>REPEAT</label><input type="password" name="p2" autocomplete="new-password" required></div></div>
  <label><input type="checkbox" name="ack" value="1" style="width:auto"> I UNDERSTAND A FORGOTTEN PASSPHRASE CANNOT BE RECOVERED</label>
  <div class="btns"><button class="key grn">ENCRYPT MY DATA</button></div></form>`;
  return `<div class="title"><h1>SECURITY</h1><span class="sub up">ENCRYPTED · AUTO-LOCK AFTER ${AUTOLOCK_MIN} MIN IDLE</span></div>
  <div class="btns">${btn('LOCK NOW', 'LOCK NOW', 'grn')}</div>
  ${bar('CHANGE PASSPHRASE')}
  <form class="f" data-form="setpass"><div class="row"><div><label>CURRENT PASSPHRASE</label><input type="password" name="cur" required autocomplete="current-password"></div><div><label>NEW PASSPHRASE</label><input type="password" name="p1" required autocomplete="new-password"></div><div><label>REPEAT</label><input type="password" name="p2" required autocomplete="new-password"></div></div>
  <input type="hidden" name="ack" value="1"><div class="btns"><button class="key yel">CHANGE</button></div></form>
  ${bar('REMOVE ENCRYPTION')}
  <form class="f" data-form="rmpass"><label>CURRENT PASSPHRASE</label><input type="password" name="cur" required autocomplete="current-password"><div class="btns"><button class="key red">DECRYPT AND REMOVE PASSPHRASE</button></div></form>`;
};
SCREENS.SYNC = ([sub]) => {
  if (sub === 'NOW') { Sync.sync().then(() => { if (current.startsWith('SYNC')) go('SYNC', false); status(Sync.detail || ''); }); return false; }
  if (['MERGE', 'LOCAL', 'REMOTE'].includes(sub)) {
    if (sub === 'LOCAL' && !confirm('OVERWRITE THE CLOUD COPY WITH THIS DEVICE? CHANGES MADE ONLY ON THE OTHER DEVICE WILL BE LOST.')) return false;
    if (sub === 'REMOTE' && !confirm('REPLACE THIS DEVICE WITH THE CLOUD COPY? CHANGES MADE ONLY ON THIS DEVICE WILL BE LOST.')) return false;
    Sync.resolve(sub).then(() => { go('SYNC', false); status(Sync.state === 'OK' ? 'SYNCED' : Sync.detail); }); return false;
  }
  if (sub === 'DISCONNECT') { if (!confirm('DISCONNECT THIS DEVICE FROM SYNC? YOUR LOCAL DATA AND THE CLOUD COPY ARE BOTH KEPT.')) return false; Sync.disconnect(); }
  const head = `<div class="title"><h1>SYNC</h1><span class="sub">END-TO-END ENCRYPTED · VIA A PRIVATE GITHUB REPOSITORY</span></div>`;
  if (!Vault.key) return head + `<p>SYNC UPLOADS ONLY ENCRYPTED DATA, SO A PASSPHRASE IS REQUIRED FIRST.</p><div class="btns">${btn('SET A PASSPHRASE', 'LOCK', 'grn')}</div>
    <p class="muted">USE THE SAME PASSPHRASE ON EVERY DEVICE.</p>`;
  if (!Sync.conf) return head + `
  <p>YOUR DATA IS ENCRYPTED ON THIS DEVICE BEFORE UPLOAD. GITHUB STORES ONLY SCRAMBLED BYTES IT CANNOT READ. EVERY SYNC IS KEPT AS AN ENCRYPTED VERSION YOU CAN ROLL BACK TO.</p>
  ${bar('ONE-TIME SETUP (≈5 MIN)')}
  <pre class="help">${esc(`1. GITHUB → NEW REPOSITORY → name it  fund-terminal-data  → choose PRIVATE → Create.
2. GITHUB → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
     Repository access:   Only select repositories → fund-terminal-data
     Permissions:         Repository permissions → Contents → Read and write   (nothing else)
     Expiration:          up to 1 year — put a reminder in your calendar to renew it
3. Copy the token and paste it below. Store it in your password manager too; you'll need it for each device.
4. Use the SAME passphrase on every device. Connect the device that has your data first.`)}</pre>
  <form class="f" data-form="syncconnect"><div class="row">
    <div><label>PRIVATE REPOSITORY (OWNER/NAME)</label><input name="repo" required placeholder="yourname/fund-terminal-data" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
    <div><label>NAME THIS DEVICE</label><input name="device" required placeholder="IPAD / MAC" autocapitalize="characters"></div></div>
    <label>GITHUB FINE-GRAINED TOKEN (STORED ENCRYPTED ON THIS DEVICE)</label><input name="token" type="password" required autocomplete="off">
    <label>YOUR FUND TERMINAL PASSPHRASE</label><input name="pass" type="password" required autocomplete="current-password">
    <div class="btns"><button class="key grn">CONNECT & SYNC</button></div></form>`;
  const c = Sync.conf, p = Sync.pending;
  const sum = x => `${Object.keys(x.positions || {}).length} POSITIONS · ${(x.theses || []).length} THESIS VERSIONS · ${(x.journal || []).length} JOURNAL · ${(x.statements || []).length} STATEMENTS`;
  const when = m => m?.updated ? m.updated.replace('T', ' ').slice(0, 16) + (m.device ? ' ON ' + esc(m.device) : '') : 'UNKNOWN';
  return head + `
  <div class="stats">${stat('STATUS', Sync.state, Sync.state === 'OK' ? 'up' : ['ERROR', 'CONFLICT', 'PASSPHRASE'].includes(Sync.state) ? 'dn' : '')}${stat('LAST SYNC', Sync.lastOk ? Sync.lastOk.toTimeString().slice(0, 8) : '—')}${stat('THIS DEVICE', esc(c.device))}${stat('REPOSITORY', esc(c.owner + '/' + c.repo) + ' <span class="muted">(PRIVATE)</span>')}</div>
  ${Sync.detail ? `<p class="${Sync.state === 'OK' ? 'muted' : 'flag'}">${esc(Sync.detail)}</p>` : ''}
  ${Sync.state === 'PASSPHRASE' ? `${bar('PASSPHRASE NEEDED')}<p>THE PASSPHRASE WAS SET OR CHANGED ON ANOTHER DEVICE. ENTER IT ONCE; THIS DEVICE WILL SWITCH TO IT.</p>
    <form class="f" data-form="syncpass"><label>PASSPHRASE FROM YOUR OTHER DEVICE</label><input name="pass" type="password" required autocomplete="current-password"><div class="btns"><button class="key grn">CONTINUE</button></div></form>` : ''}
  ${p ? `${bar('CONFLICT — BOTH DEVICES CHANGED')}
    <table><tr><th></th><th>LAST CHANGE</th><th>CONTENTS</th></tr>
    <tr><td class="y">THIS DEVICE</td><td>${when(S.meta)}</td><td>${sum(S)}</td></tr>
    <tr><td class="y">CLOUD COPY</td><td>${when(p.R.meta)}</td><td>${sum(p.R)}</td></tr></table>
    <div class="btns">${btn('MERGE BOTH (RECOMMENDED)', 'SYNC MERGE', 'grn')}${btn('KEEP THIS DEVICE', 'SYNC LOCAL')}${btn('KEEP CLOUD COPY', 'SYNC REMOTE')}</div>
    <p class="muted">MERGE KEEPS EVERY THESIS VERSION, REVIEW, JOURNAL ENTRY, EVENT AND STATEMENT FROM BOTH SIDES. WHERE THE SAME ITEM WAS EDITED ON BOTH, THIS DEVICE'S EDIT WINS. ITEMS DELETED ON ONE DEVICE MAY REAPPEAR.</p>` : ''}
  <div class="btns">${btn('SYNC NOW', 'SYNC NOW', 'grn')}${btn('DISCONNECT THIS DEVICE', 'SYNC DISCONNECT', 'red')}</div>
  <p class="muted">SYNCS ON OPEN, EVERY 3 MIN WHILE OPEN, ~20 SEC AFTER A CHANGE, AND WHEN YOU LEAVE THE APP. WORKS OFFLINE — CHANGES UPLOAD WHEN YOU'RE BACK ONLINE. IF THE TOKEN EXPIRES: DISCONNECT, MAKE A NEW TOKEN, RECONNECT.</p>`;
};
SCREENS.NAME = (a, raw) => { S.fund.name = raw.replace(/^\s*NAME\s+/i, '').toUpperCase() || S.fund.name; save(); paintHeader(); return SCREENS.PORT(); };

// ---------- actions with side effects (return false = no navigation) ----------
const _DATA = SCREENS.DATA;
SCREENS.DATA = ([sub, arg]) => {
  if (sub === 'BACKUP') { backup(); return false; }
  if (sub === 'DELSTMT' && arg) {
    const ends = arg === 'ALL' ? S.statements.map(s => s.periodEnd) : S.statements.filter(s => s.periodEnd === arg).map(s => s.periodEnd);
    if (!ends.length) throw new Error('NO STATEMENT ' + arg);
    const what = arg === 'ALL' ? `ALL ${ends.length} STATEMENTS` : 'THE STATEMENT ENDING ' + arg;
    if (!confirm(`DELETE ${what}? THESES, REVIEWS, JOURNAL AND CATALYSTS ARE KEPT. POSITIONS THAT ONLY CAME FROM ${arg === 'ALL' ? 'THEM' : 'IT'} ARE REMOVED.`)) return false;
    const dropped = deleteStatements(ends); save(); paintHeader();
    go('DATA', false); status(`DELETED ${what}${dropped ? ' · ' + dropped + ' UNUSED POSITIONS REMOVED' : ''}`);
    return false;
  }
  if (sub === 'ERASE') {
    if (confirm('ERASE EVERYTHING ON THIS DEVICE? MAKE A BACKUP FIRST.') && confirm('ARE YOU SURE?')) { S = emptyState(); Sync.disconnect(); Vault.key = null; save({ quiet: true }); paintHeader(); status('ALL DATA ERASED'); return SCREENS.PORT(); }
    return false;
  }
  return _DATA();
};
const _BMK = SCREENS.BMK;
SCREENS.BMK = ([sub, id]) => {
  if (sub === 'PRIMARY' && S.benchmarks.some(b => b.id === id)) { S.primaryBench = id; save(); }
  if (sub === 'DELETE' && id !== S.primaryBench) { S.benchmarks = S.benchmarks.filter(b => b.id !== id); save(); }
  return _BMK();
};
const _STAT = SCREENS.STAT;
SCREENS.STAT = ([t, sub]) => {
  if (sub === 'DELETE') {
    need(t);
    if (!confirm('DELETE ' + t + ' AND ALL ITS THESES, REVIEWS AND EVENTS? (STATEMENT DATA IS KEPT)')) return false;
    delete S.positions[t];
    S.theses = S.theses.filter(x => x.ticker !== t); S.reviews = S.reviews.filter(x => x.ticker !== t); S.events = S.events.filter(x => x.ticker !== t); S.catalysts = S.catalysts.filter(x => x.ticker !== t);
    save(); status(t + ' DELETED'); return SCREENS.PORT();
  }
  return _STAT([t]);
};
const _EARN = SCREENS.EARN;
SCREENS.EARN = ([t, id, sub]) => {
  if (sub === 'DELETE') { if (!confirm('DELETE THIS EVENT?')) return false; S.events = S.events.filter(e => e.id.toUpperCase() !== id); save(); return SCREENS.EVTS([]); }
  return _EARN([t, id]);
};
SCREENS.DEMO = () => {
  if (S.statements.length || tickers().length) { status('DEMO ONLY LOADS INTO AN EMPTY FUND (DATA > ERASE FIRST)', true); return false; }
  S = buildDemo(); save(); paintHeader(); status('DEMO DATA LOADED — FICTIONAL TICKERS. ERASE IT IN DATA WHEN YOU START FOR REAL.');
  return SCREENS.PORT();
};

// ---------- forms ----------
function formData(f) { const o = {}; new FormData(f).forEach((v, k) => o[k] = typeof v === 'string' ? v.trim() : v); return o; }
const FORMS = {
  watchadd(f, o) {
    const t = o.ticker.toUpperCase().replace(/[^A-Z0-9.\-]/g, ''); if (!t) throw new Error('TICKER REQUIRED');
    const ex = S.positions[t];
    if (ex && ex.status === 'ACTIVE') throw new Error(t + ' IS ALREADY A POSITION — LOG AN OPINION ON IT INSTEAD (' + t + ' OPIN)');
    const lm = latestMark(t);
    S.positions[t] = Object.assign(ex || { ticker: t, sector: '', created: today(), tier: 'UNCOVERED' }, { name: o.name || ex?.name || '', status: 'WATCH', added: today(), addedPrice: lm?.price || null, addedPriceDate: lm?.date || null, buyBelow: num(o.buyBelow) });
    S.opinions.push({ id: uid(), ticker: t, date: today(), stance: o.stance, conviction: num(o.conviction), text: o.text, price: lm?.price || null, priceDate: lm?.date || null });
    setTimeout(() => pullFeeds().then(() => { save(); if (current === 'WATCH') go('WATCH', false); }), 50);
    return 'WATCH';
  },
  opin(f, o) {
    const t = f.dataset.ticker, lm = latestMark(t);
    if (o.buyBelow !== undefined) S.positions[t].buyBelow = num(o.buyBelow);
    S.opinions.push({ id: uid(), ticker: t, date: today(), stance: o.stance, conviction: num(o.conviction), text: o.text, price: lm?.price || null, priceDate: lm?.date || null });
    return t + ' OPIN';
  },
  modelprefs(f) {
    const t = f.dataset.ticker, fd = new FormData(f), cur = S.modelPrefs[t] || {}, sheetName = fd.get('sheet');
    const targets = { ...(cur.targets || {}) }, tv = num(fd.get('target')); if (tv != null && tv > 0) targets[f.dataset.id] = tv; else delete targets[f.dataset.id];
    S.modelPrefs[t] = { sheet: sheetName, rows: sheetName === cur.sheet || !cur.sheet ? fd.getAll('row').slice(0, 12) : [], targets };
    return t + ' MODEL';
  },
  thesis(f, o) {
    const isNew = f.dataset.new === '1';
    const t = (isNew ? o.ticker : f.dataset.ticker).toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
    if (!t) throw new Error('TICKER REQUIRED');
    if (isNew) { if (S.positions[t]) throw new Error(t + ' EXISTS'); S.positions[t] = { ticker: t, name: o.name, sector: o.sector, status: o.status, created: today(), tier: 'FULL' }; }
    else if (tierOf(t) !== 'FULL') S.positions[t].tier = 'FULL';  // writing a full memo upgrades coverage
    const cur = currentThesis(t);
    const v = { id: uid(), ticker: t, version: (cur?.version || 0) + 1, date: today(), reason: isNew ? 'INITIAL UNDERWRITING' : o.reason,
      thesis: o.thesis, variant: o.variant, catalysts: o.catalysts, risks: o.risks, kill: o.kill,
      target: num(o.target), horizon: o.horizon, conviction: +o.conviction, targetWeight: num(o.targetWeight) };
    if (cur && ['thesis', 'variant', 'catalysts', 'risks', 'kill', 'target', 'horizon', 'conviction', 'targetWeight'].every(k => (cur[k] ?? '') === (v[k] ?? ''))) throw new Error('NOTHING CHANGED');
    S.theses.push(v); return t + ' POS';
  },
  review(f, o) {
    const t = f.dataset.ticker, cur = currentThesis(t);
    S.reviews.push({ id: uid(), ticker: t, date: o.date || today(), verdict: o.verdict, note: o.note });
    if (cur && +o.conviction !== cur.conviction) S.theses.push({ ...cur, id: uid(), version: cur.version + 1, date: o.date || today(), conviction: +o.conviction, reason: `REVIEW (${o.verdict}): ${o.note.slice(0, 140)}` });
    return t + ' POS';
  },
  quick(f, o) {
    const t = (f.dataset.ticker || o.ticker).toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
    if (!t) throw new Error('TICKER REQUIRED');
    if (o.tier === 'QUICK' && !o.thesis) throw new Error('ONE LINE IS ALL IT TAKES — OR CHOOSE PASSIVE');
    if (!S.positions[t]) S.positions[t] = { ticker: t, name: '', sector: '', status: o.status || 'ACTIVE', created: today() };
    S.positions[t].tier = o.tier;
    const cur = currentThesis(t), conv = o.conviction ? +o.conviction : null;
    if (o.thesis || conv || o.kill) {
      const v = { ...(cur || {}), id: uid(), ticker: t, version: (cur?.version || 0) + 1, date: today(), thesis: o.thesis, kill: o.kill, conviction: conv, reason: cur ? 'QUICK NOTE UPDATED' : 'QUICK NOTE' };
      if (!cur || cur.thesis !== v.thesis || cur.kill !== v.kill || cur.conviction !== v.conviction) S.theses.push(v);
    }
    return t + ' POS';
  },
  triage(f, o) {
    let n = 0;
    for (const k of Object.keys(o)) {
      if (!k.startsWith('tier_') || !o[k]) continue;
      const t = k.slice(5), line = o['line_' + t], conv = o['conv_' + t] ? +o['conv_' + t] : null;
      S.positions[t].tier = o[k]; n++;
      if (line || conv) { const cur = currentThesis(t); S.theses.push({ ...(cur || {}), id: uid(), ticker: t, version: (cur?.version || 0) + 1, date: today(), thesis: line || cur?.thesis || '', conviction: conv ?? cur?.conviction ?? null, reason: 'TRIAGE' }); }
    }
    status(n + ' CLASSIFIED'); return 'PORT';
  },
  catadd(f, o) {
    const t = (f.dataset.ticker || o.ticker || '').toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
    if (!t) throw new Error('TICKER REQUIRED');
    if (!S.positions[t]) S.positions[t] = { ticker: t, name: '', sector: '', status: 'WATCH', created: today(), tier: 'QUICK' };
    const expected = periodEnd(o.date, o.precision);
    const c = { id: uid(), ticker: t, title: o.title, detail: o.detail, expected, precision: o.precision, status: 'PENDING', slips: 0, created: today(), resolved: null, outcome: '', history: [] };
    c.originalLabel = whenLabel(c);
    S.catalysts.push(c); status('CATALYST ADDED'); return current;
  },
  catresolve(f, o) {
    const c = S.catalysts.find(x => x.id === f.dataset.id);
    c.status = o.status; c.resolved = o.date || today(); c.outcome = o.outcome;
    c.history.push({ date: c.resolved, action: o.status, note: o.outcome });
    return 'CAT ' + c.id;
  },
  catdelay(f, o) {
    const c = S.catalysts.find(x => x.id === f.dataset.id);
    const fromLabel = whenLabel(c), ne = periodEnd(o.date, o.precision);
    if (ne <= c.expected) throw new Error('THE NEW DATE MUST BE LATER THAN ' + fromLabel);
    c.expected = ne; c.precision = o.precision; c.slips = (c.slips || 0) + 1;
    c.history.push({ date: today(), action: 'DELAYED', fromLabel, toLabel: whenLabel(c), reason: o.reason });
    return 'CAT ' + c.id;
  },
  journal(f, o) { S.journal.push({ id: uid(), date: today(), title: o.title, body: o.body, tickers: o.tickers.toUpperCase().split(/[\s,]+/).filter(Boolean) }); return 'JRNL'; },
  event(f, o) {
    const t = o.ticker.toUpperCase();
    if (!S.positions[t]) S.positions[t] = { ticker: t, name: '', sector: '', status: 'WATCH', created: today() };
    S.events.push({ id: uid(), ticker: t, date: o.date, time: o.time, type: 'EARN', source: 'manual', pre: {}, post: {} });
    return 'EVTS ' + o.date.slice(0, 7);
  },
  earn(f, o) { const e = S.events.find(x => x.id === f.dataset.id); e.pre = { expect: o.expect, change: o.change }; e.post = { what: o.what, impact: o.impact, action: o.action };
    if (o.impact && e.date <= today() && !S.reviews.some(r => r.source === e.id)) S.reviews.push({ id: uid(), ticker: e.ticker, date: today(), verdict: o.impact, note: 'EARNINGS ' + e.date + ': ' + o.what, source: e.id });
    return current; },
  why(f, o) { S.rationales[f.dataset.id] = { text: o.text, date: today() }; return 'BACK'; },
  status(f, o) { Object.assign(S.positions[f.dataset.ticker], o); return f.dataset.ticker + ' POS'; },
  bmk(f, o) {
    const mix = o.mix.toUpperCase().split(',').map(s => s.trim().split(/\s+/)).filter(x => x[0]).map(([tk, w]) => ({ ticker: tk, weight: num(w) ?? 1 }));
    const sum = mix.reduce((s, c) => s + c.weight, 0); if (!sum) throw new Error('BAD WEIGHTS');
    mix.forEach(c => c.weight /= sum);
    const id = o.id.toUpperCase().replace(/\s+/g, '');
    S.benchmarks = S.benchmarks.filter(b => b.id !== id).concat({ id, name: o.name, mix }); return 'BMK';
  },
  async setpass(f, o) {
    if (Vault.key) { const rec = await DB.get('vault'); if (rec) await Vault.open(rec, o.cur); }
    if ((o.p1 || '').length < 10) throw new Error('USE AT LEAST 10 CHARACTERS');
    if (o.p1 !== o.p2) throw new Error('PASSPHRASES DO NOT MATCH');
    if (!o.ack) throw new Error('PLEASE TICK THE ACKNOWLEDGEMENT');
    status('DERIVING KEY…');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    Vault.adopt({ key: await Vault.derive(o.p1, salt, Vault.ITER), salt, iter: Vault.ITER });
    await Sync.saveConf();   // re-seal sync settings under the new key
    return 'LOCK';
  },
  async syncconnect(f, o) { await Sync.connect(o); status(Sync.state === 'CONFLICT' ? 'BOTH DEVICES HAVE DATA — CHOOSE HOW TO COMBINE THEM' : 'CONNECTED & SYNCED'); return 'SYNC'; },
  async syncpass(f, o) { Sync.pass = o.pass; try { await Sync.sync(); } finally { Sync.pass = null; } return 'SYNC'; },
  async rmpass(f, o) {
    if (Sync.conf) throw new Error('DISCONNECT SYNC FIRST (SYNC SCREEN) — SYNC REQUIRES ENCRYPTION');
    const rec = await DB.get('vault'); if (rec) await Vault.open(rec, o.cur);
    if (!confirm('STORE YOUR DATA UNENCRYPTED ON THIS DEVICE?')) throw new Error('CANCELLED');
    Vault.key = null; return 'LOCK';
  },
  settings(f, o) { S.fund.name = o.name.toUpperCase(); S.fund.inception = o.inception; paintHeader(); return 'DATA'; },
};

FORMS.syncconnect.noSave = FORMS.syncpass.noSave = true;

// ---------- import / backup ----------
function importStatement(j) {
  const list = Array.isArray(j) ? j : j.statements ? j.statements : [j];
  let n = 0;
  const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && o[k] !== undefined).map(k => [k, o[k]]));
  const H_KEYS = ['ticker', 'name', 'qty', 'price', 'type', 'dps', 'dpsBasis'], T_KEYS = ['id', 'date', 'type', 'ticker', 'qty', 'price', 'amount', 'note'];
  for (const raw of list) {
    // Anything not on this list (names, addresses, account numbers…) is discarded, never stored.
    const s = pick(raw, ['source', 'periodStart', 'periodEnd', 'nav', 'cash', 'opening', 'holdings', 'transactions', 'benchPrices', 'prices']);
    if (Array.isArray(s.holdings)) s.holdings = s.holdings.map(h => pick(h, H_KEYS));
    if (Array.isArray(s.transactions)) s.transactions = s.transactions.map(t => pick(t, T_KEYS));
    if (s.opening) s.opening = { nav: s.opening.nav, holdings: (s.opening.holdings || []).map(h => pick(h, H_KEYS)) };
    if (typeof s.source === 'string') s.source = s.source.replace(/\d{5,}/g, m => '…' + m.slice(-4)).slice(0, 120);
    if (!s.periodEnd || !Array.isArray(s.holdings) || s.nav == null) throw new Error('INVALID STATEMENT: NEEDS periodEnd, nav, holdings[]');
    s.transactions = (s.transactions || []).map((t, i) => ({ ...t, id: t.id || `${s.periodEnd}-${i}-${t.ticker || t.type}` }));
    if (s.cash == null) s.cash = s.nav - s.holdings.reduce((a, h) => a + h.qty * h.price, 0);
    for (const k of ['benchPrices', 'prices']) if (s[k]) { for (const [t, ser] of Object.entries(s[k])) S[k][t] = Object.assign(S[k][t] || {}, ser); delete s[k]; }
    s.importedAt = new Date().toISOString();
    S.statements = S.statements.filter(x => x.periodEnd !== s.periodEnd).concat(s); n++;
    for (const h of s.holdings) if (!S.positions[h.ticker]) S.positions[h.ticker] = { ticker: h.ticker, name: h.name || '', sector: '', status: 'ACTIVE', created: today(),
      tier: ['ETF', 'FUND', 'MMF', 'BOND', 'CASH'].includes(String(h.type || '').toUpperCase()) ? 'PASSIVE' : 'UNCOVERED' };
  }
  refreshStatuses();
  return n;
}
// positions not in the latest statement but held before -> CLOSED
function refreshStatuses() {
  const ls = latestStatement(); if (!ls) return;
  const heldNow = new Set(ls.holdings.map(h => h.ticker));
  const everHeld = new Set(S.statements.flatMap(s => s.holdings.map(h => h.ticker)));
  for (const t of everHeld) if (!heldNow.has(t) && S.positions[t]?.status === 'ACTIVE') S.positions[t].status = 'CLOSED';
  for (const t of heldNow) if (S.positions[t] && S.positions[t].status !== 'ACTIVE') S.positions[t].status = 'ACTIVE';
}
// Remove statements; also drop positions that only existed because of them (no notes of yours attached).
function deleteStatements(ends) {
  const now = new Date().toISOString();
  for (const e of ends) S.deleted.statements[e] = now;
  S.statements = S.statements.filter(x => !ends.includes(x.periodEnd));
  const inData = new Set(S.statements.flatMap(s => [...s.holdings.map(h => h.ticker), ...(s.transactions || []).map(t => t.ticker).filter(Boolean)]));
  const mine = t => S.theses.some(x => x.ticker === t) || S.reviews.some(x => x.ticker === t) || S.catalysts.some(x => x.ticker === t)
    || S.journal.some(x => x.ticker === t) || S.events.some(x => x.ticker === t && x.source !== 'feed')
    || S.opinions.some(x => x.ticker === t) || S.models.some(x => x.ticker === t) || S.positions[t]?.status === 'WATCH';
  let dropped = 0;
  for (const t of Object.keys(S.positions)) if (!inData.has(t) && !mine(t)) { delete S.positions[t]; dropped++; }
  S.events = S.events.filter(x => x.source !== 'feed' || S.positions[x.ticker]);
  refreshStatuses();
  return dropped;
}
function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: name }).catch(() => {});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function backup() {
  S.lastBackup = today(); await save();
  const body = Vault.key ? JSON.stringify(await Vault.seal(JSON.stringify(S))) : JSON.stringify(S, null, 1);
  await download(`fund-terminal-backup-${today()}${Vault.key ? '-encrypted' : ''}.json`, body);
  status(Vault.key ? 'ENCRYPTED BACKUP CREATED — SAVE IT TO iCLOUD DRIVE' : 'UNENCRYPTED BACKUP CREATED — SET A PASSPHRASE (LOCK) TO ENCRYPT BACKUPS'); refresh();
}
async function readFile(file) { return JSON.parse(await file.text()); }

// ---------- demo data (fictional) ----------
function buildDemo() {
  const D = emptyState(); D.fund = { name: 'DEMO CAPITAL', inception: '2026-07-31' };
  const dates = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30'];
  const px = { ACME: [50, 52, 55, 53, 58], NOVA: [120, 128, 118, 131, 140], GLBX: [30, 29, 27, 28, 26], TIDE: [80, 82, 85, 84, 88] };
  const names = { ACME: 'ACME INDUSTRIAL (DEMO)', NOVA: 'NOVA SOFTWARE (DEMO)', GLBX: 'GLOBEX LOGISTICS (DEMO)', TIDE: 'TIDEWATER FOODS (DEMO)' };
  const txs = [[1, '2026-08-12', 'TIDE', 'BUY', 100], [2, '2026-09-01', null, 'DEP', 10000], [2, '2026-09-15', 'NOVA', 'BUY', 40], [2, '2026-09-20', 'GLBX', 'SELL', 200],
    [3, '2026-10-10', 'GLBX', 'SELL', 300], [3, '2026-10-15', 'ACME', 'DIV', 150], [3, '2026-10-20', 'ACME', 'BUY', 100], [4, '2026-11-05', 'TIDE', 'SELL', 50]];
  let hold = { ACME: 200, NOVA: 60, GLBX: 500 }, cash = 20000;
  const navOf = i => cash + Object.entries(hold).reduce((s, [t, q]) => s + q * px[t][i], 0);
  const holdings = i => Object.entries(hold).filter(([, q]) => q > 0).map(([t, q]) => ({ ticker: t, name: names[t], qty: q, price: px[t][i] }));
  const opening = { nav: navOf(0), holdings: holdings(0) };
  for (let i = 1; i < 5; i++) {
    const tr = [];
    for (const [p, d, t, ty, q] of txs.filter(x => x[0] === i)) {
      if (ty === 'DEP') { cash += q; tr.push({ date: d, type: 'DEP', amount: q }); continue; }
      if (ty === 'DIV') { cash += q; tr.push({ date: d, type: 'DIV', ticker: t, amount: q }); continue; }
      const price = +((px[t][i - 1] + px[t][i]) / 2).toFixed(2), amt = price * q;
      if (ty === 'BUY') { cash -= amt; hold[t] = (hold[t] || 0) + q; } else { cash += amt; hold[t] -= q; }
      tr.push({ date: d, type: ty, ticker: t, qty: q, price, amount: ty === 'BUY' ? -amt : amt });
    }
    D.statements.push({ source: 'DEMO', periodStart: addDays(dates[i - 1], 1), periodEnd: dates[i], nav: +navOf(i).toFixed(2), cash: +cash.toFixed(2), holdings: holdings(i), transactions: tr, opening: i === 1 ? opening : undefined });
  }
  D.statements.forEach(s => s.transactions.forEach((t, i) => t.id = `${s.periodEnd}-${i}-${t.ticker || t.type}`));
  const bp = { SPY: [560, 572, 580, 571, 590], AGG: [98, 99, 100, 99.5, 100.5], QQQ: [480, 495, 505, 490, 515] };
  for (const [t, a] of Object.entries(bp)) D.benchPrices[t] = Object.fromEntries(dates.map((d, i) => [d, a[i]]));
  for (const [t, a] of Object.entries(px)) D.prices[t] = Object.fromEntries(dates.map((d, i) => [d, a[i]]));
  D.benchmarks.push({ id: '6040', name: '60/40 SPY/AGG', mix: [{ ticker: 'SPY', weight: .6 }, { ticker: 'AGG', weight: .4 }] });
  for (const t of Object.keys(px)) D.positions[t] = { ticker: t, name: names[t], sector: { ACME: 'INDUSTRIALS', NOVA: 'SOFTWARE', GLBX: 'TRANSPORTS', TIDE: 'STAPLES' }[t], status: t === 'GLBX' ? 'CLOSED' : 'ACTIVE', created: '2026-07-31' };
  D.positions.ACME.tier = D.positions.NOVA.tier = D.positions.GLBX.tier = D.positions.TIDE.tier = 'FULL';
  D.positions.ORBT = { ticker: 'ORBT', name: 'ORBITAL SYSTEMS (DEMO)', sector: 'AEROSPACE', status: 'WATCH', created: '2026-11-02', tier: 'QUICK' };
  const T = (ticker, version, date, reason, f) => D.theses.push({ id: uid(), ticker, version, date, reason, ...f });
  T('ACME', 1, '2026-07-31', 'INITIAL UNDERWRITING', { thesis: 'Margin expansion from plant consolidation is not in consensus. Two closures complete by mid-2027 take ~250bps out of COGS.', variant: 'Street models flat margins; treats restructuring as one-off noise.', catalysts: 'Q3 print (Oct) – first plant closed. Investor day Mar 2027.', risks: 'Cyclical volume decline masks savings. Execution slips.', kill: 'Gross margin fails to expand by Q2 2027 or second closure is delayed > 2 quarters.', target: 70, horizon: '18 MONTHS', conviction: 4, targetWeight: 8 });
  T('ACME', 2, '2026-10-20', 'Q3 confirmed first closure on time; savings tracking ahead. Raising target and size.', { thesis: 'Margin expansion from plant consolidation is not in consensus. Two closures complete by mid-2027 take ~300bps out of COGS — savings tracking ahead of plan.', variant: 'Street models flat margins; treats restructuring as one-off noise.', catalysts: 'Second closure (Q1 2027). Investor day Mar 2027.', risks: 'Cyclical volume decline masks savings. Execution slips.', kill: 'Gross margin fails to expand by Q2 2027 or second closure is delayed > 2 quarters.', target: 76, horizon: '18 MONTHS', conviction: 5, targetWeight: 12 });
  T('NOVA', 1, '2026-07-31', 'INITIAL UNDERWRITING', { thesis: 'Platform consolidation winner; net revenue retention re-accelerating as customers cut point tools.', variant: 'Market fears AI disintermediation; we think it deepens the moat via workflow data.', catalysts: 'Pricing change Jan 2027; usage-based SKU.', risks: 'Seat compression; competitive bundling.', kill: 'NRR below 110% for two quarters.', target: 165, horizon: '2 YEARS', conviction: 4, targetWeight: 10 });
  T('GLBX', 1, '2026-07-31', 'INITIAL UNDERWRITING', { thesis: 'Freight cycle bottoming; operating leverage on recovery.', variant: 'Consensus expects a longer trough.', catalysts: 'Contract repricing season.', risks: 'Trough extends; spot rates fall further.', kill: 'Contract rates down again in fall repricing.', target: 40, horizon: '12 MONTHS', conviction: 3, targetWeight: 6 });
  T('GLBX', 2, '2026-09-20', 'Spot rates still falling; trimming while I wait for repricing data.', { thesis: 'Freight cycle bottoming; operating leverage on recovery — but timing is less clear than I assumed.', variant: 'Consensus expects a longer trough.', catalysts: 'Contract repricing season.', risks: 'Trough extends; spot rates fall further.', kill: 'Contract rates down again in fall repricing.', target: 36, horizon: '12 MONTHS', conviction: 2, targetWeight: 3 });
  T('TIDE', 1, '2026-08-12', 'INITIAL UNDERWRITING', { thesis: 'Defensive compounder bought at a discount after a guidance cut that was mostly FX.', variant: 'Organic growth intact ex-FX.', catalysts: 'FX lapping in 2027.', risks: 'Private label share gains.', kill: 'Organic volume negative two quarters.', target: 98, horizon: '12-18 MONTHS', conviction: 3, targetWeight: 6 });
  T('ORBT', 1, '2026-11-02', 'INITIAL UNDERWRITING', { thesis: 'Watchlist: launch cadence could inflect unit economics. Waiting for a better price.', variant: '', catalysts: 'Q4 launches.', risks: 'Dilution.', kill: '', target: null, horizon: '', conviction: 2, targetWeight: 0 });
  D.reviews.push({ id: uid(), ticker: 'GLBX', date: '2026-10-10', verdict: 'BROKEN', note: 'Fall repricing came in down 4%. Kill criterion hit — exited remaining position.' });
  D.reviews.push({ id: uid(), ticker: 'ACME', date: '2026-10-20', verdict: 'STRENGTHENED', note: 'Closure on schedule, savings run-rate ahead. Added.' });
  D.reviews.push({ id: uid(), ticker: 'NOVA', date: '2026-08-20', verdict: 'INTACT', note: 'NRR 114%, stable. Nothing new.' });
  D.journal.push({ id: uid(), date: '2026-09-01', title: 'Q4 POSITIONING', body: 'Adding capital. Want to concentrate in highest-conviction names rather than diversify into new ideas. Rule: no new position without a written kill criterion.', tickers: ['ACME', 'NOVA'] });
  const E = (ticker, date, time, pre = {}, post = {}) => D.events.push({ id: uid(), ticker, date, time, type: 'EARN', source: 'manual', pre, post });
  const C = (ticker, title, created, expected, precision, status, extra = {}) => { const c = { id: uid(), ticker, title, detail: '', expected, precision, status, slips: 0, created, resolved: null, outcome: '', history: [], ...extra }; c.originalLabel = c.originalLabel || whenLabel(c); D.catalysts.push(c); };
  C('ACME', 'First plant closure completed', '2026-07-31', '2026-09-30', 'QUARTER', 'HIT', { resolved: '2026-10-20', outcome: 'Done on schedule; GM +110bps.', history: [{ date: '2026-10-20', action: 'HIT', note: 'Done on schedule; GM +110bps.' }], detail: 'Proves management can execute the consolidation.' });
  C('ACME', 'Second plant closure completed', '2026-07-31', '2027-03-31', 'QUARTER', 'PENDING', { detail: 'Delivers the remaining ~150bps of savings.' });
  C('ACME', 'Investor day: multi-year margin target', '2026-10-20', '2027-03-31', 'MONTH', 'PENDING');
  C('NOVA', 'New usage-based pricing live', '2026-07-31', '2027-01-31', 'MONTH', 'PENDING', { slips: 1, originalLabel: 'OCT 2026', history: [{ date: '2026-09-28', action: 'DELAYED', fromLabel: 'OCT 2026', toLabel: 'JAN 2027', reason: 'Rollout pushed to align with fiscal year.' }] });
  C('NOVA', 'NRR re-accelerates above 115%', '2026-07-31', '2026-12-15', 'DAY', 'PENDING', { detail: 'Core of the thesis.' });
  C('GLBX', 'Fall contract repricing flat-to-up', '2026-07-31', '2026-09-30', 'QUARTER', 'MISSED', { slips: 1, originalLabel: 'Q3 2026', resolved: '2026-10-08', outcome: 'Repricing -4%. Kill criterion hit.', history: [{ date: '2026-09-20', action: 'DELAYED', fromLabel: 'SEP 2026', toLabel: 'Q3 2026', reason: 'Negotiations ran long.' }, { date: '2026-10-08', action: 'MISSED', note: 'Repricing -4%. Kill criterion hit.' }] });
  C('TIDE', 'FX headwind laps', '2026-08-12', '2027-06-30', 'QUARTER', 'PENDING');
  E('ACME', '2026-10-20', 'BMO', { expect: 'First closure complete; GM +80bps y/y.', change: 'Closure delayed or GM flat.' }, { what: 'GM +110bps, closure done.', impact: 'STRENGTHENED', action: 'ADDED 100 SH' });
  E('GLBX', '2026-10-08', 'AMC', { expect: 'Contract repricing flat to up.', change: 'Repricing negative.' }, { what: 'Repricing -4%.', impact: 'BROKEN', action: 'EXITED' });
  const t0 = today();
  E('NOVA', addDays(t0, 9), 'AMC'); E('TIDE', addDays(t0, 23), 'BMO', { expect: 'FX headwind narrows; organic +3%.', change: 'Volume negative.' }); E('ACME', addDays(t0, 37), 'BMO'); E('ORBT', addDays(t0, 44), 'AMC');
  D.rationales[D.statements[2].transactions.find(t => t.ticker === 'GLBX').id] = { text: 'Kill criterion hit on repricing. Exit.', date: '2026-10-10' };
  D.rationales[D.statements[1].transactions.find(t => t.ticker === 'NOVA').id] = { text: 'New capital deployed to top conviction; NOVA under target weight.', date: '2026-09-15' };
  return D;
}

// ---------- chrome ----------
function paintHeader() {
  $('#fundname').textContent = S.fund.name;
  const ls = latestStatement();
  const up = S.events.filter(e => e.date >= today()).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
  $('#ticker-tape').textContent = (ls ? `NAV ${fmt$(ls.nav)} @ ${ls.periodEnd}   ` : '') + (up.length ? 'NEXT EARNINGS: ' + up.map(e => `${e.ticker} ${e.date.slice(5)}`).join(' · ') : '');
}
function tick() { const d = new Date(); $('#clock').textContent = d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' }) + ' ' + d.toTimeString().slice(0, 8); }

// ---------- wiring ----------
document.addEventListener('click', e => {
  const el = e.target.closest('[data-cmd]'); if (!el) return;
  if (el.tagName === 'BUTTON' && el.closest('form') && el.type === 'submit') return;
  e.preventDefault(); go(el.dataset.cmd);
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'unlock') return;
  if (f.id === 'cmdbar') {
    const val = $('#cmd').value, [first, second] = val.replace(/^\/+/, '').trim().toUpperCase().split(/\s+/);
    const complete = FUNCS.includes(first) || (S.positions[first] && (!second || FUNCS.includes(second)));
    const pick = SG.sel >= 0 ? SG.items[SG.sel] : (!complete && SG.items[0]);   // partial word -> top suggestion
    if (!first && !pick) return hideSuggest();
    return go(pick ? pick[0] : val);
  }
  const h = FORMS[f.dataset.form]; if (!h) return;
  try { const next = await h(f, formData(f)); if (!h.noSave) await save(); paintHeader(); const msg = h.noSave ? $('#status').textContent : 'SAVED'; status(msg); go(next); status(msg); }
  catch (err) { status(err.message, true); }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'model-sheet') {
    const f = e.target.form, t = f.dataset.ticker; S.modelPrefs[t] = { ...(S.modelPrefs[t] || {}), sheet: e.target.value, rows: [] };
    await save(); go(t + ' MODEL', false); return;
  }
  if (e.target.id === 'f-import') {
    try { let n = 0; for (const file of e.target.files) n += importStatement(await readFile(file)); await save(); paintHeader(); go('PERF'); status(n + ' STATEMENT(S) IMPORTED — CHECK DECS FOR TRADES THAT NEED A RATIONALE'); pullFeeds().then(() => { save(); paintHeader(); }); }
    catch (err) { status('IMPORT FAILED: ' + err.message, true); }
  }
  if (e.target.id === 'f-model') {
    const t = e.target.dataset.ticker, file = e.target.files[0]; if (!file) return;
    status('READING ' + file.name + '…');
    try { const m = await uploadModel(t, file, $('#model-note')?.value); await save(); go(t + ' MODEL', false); status(`SAVED ${t} MODEL v${m.version} — ${m.sheets.length} TABLE${m.sheets.length > 1 ? 'S' : ''} FOUND${m.targets?.[0] ? ', PRICE TARGET ' + fmt$(m.targets[0].value, 2) : ''}`); }
    catch (err) { status('MODEL UPLOAD FAILED: ' + err.message, true); }
  }
  if (e.target.id === 'f-restore') {
    try {
      let j = await readFile(e.target.files[0]), opened = null;
      if (j.fundTerminalVault) { const pass = $('#restore-pass')?.value; if (!pass) throw new Error('THIS BACKUP IS ENCRYPTED — ENTER ITS PASSPHRASE FIRST'); opened = await Vault.open(j, pass); j = opened.obj; }
      if (!j.schema || !j.positions) throw new Error('NOT A FUND TERMINAL BACKUP');
      if (!confirm('REPLACE ALL CURRENT DATA WITH THIS BACKUP?')) return;
      if (opened) { Vault.adopt(opened); await Sync.saveConf(); }
      S = Object.assign(emptyState(), j); migrate(); await save(); paintHeader(); go('PORT'); status('RESTORED' + (opened ? ' — DEVICE NOW USES THE BACKUP\'S PASSPHRASE' : '')); pullFeeds().then(paintHeader); }
    catch (err) { status('RESTORE FAILED: ' + err.message, true); }
  }
});
// ---------- slash commands ----------
const CMDS = [['PORT', 'Portfolio overview'], ['PERF', 'Performance & contribution by statement'], ['CASH', 'Cash flow, dividend yield & income'], ['WATCH', 'Watch list: ideas & opinions'], ['MODELS', 'Every uploaded .xlsx model'], ['DECS', 'Decision ledger'], ['CATS', 'Catalyst tracker'],
  ['EVTS', 'Calendar: earnings + catalysts'], ['JRNL', 'Strategy journal'], ['CNST', 'Consistency scorecard'], ['TRIAGE', 'Classify unclassified positions'],
  ['QUICK', 'Quick-add a position (one line)'], ['NEW', 'Full underwriting memo'], ['BMK', 'Benchmarks'], ['DATA', 'Import statements, backup, settings'],
  ['SYNC', 'Sync across devices'], ['LOCK', 'Passphrase & lock'], ['HELP', 'Every command']];
const TICKER_FUNCS = [['POS', 'Position page'], ['EDIT', 'Revise thesis'], ['THES', 'Thesis history'], ['RVW', 'Thesis review'], ['CAT', 'Catalyst checklist'],
  ['EARN', 'Earnings prep / debrief'], ['OPIN', 'Log a dated opinion'], ['MODEL', 'Upload / view .xlsx model'], ['QUICK', 'Quick note'], ['STAT', 'Status & coverage']];
const SG = { items: [], sel: -1 };
function suggestions(q) {
  q = q.replace(/^\/+/, '').toUpperCase().replace(/^\s+/, '');
  const parts = q.split(/\s+/), w = parts[0] || '', out = [];
  if (parts.length >= 2 && S.positions[w]) { for (const [f, d] of TICKER_FUNCS) if (f.startsWith(parts[1] || '')) out.push([w + ' ' + f, d]); return out; }
  if (parts.length >= 2) return out;
  for (const [c, d] of CMDS) if (c.startsWith(w)) out.push([c, d]);
  if (w) for (const t of tickers()) if (t.startsWith(w)) out.push([t, (S.positions[t].name || 'POSITION') + ' — add a space for actions']);
  return out.slice(0, 12);
}
function showSuggest() {
  const el = $('#suggest'), v = $('#cmd').value;
  SG.items = LOCKED ? [] : suggestions(v);
  if (SG.sel >= SG.items.length) SG.sel = SG.items.length - 1;
  if (!SG.items.length) { el.hidden = true; return; }
  el.innerHTML = SG.items.map(([c, d], i) => `<div class="sg ${i === SG.sel ? 'on' : ''}" role="option" data-cmd="${esc(c)}"><span class="c1">/${esc(c)}</span><span class="d">${esc(d)}</span></div>`).join('')
    + '<div class="sg hint"><span class="d">↑↓ CHOOSE · TAB COMPLETE · ENTER RUN · ESC CLOSE</span></div>';
  el.hidden = false;
  el.querySelector('.sg.on')?.scrollIntoView({ block: 'nearest' });
}
function hideSuggest() { const el = $('#suggest'); if (el) el.hidden = true; SG.sel = -1; }
function openCommand() { if (LOCKED) return; const c = $('#cmd'); c.value = '/'; c.focus(); SG.sel = -1; showSuggest(); }
$('#suggest').addEventListener('pointerdown', e => e.preventDefault());   // keep focus so the tap lands
$('#slashkey').addEventListener('click', openCommand);
$('#cmd').addEventListener('input', () => { SG.sel = -1; showSuggest(); });
$('#cmd').addEventListener('focus', () => { if (!$('#cmd').value) $('#cmd').value = '/'; showSuggest(); });
$('#cmd').addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== $('#cmd')) { hideSuggest(); if ($('#cmd').value === '/') $('#cmd').value = ''; } }, 120); });
$('#cmd').addEventListener('keydown', e => {
  const n = SG.items.length;
  if (e.key === 'ArrowDown' && n) { e.preventDefault(); SG.sel = (SG.sel + 1) % n; showSuggest(); }
  else if (e.key === 'ArrowUp' && n) { e.preventDefault(); SG.sel = (SG.sel - 1 + n) % n; showSuggest(); }
  else if (e.key === 'Tab' && n) { e.preventDefault(); const pick = SG.items[Math.max(SG.sel, 0)][0]; $('#cmd').value = '/' + pick + (S.positions[pick] ? ' ' : ''); SG.sel = -1; showSuggest(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('#cmd').value = ''; hideSuggest(); $('#cmd').blur(); }
});
document.addEventListener('keydown', e => {
  const a = document.activeElement, typing = a && (/INPUT|TEXTAREA|SELECT/.test(a.tagName) || a.isContentEditable);
  if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); openCommand(); return; }
  if (e.key === 'Escape' && !typing) go('BACK');
});

const AUTOLOCK_MIN = 15;
let lastActive = Date.now(), hiddenAt = 0;
function lockNow() { Promise.resolve(Sync.flush()).then(() => saveChain).then(() => { S = emptyState(); Vault.key = null; location.replace(location.pathname); }); }
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => lastActive = Date.now(), true));
setInterval(() => { if (Vault.key && Date.now() - lastActive > AUTOLOCK_MIN * 60e3) lockNow(); }, 30000);
setInterval(() => { if (!document.hidden && !LOCKED) Sync.sync(); }, 180000);
window.addEventListener('online', () => { if (!LOCKED) Sync.sync(); });
document.addEventListener('visibilitychange', () => {
  document.body.classList.toggle('veil', document.hidden && !!Vault.key);   // hide figures in the app switcher
  if (document.hidden) { hiddenAt = Date.now(); Sync.flush(); }
  else if (Vault.key && hiddenAt && Date.now() - hiddenAt > 5 * 60e3) lockNow();
  else if (!LOCKED) Sync.sync();
});
function lockScreen(rec) {
  LOCKED = true;
  $('#fundname').textContent = ''; $('#ticker-tape').textContent = '';
  $('#main').innerHTML = `<div class="title"><h1>TERMINAL LOCKED</h1><span class="sub">DATA ON THIS DEVICE IS ENCRYPTED</span></div>
  <form class="f" id="unlock"><label>PASSPHRASE</label><input type="password" name="pass" autocomplete="current-password" autofocus required>
  <div class="btns"><button class="key grn">UNLOCK</button></div></form>`;
  $('#unlock').addEventListener('submit', async e => {
    e.preventDefault(); e.stopPropagation(); status('UNLOCKING…');
    try { const pass = new FormData(e.target).get('pass'); const r = await Vault.open(rec, pass); Vault.adopt(r); Sync.pass = pass; S = Object.assign(emptyState(), r.obj); migrate(); LOCKED = false; boot(); }
    catch (err) { status(err.message, true); }
  });
}
(async function init() {
  if (navigator.storage?.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  tick(); setInterval(tick, 1000);
  try {
    const rec = await DB.get('vault');
    if (rec) return lockScreen(rec);
    const st = await DB.get('state'); if (st) S = Object.assign(emptyState(), typeof st === 'string' ? JSON.parse(st) : st);
  } catch (e) { status('STORAGE UNAVAILABLE: ' + e.message, true); }
  boot();
})();
async function boot() {
  migrate(); await Sync.load(); paintHeader(); status('');
  go(location.hash ? decodeURIComponent(location.hash.slice(1)) : 'PORT');
  await pullFeeds(); paintHeader();
  if (Sync.conf) { try { await Sync.sync(); } finally { Sync.pass = null; } } else Sync.pass = null;
  if (S.lastBackup && days(S.lastBackup, today()) > 14 && tickers().length) status('REMINDER: LAST BACKUP WAS ' + S.lastBackup + ' — DATA > BACKUP NOW');
}
