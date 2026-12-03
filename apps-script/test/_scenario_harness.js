// 운영 시나리오 시뮬레이션: 웹 앱(보유 추가·수정·매도) + 장 마감 엔진(dailyKR/US)을 한 환경에서 이어 돌린다.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
let NOW = Date.parse('2026-11-27T07:20:00Z');            // 한국 16:20 (금)
const RealDate = Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }

const GF = {};       // symbol -> {price, high52, ..., tradetime: Date}
const mails = [], fetches = [], triggers = [];
let fscResponder = null;

function colIdx(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
class Sheet {
  constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; }
  ensure(r, c) { while (this.data.length < r) this.data.push([]); for (const row of this.data) while (row.length < c) row.push(''); }
  getRange(a, b, nr, nc) {
    if (typeof a === 'string') { const m = a.match(/^([A-Z]+):([A-Z]+)$/); return new Range(this, 1, colIdx(m[1]), this.maxRows, 1); }
    return new Range(this, a, b, nr || 1, nc || 1);
  }
  getDataRange() { const w = Math.max(1, ...this.data.map(r => r.length)); return new Range(this, 1, 1, Math.max(1, this.data.length), w); }
  getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(v => v !== '')) return i + 1; return 0; }
  getMaxRows() { return this.maxRows; }
  getLastColumn() { return Math.max(1, ...this.data.map(r => r.length)); }
  insertRowsBefore(r, n) { this.ensure(r, 1); const w = this.getLastColumn(); this.data.splice(r - 1, 0, ...Array.from({ length: n }, () => Array(w).fill(''))); }
  setFrozenRows() {} setName(n) { this.name = n; }
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  setValues(v) { this.sh.ensure(this.r + v.length - 1, this.c + v[0].length - 1);
    v.forEach((row, i) => row.forEach((x, j) => { this.sh.data[this.r - 1 + i][this.c - 1 + j] = x; })); return this; }
  setValue(x) { return this.setValues([[x]]); }
  getValues() { this.sh.ensure(this.r + this.nr - 1, this.c + this.nc - 1); const out = [];
    for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(evalCell(this.sh, this.r - 1 + i, this.c - 1 + j)); out.push(row); } return out; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) if (this.sh.data[this.r - 1 + i]) this.sh.data[this.r - 1 + i][this.c - 1 + j] = ''; return this; }
  getFormulas() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) { const v = (this.sh.data[this.r - 1 + i] || [])[this.c - 1 + j]; row.push(typeof v === 'string' && v.startsWith('=') ? v : ''); } out.push(row); } return out; }
  setFormulas(v) { return this.setValues(v); }
  getValue() { return this.getValues()[0][0]; }
  setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation(r) { this.sh.validation = r; return this; } setNote(n) { this.sh.note = n; return this; }
}
function evalCell(sh, i, j) {
  const v = sh.data[i][j];
  if (sh.name === 'dash_quotes' && typeof v === 'string' && v.startsWith('=')) return evalDash(sh, i, j, v);
  if (typeof v === 'string' && v.startsWith('=IFERROR(GOOGLEFINANCE(')) {
    const attr = v.match(/,"(\w+)"\)/)[1], q = GF[sh.data[i][0]];
    return q && q[attr] !== undefined && q[attr] !== null ? q[attr] : '';
  }
  if (typeof v === 'string' && v.startsWith('=GOOGLEFINANCE(')) {
    const attr = v.match(/,"(\w+)"\)/)[1], sym = sh.data[i][0];
    const q = GF[sym]; if (!q) return '#N/A';
    return q[attr] === undefined || q[attr] === null ? '#N/A' : q[attr];
  }
  return v;
}
class SS { constructor(id) { this.id = id; this.sheets = [new Sheet('Sheet1')]; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; } deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); } getId() { return this.id; } }
const files = {}; const main = new SS('MAIN'); files.MAIN = main;
const props = {};
const tz = { 'Asia/Seoul': 'Asia/Seoul', 'America/New_York': 'America/New_York' };
function fmt(d, zone, f) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false })
    .formatToParts(d).map(x => [x.type, x.value]));
  const u = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  const hh = p.hour === '24' ? '00' : p.hour;
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', hh).replace('mm', p.minute).replace('ss', p.second).replace(/^u$/, String(u));
}
const ctx = {
  Date: FakeDate, console, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
  SpreadsheetApp: { getActiveSpreadsheet: () => main, openById: id => files[id], flush() {},
    newDataValidation: () => { const b = { list: null, requireValueInList(l) { b.list = l; return b; }, setAllowInvalid() { return b; }, build: () => ({ list: b.list }) }; return b; },
    create: n => { const s = new SS('HIST'); files.HIST = s; return s; },
    getUi: () => ({ alert() {}, prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => 'KEY' }), ButtonSet: {}, Button: { OK: 'OK' }, createMenu() { return this; }, addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }) },
  Utilities: { formatDate: fmt, sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail: (to, s, b) => mails.push({ to, s, b }) },
  UrlFetchApp: { fetch: url => { fetches.push(url); return fscResponder(url); } },
  ScriptApp: { WeekDay: { MONDAY: 'MONDAY' }, getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: h => { const t = { h }; triggers.push(t); const ch = { onWeekDay: d => { t.wd = d; return ch; }, timeBased: () => ch, everyMinutes: n => { t.min = n; return ch; }, atHour: () => ch, nearMinute: () => ch, everyDays: () => ch, after: ms => { t.after = ms; return ch; }, inTimezone: z => { t.tz = z; return ch; }, create: () => t }; return ch; } }
};

// dash_quotes 수식의 뜻(같은 줄 번호의 holdings 행 → 키·종목명·GOOGLEFINANCE 값)을 그대로 흉내 낸다.
function evalDash(sh, i, j, f) {
  const r = i + 1;
  const refRow = (f.match(/holdings!\$?[A-Z]+\$?(\d+)/) || [])[1];
  const keyF = String(sh.data[i][0] || '');
  const hr = Number((keyF.match(/holdings!\$?[A-Z]+\$?(\d+)/) || [])[1] || 0);
  const hs = main.getSheetByName('holdings');
  if (!hs || !hr) return '';
  if (refRow && Number(refRow) !== r) return '#REF_MISMATCH';
  const head = hs.data[0] || [];
  const row = hs.data[hr - 1] || [];
  const v = (h) => row[head.indexOf(h)] === undefined ? '' : row[head.indexOf(h)];
  const closedAware = /closed/.test(keyF);
  if (String(v('code')) === '' || (closedAware && v('status') === 'closed')) return '';
  const m = String(v('market'));
  const code = m === 'KR' ? String(v('code')).padStart(6, '0') : String(v('code')).toUpperCase();
  const key = m + ':' + code;
  const sym = String(v('exchange')) + ':' + code;
  const q = GF[sym];
  const attrs = ['key', 'name', 'price', 'high52', 'low52', 'changepct', 'closeyest', 'tradetime', 'symbol'];
  const a = attrs[j];
  if (a === 'key') return key;
  if (a === 'name') return v('name');
  if (a === 'symbol') return sym;
  if (!q) return '';
  if (a === 'tradetime') return q.tradetime ? fmt(q.tradetime, 'Asia/Seoul', 'yyyy-MM-dd HH:mm') : '';
  return q[a] === undefined ? '' : q[a];
}
const cacheStore = {};
Object.assign(ctx, {
  CacheService: { getScriptCache: () => ({ get: k => cacheStore[k] || null, put: (k, v) => { cacheStore[k] = v; }, remove: k => { delete cacheStore[k]; } }) },
  HtmlService: { XFrameOptionsMode: {}, createHtmlOutputFromFile: () => ({ setTitle() { return this; }, addMetaTag() { return this; }, setXFrameOptionsMode() { return this; } }) },
  XmlService: { parse: () => ({ getRootElement: () => ({ getChild: () => ({ getChildren: () => [] }) }) }) }
});
// 야후 일봉 흉내(종목별 지정, 없으면 404)
const YH = {};
const yahooResp = (sym) => {
  const s = YH[sym];
  if (!s) return { getResponseCode: () => 404, getContentText: () => '{}' };
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ chart: { result: [{ timestamp: s.ts, meta: { regularMarketPrice: s.c[s.c.length - 1] }, indicators: { quote: [{ close: s.c, high: s.h, low: s.l, volume: s.c.map(() => 1000) }] } }] } }) };
};
const routeFetch = (url) => {
  const ym = url.match(/finance\/chart\/([^?]+)/);
  if (ym) return yahooResp(decodeURIComponent(ym[1]));
  if (fscResponder) return fscResponder(url);
  return { getResponseCode: () => 200, getContentText: () => '{}' };
};
ctx.UrlFetchApp = { fetch: (url) => { fetches.push(url); return routeFetch(url); }, fetchAll: (reqs) => reqs.map(r => { fetches.push(r.url); return routeFetch(r.url); }) };
fscResponder = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: '' } } }) });

vm.createContext(ctx);
['Code.gs', 'Fund.gs', 'WebApp.gs', 'Valuation.gs'].forEach(f => vm.runInContext(fs.readFileSync(__dirname + '/../src/' + f, 'utf8'), ctx));
const run = code => vm.runInContext(code, ctx);
const call = (fn, ...args) => run(fn + '(' + args.map(a => JSON.stringify(a)).join(',') + ')');
const tab = n => main.getSheetByName(n).data;
const findings = [];
let ok = 0;
const check = (c, m) => { if (c) ok++; else findings.push(m); };
module.exports = { setFetch: (fn) => { fscResponder = fn; }, props, run, call, tab, main, GF, YH, mails, files, ctx, check, findings, setNow: (iso) => { NOW = Date.parse(iso); }, getNow: () => NOW, FakeDate, RealDate, fmt, cacheStore, fetches, ok: () => ok };
