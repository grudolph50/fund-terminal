'use strict';
/* =====================================================================
   Minimal .xlsx reader — runs entirely in the browser, nothing is uploaded.
   Reads cell VALUES as last saved by Excel/Sheets (formulas are not re-calculated).
   Then finds each sheet's period table (years / quarters across a header row)
   and pulls the labelled numeric rows under it.
   ===================================================================== */
const XLSX = (() => {
  const u16 = (b, o) => b[o] | (b[o + 1] << 8), u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

  async function inflate(data) {
    const ds = new DecompressionStream('deflate-raw');
    const buf = await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
  }
  // Zip central directory -> { name: async () => Uint8Array }
  function unzip(buf) {
    const b = new Uint8Array(buf);
    let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('NOT AN .XLSX FILE (NO ZIP DIRECTORY)');
    const n = u16(b, e + 10); let p = u32(b, e + 16);
    const files = {}, dec = new TextDecoder();
    for (let i = 0; i < n; i++) {
      if (u32(b, p) !== 0x02014b50) throw new Error('CORRUPT .XLSX');
      const method = u16(b, p + 10), csize = u32(b, p + 20), nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32), off = u32(b, p + 42);
      const name = dec.decode(b.subarray(p + 46, p + 46 + nl));
      files[name] = async () => {
        const ln = u16(b, off + 26), lx = u16(b, off + 28), start = off + 30 + ln + lx, data = b.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return inflate(data);
        throw new Error('UNSUPPORTED COMPRESSION IN .XLSX');
      };
      p += 46 + nl + xl + cl;
    }
    return files;
  }
  const xml = async (files, name) => files[name] ? new DOMParser().parseFromString(new TextDecoder().decode(await files[name]()), 'application/xml') : null;
  const tags = (doc, t) => doc ? [...doc.getElementsByTagNameNS('*', t)] : [];
  const colIdx = ref => { let c = 0; for (const ch of ref.replace(/\d+/g, '')) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };

  // -> [{ name, cells: Map(row -> Map(col -> value)) }]
  async function read(buf, { maxRows = 600, maxCols = 80 } = {}) {
    const files = unzip(buf);
    const wb = await xml(files, 'xl/workbook.xml'); if (!wb) throw new Error('NOT AN EXCEL WORKBOOK');
    const rels = await xml(files, 'xl/_rels/workbook.xml.rels'), relMap = {};
    for (const r of tags(rels, 'Relationship')) relMap[r.getAttribute('Id')] = r.getAttribute('Target');
    const ss = tags(await xml(files, 'xl/sharedStrings.xml'), 'si').map(si => tags(si, 't').map(t => t.textContent).join(''));
    const sheets = [];
    for (const s of tags(wb, 'sheet')) {
      if (s.getAttribute('state') === 'hidden' || s.getAttribute('state') === 'veryHidden') continue;
      const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let target = relMap[rid] || ''; target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
      const doc = await xml(files, 'xl/' + target); if (!doc) continue;
      const cells = new Map();
      for (const row of tags(doc, 'row')) {
        const ri = +row.getAttribute('r') - 1; if (ri >= maxRows) break;
        for (const c of tags(row, 'c')) {
          const ref = c.getAttribute('r'); if (!ref) continue;
          const ci = colIdx(ref); if (ci >= maxCols) continue;
          const t = c.getAttribute('t'), v = tags(c, 'v')[0]?.textContent;
          let val = null;
          if (t === 's') val = ss[+v] ?? null;
          else if (t === 'inlineStr') val = tags(c, 't').map(x => x.textContent).join('');
          else if (t === 'str') val = v ?? null;
          else if (t === 'b') val = v === '1';
          else if (t === 'e') val = null;
          else if (v != null && v !== '') val = +v;
          if (val === null || val === '') continue;
          if (!cells.has(ri)) cells.set(ri, new Map());
          cells.get(ri).set(ci, typeof val === 'string' ? val.trim() : val);
        }
      }
      sheets.push({ name: s.getAttribute('name'), cells });
    }
    return sheets;
  }

  // ---- period-table detection ----
  const YEAR = /^(?:FY|CY|F)?\s?'?(\d{2}|\d{4})\s?([AEFPB])?$/i;
  const QTR = /^(?:([1-4])Q|Q([1-4])|([12])H|H([12]))[\s'\-\/]*(?:FY)?'?(\d{2}|\d{4})\s?([AEFPB])?$/i;
  const YQ = /^(?:FY)?'?(\d{2}|\d{4})\s?[\-\s]?(Q[1-4]|[12]H)\s?([AE])?$/i;
  const fullYear = y => y.length === 2 ? 2000 + +y : +y;
  const xlDate = n => { const d = new Date(Date.UTC(1899, 11, 30) + n * 864e5); return d.toISOString().slice(0, 10); };
  // -> { label, year, est: true|false|null } or null
  function period(v) {
    if (typeof v === 'number') {
      if (Number.isInteger(v) && v >= 1990 && v <= 2100) return { label: String(v), year: v, est: null };
      if (v >= 32874 && v <= 73051) { const d = xlDate(v); return { label: d, year: +d.slice(0, 4), est: null, date: d }; }   // header holding Excel dates
      return null;
    }
    const s = String(v).trim().replace(/\s+/g, ' ');
    let m = s.match(YEAR);
    if (m && (m[1].length === 4 || /^(FY|CY|F|')/i.test(s) || m[2])) { const y = fullYear(m[1]); if (y >= 1990 && y <= 2100) return { label: s.toUpperCase(), year: y, est: m[2] ? /[EFPB]/i.test(m[2]) : null }; }
    m = s.match(QTR); if (m) { const y = fullYear(m[5]); if (y >= 1990 && y <= 2100) return { label: s.toUpperCase(), year: y, est: m[6] ? /[EFPB]/i.test(m[6]) : null, q: true }; }
    m = s.match(YQ); if (m) { const y = fullYear(m[1]); if (y >= 1990 && y <= 2100) return { label: s.toUpperCase(), year: y, est: m[3] ? /E/i.test(m[3]) : null, q: true }; }
    return null;
  }
  const isLabel = v => typeof v === 'string' && /[A-Za-z]/.test(v) && v.length <= 80;

  function tables(sheet, asOfYear) {
    const rows = [...sheet.cells.keys()].sort((a, b) => a - b);
    let best = null;
    for (const r of rows.slice(0, 80)) {
      const cols = [...sheet.cells.get(r).entries()].map(([c, v]) => ({ c, p: period(v) })).filter(x => x.p).sort((a, b) => a.c - b.c);
      if (cols.length >= 3 && (!best || cols.length > best.cols.length)) best = { r, cols };
    }
    if (!best) return null;
    const pcols = best.cols, first = pcols[0].c;
    const marked = pcols.some(x => x.p.est === true);   // table uses explicit E markers -> unmarked columns are actuals
    const periods = pcols.map(x => {
      let est = x.p.est; if (est == null) est = marked ? false : x.p.year >= asOfYear;
      return { label: x.p.label, year: x.p.year, est, q: !!x.p.q };
    });
    const out = [];
    for (const r of rows) {
      if (r <= best.r) continue;
      const row = sheet.cells.get(r);
      let label = null;
      for (let c = first - 1; c >= 0; c--) { const v = row.get(c); if (isLabel(v)) { label = v; break; } }
      if (!label) continue;
      const values = pcols.map(x => { const v = row.get(x.c); return typeof v === 'number' && isFinite(v) ? v : null; });
      if (values.filter(v => v != null).length < 2) continue;
      out.push({ label: label.replace(/\s+/g, ' ').slice(0, 60), values: values.map(v => v == null ? null : +v.toPrecision(10)) });
      if (out.length >= 250) break;
    }
    if (!out.length) return null;
    // annual and quarterly columns side by side -> two tables, so charts never mix them
    const qi = periods.map((p, i) => p.q ? i : -1).filter(i => i >= 0), ai = periods.map((p, i) => p.q ? -1 : i).filter(i => i >= 0);
    if (!qi.length || !ai.length) return [{ name: sheet.name, periods, rows: out }];
    const pick = (idx, name) => ({ name, periods: idx.map(i => periods[i]), rows: out.map(r => ({ label: r.label, values: idx.map(i => r.values[i]) })).filter(r => r.values.filter(v => v != null).length >= 1) });
    const res = [pick(ai.length >= qi.length ? ai : qi, sheet.name), pick(ai.length >= qi.length ? qi : ai, sheet.name + (ai.length >= qi.length ? ' · QUARTERLY' : ' · ANNUAL'))];
    return res.filter(t => t.periods.length >= 2 && t.rows.length);
  }

  // single-value items anywhere: price target, fair value, implied price, upside
  // ranked: an explicit price target beats a fair value, which beats an implied/per-share value
  const TARGETS = [/\b(price target|target price|12[- ]?m(onth)? target|\bPT\b)/i, /\b(fair value|intrinsic value)( per share)?\b/i,
    /\b(implied (share |equity value per share |value per share )?price|implied value per share|(equity )?value per share)\b/i];
  const SKIP = /\b(except|in (millions|thousands)|growth|%|margin|multiple|ebitda|revenue|wacc|rate)\b/i;
  const colName = n => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  function targets(sheets) {
    const out = [];
    for (const s of sheets) for (const [r, row] of s.cells) for (const [c, v] of row) {
      if (!isLabel(v) || v.length > 60 || SKIP.test(v)) continue;
      const rank = TARGETS.findIndex(re => re.test(v)); if (rank < 0) continue;
      for (let k = 1; k <= 8; k++) {
        const x = row.get(c + k);
        if (typeof x === 'number' && isFinite(x) && x > 0 && x < 1e6 && !(Number.isInteger(x) && x >= 1990 && x <= 2100)) { out.push({ label: v.slice(0, 50), value: +x.toPrecision(10), sheet: s.name, rank, cell: colName(c + k) + (r + 1) }); break; }
        if (isLabel(x)) break;
      }
      if (out.length >= 20) break;
    }
    return out.sort((a, b) => a.rank - b.rank);
  }

  // Lines worth charting by default, in priority order.
  const KEY = [[/^(total )?(net )?(revenues?|sales)\b|^revenue/i, 'REVENUE'], [/gross (profit|margin)/i, 'GROSS'], [/ebitda/i, 'EBITDA'],
    [/operating income|income from operations|operating profit|^ebit\b/i, 'EBIT'], [/^net income|net income to common/i, 'NET INCOME'], [/(diluted )?eps|earnings per share/i, 'EPS'],
    [/free cash flow|^fcf/i, 'FCF']];
  function keyRows(tbl) {
    const picks = [];
    for (const [re] of KEY) { const r = tbl.rows.find(x => re.test(x.label) && !picks.includes(x.label) && !/growth|%|margin %|y\/y|yoy/i.test(x.label)); if (r) picks.push(r.label); }
    return picks;
  }

  async function extract(buf, asOfYear) {
    const sheets = await read(buf);
    const tbls = sheets.flatMap(s => tables(s, asOfYear) || []);
    tbls.forEach(t => t.score = keyRows(t).length * 10 + Math.min(t.rows.length, 50) / 10);
    tbls.sort((a, b) => b.score - a.score);
    const main = tbls[0] || null;
    return { sheets: tbls.slice(0, 8).map(({ score, ...t }) => t), main: main?.name || null, keys: main ? keyRows(main) : [], targets: targets(sheets), sheetNames: sheets.map(s => s.name) };
  }
  return { extract, read, period, targets };
})();
