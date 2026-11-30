// v0.8.0 웹 앱(WebApp.gs + Dashboard.html) 단위·보안·원칙 시험
const fs = require('fs'), vm = require('vm'), assert = require('assert');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, '\n  ', e.stack || e); } };

class Sheet {
  constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; }
  ensure(r, c) { while (this.data.length < r) this.data.push([]); for (const row of this.data) while (row.length < c) row.push(''); }
  getRange(a, b, nr, nc) { return new Range(this, a, b, nr || 1, nc || 1); }
  getDataRange() { const w = Math.max(1, ...this.data.map(r => r.length)); return new Range(this, 1, 1, Math.max(1, this.data.length), w); }
  getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(v => v !== '')) return i + 1; return 0; }
  getMaxRows() { return this.maxRows; }
  setFrozenRows() {} setName(n) { this.name = n; }
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  setValues(v) { this.sh.ensure(this.r + v.length - 1, this.c + v[0].length - 1); v.forEach((row, i) => row.forEach((x, j) => { this.sh.data[this.r - 1 + i][this.c - 1 + j] = x; })); return this; }
  setValue(x) { return this.setValues([[x]]); }
  getValues() { this.sh.ensure(this.r + this.nr - 1, this.c + this.nc - 1); return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this.sh.data[this.r - 1 + i][this.c - 1 + j])); }
  clearContent() { return this; } setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation() { return this; } setNote() { return this; }
}
class SS {
  constructor() { this.sheets = []; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; } deleteSheet() {} getId() { return 'MAIN'; }
}

const main = new SS();
const props = { DART_KEY: 'SECRET_DART_999', DATA_GO_KR_KEY: 'SECRET_PORTAL_888', US_FRESHNESS: '0일 전 계산(정상)' };
let lastHtmlOut = null;
const ctx = {
  Date, console, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
  SpreadsheetApp: { getActiveSpreadsheet: () => main, openById: () => main, flush() {}, create: () => { const h = new SS(); h.insertSheet("Sheet1"); return h; },
    newDataValidation: () => ({ requireValueInList() { return this; }, setAllowInvalid() { return this; }, build() { return {}; } }),
    getUi: () => ({ alert() {}, createMenu() { return this; }, addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }) },
  HtmlService: {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createHtmlOutputFromFile: (f) => { lastHtmlOut = { file: f, title: '', xframe: '' }; return { setTitle(x) { lastHtmlOut.title = x; return this; }, setXFrameOptionsMode(x) { lastHtmlOut.xframe = x; return this; } }; }
  },
  Utilities: { formatDate: () => '2026-11-30 15:10:00', sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail() {} },
  ScriptApp: { WeekDay: { MONDAY: 'MONDAY' }, getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased() { return this; }, onWeekDay() { return this; }, atHour() { return this; }, nearMinute() { return this; }, everyDays() { return this; }, after() { return this; }, inTimezone() { return this; }, create() {} }) }
};
vm.createContext(ctx);
vm.runInContext(
  fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/Fund.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/WebApp.gs', 'utf8'),
  ctx
);

// 기본 탭 준비
vm.runInContext('setup()', ctx);
const dq = main.insertSheet('dash_quotes');
dq.getRange(1, 1, 3, 9).setValues([
  ['key', 'name', 'price', 'high52', 'low52', 'changepct', 'closeyest', 'tradetime', 'symbol'],
  ['KR:005930', '예시전자', 80000, 90000, 60000, 1.5, 78800, '2026-11-30 15:00', 'KRX:005930'],
  ['MKT:USDKRW', '원/달러 환율', 1380, '', '', -0.2, 1383, '2026-11-30 15:00', 'CURRENCY:USDKRW']
]);
main.getSheetByName('holdings').getRange(2, 1, 1, 13).setValues([
  ['KR', 'KRX', '005930', '예시전자', '2026-11-01', 75000, 10, 68000, '가치형', 'open', '', '', '손절: ATR22(4,000)']
]);
main.getSheetByName('scores').getRange(2, 1, 1, 61).setValues([[
  'KR', '005930', '예시전자', '26', '일반', '순위', 8.8, 1.0, '1/10', 2, 1.8, 1.5, 1.8, 1.7, '9/10',
  1, 1, 1, 'N/A', 1, 1, 1, 1, 1, 1, '', '', '', '',
  0.15, 10.0, 1.2, 0.1, 0.2, 'N/A', 0.45, 200e12, 30e12, 'CFS', '2026 3분기보고서', '2026-11-26', 10, 'v0.7.6', '',
  7.8, 8.8, 'Q2', 1, 1, 1, 'N/A', 0.9, 0.6, 1, 0.8, 0.9, 0.8, '', '', '', ''
]]);

t('doGet이 Dashboard.html과 v0.8.0 제목을 반환', () => {
  vm.runInContext('doGet()', ctx);
  assert.strictEqual(lastHtmlOut.file, 'Dashboard');
  assert.ok(/0\.8\.0/.test(lastHtmlOut.title), lastHtmlOut.title);
});

t('getDashboardData: 실데이터 반환 · N/A 보존 · API 키 미노출', () => {
  const data = vm.runInContext('getDashboardData()', ctx);
  const raw = JSON.stringify(data);
  assert.ok(!/SECRET_DART_999|SECRET_PORTAL_888/.test(raw), 'API 키가 절대 노출되면 안 됨');
  assert.strictEqual(data.fx, 1380);
  assert.strictEqual(data.holdings.length, 1);
  assert.strictEqual(data.holdings[0].atr_mult, 3.0);
  assert.strictEqual(data.scoresKR.length, 1);
  assert.strictEqual(data.scoresKR[0].na_filled.join(','), 'Q2');
  assert.strictEqual(data.scoresKR[0].s.Q2, null, 'N/A는 0이 아니라 null');
  assert.strictEqual(data.scoresKR[0].total_known, 7.8);
});

t('refreshSingleStock: 실시간 주가 기준 PER·PBR 계산', () => {
  ctx.readQuotes_ = () => ({ 'KR:005930': { price: 90000, high52: 95000, marketcap: 360e12, tradetime: new Date('2026-11-30T06:00:00Z') } });
  const r = vm.runInContext("refreshSingleStock('KR', '005930')", ctx);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.per_live, 12);
  assert.strictEqual(r.pbr_live, 1.44);
});

t('Dashboard.html 원칙 준수(목표 비중·하프 켈리·승률 문구 없음, 채움 배지 포함)', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/getDashboardData/.test(html) && /refreshSingleStock/.test(html));
  assert.ok(/채움 /.test(html) && /내 규칙 점검/.test(html));
  assert.ok(!/하프 켈리|승률/.test(html), '금지 문구 포함됨');
});

console.log('webapp ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
