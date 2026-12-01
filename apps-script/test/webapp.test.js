// v0.8.2 최종 웹 앱(WebApp.gs + Dashboard.html) 단위·저장·보안·원칙 시험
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
  SpreadsheetApp: { getActiveSpreadsheet: () => main, openById: () => main, flush() {}, create: () => { const h = new SS(); h.insertSheet('Sheet1'); return h; },
    newDataValidation: () => ({ requireValueInList() { return this; }, setAllowInvalid() { return this; }, build() { return {}; } }),
    getUi: () => ({ alert() {}, createMenu() { return this; }, addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }) },
  HtmlService: {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createHtmlOutputFromFile: (f) => { lastHtmlOut = { file: f, title: '', xframe: '', meta: {} }; return { setTitle(x) { lastHtmlOut.title = x; return this; }, addMetaTag(k, v) { lastHtmlOut.meta[k] = v; return this; }, setXFrameOptionsMode(x) { lastHtmlOut.xframe = x; return this; } }; }
  },
  Utilities: { formatDate: () => '2026-11-30', sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail() {} },
  UrlFetchApp: { fetch: () => ({ getContentText: () => JSON.stringify({ status: '000', list: [{ rcept_dt: '20261115', report_nm: '분기보고서', rcept_no: '202611150001' }] }) }) },
  XmlService: { parse: () => ({ getRootElement: () => ({ getChild: () => ({ getChildren: () => [] }) }) }) },
  ScriptApp: { WeekDay: { MONDAY: 'MONDAY' }, getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased() { return this; }, onWeekDay() { return this; }, atHour() { return this; }, nearMinute() { return this; }, everyDays() { return this; }, after() { return this; }, inTimezone() { return this; }, create() {} }) }
};
vm.createContext(ctx);
vm.runInContext(
  fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/Fund.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/WebApp.gs', 'utf8'),
  ctx
);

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
main.getSheetByName('universe').getRange(2, 1, 1, 12).setValues([
  ['KR', '005930', '예시전자', '00126380', 'KOSPI', 300e12, 300e12, 1, '', '', 'Y', '2026-11-26']
]);
main.getSheetByName('scores').getRange(2, 1, 1, 61).setValues([[
  'KR', '005930', '예시전자', '26', '일반', '순위', 8.8, 1.0, '1/10', 2, 1.8, 1.5, 1.8, 1.7, '9/10',
  1, 1, 1, 'N/A', 1, 1, 1, 1, 1, 1, '', '', '', '',
  0.15, 10.0, 1.2, 0.1, 0.2, 'N/A', 0.45, 200e12, 30e12, 'CFS', '2026 3분기보고서', '2026-11-26', 10, 'v0.7.6', '',
  7.8, 8.8, 'Q2', 1, 1, 1, 'N/A', 0.9, 0.6, 1, 0.8, 0.9, 0.8, '', '', '', ''
]]);

t('doGet: Dashboard.html·v0.8.4 제목·모바일 viewport 메타 태그 반환', () => {
  vm.runInContext('doGet()', ctx);
  assert.strictEqual(lastHtmlOut.file, 'Dashboard');
  assert.ok(/0\.8\.4/.test(lastHtmlOut.title), lastHtmlOut.title);
  assert.ok(/width=device-width/.test(lastHtmlOut.meta.viewport || ''), '모바일 viewport 필수');
});

t('getDashboardData: 실데이터 반환 · N/A 보존 · API 키 미노출', () => {
  const data = vm.runInContext('getDashboardData()', ctx);
  assert.ok(!/SECRET_DART_999|SECRET_PORTAL_888/.test(JSON.stringify(data)));
  assert.strictEqual(data.fx, 1380);
  assert.strictEqual(data.scoresKR[0].na_filled.join(','), 'Q2');
  assert.strictEqual(data.scoresKR[0].s.Q2, null);
});

t('v0.8.1 입력 저장: 현금·안전장치·보유(손절가 보호)·★관심·관심이유', () => {
  vm.runInContext('saveCashAndGuards({ cashKrw: 6000000, cashUsd: 1500, maxPosKrw: 8000000, maxHoldings: 12, maxHitPct: 3 })', ctx);
  const d1 = vm.runInContext('getDashboardData()', ctx);
  assert.strictEqual(Number(d1.settings.CASH_KRW), 6000000);
  assert.strictEqual(Number(d1.settings.MAX_HIT_PCT), 3);

  vm.runInContext("updateHoldingRow('KR', '005930', 15, 76000, '메모 갱신')", ctx);
  const d2 = vm.runInContext('getDashboardData()', ctx);
  assert.strictEqual(d2.holdings[0].qty, 15);
  assert.strictEqual(d2.holdings[0].buy_price, 76000);
  assert.strictEqual(d2.holdings[0].stop_price, 68000, '손절가는 절대 변경되면 안 됨');

  const wAdd = vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '테스트 이유')", ctx);
  assert.strictEqual(wAdd.watched, true);
  vm.runInContext("updateWatchReason('KR', '005930', '수정된 이유')", ctx);
  const d3 = vm.runInContext('getDashboardData()', ctx);
  assert.strictEqual(d3.watchlist.length, 1);
  assert.strictEqual(d3.watchlist[0].reason, '수정된 이유');
  const wRem = vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '')", ctx);
  assert.strictEqual(wRem.watched, false);
});

t('v0.8.2 정성 qual 탭 저장 및 getStockExtras(공시·커뮤니티 링크·키 미노출)', () => {
  vm.runInContext("saveQualNote('KR', '005930', '예시전자', { rev_mix: '메모리 60%', moat_level: '넓음', moat_tags: '규모의 경제', swot_s: '강점', swot_w: '약점', swot_o: '기회', swot_t: '위협', pre_mortem: '마진 하락' })", ctx);
  const d = vm.runInContext('getDashboardData()', ctx);
  assert.strictEqual(d.quals['KR:005930'].moat_level, '넓음');
  const ex = vm.runInContext("getStockExtras('KR', '005930', '예시전자')", ctx);
  assert.ok(!/SECRET_DART_999/.test(JSON.stringify(ex)), '공시 결과에 DART 키 노출 금지');
  assert.strictEqual(ex.filings.length, 1);
  assert.ok(ex.communityLinks.length >= 1);
});

t('refreshSingleStock: 실시간 주가 기준 PER·PBR 계산', () => {
  ctx.readQuotes_ = () => ({ 'KR:005930': { price: 90000, high52: 95000, marketcap: 360e12, tradetime: new Date('2026-11-30T06:00:00Z') } });
  const r = vm.runInContext("refreshSingleStock('KR', '005930')", ctx);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.per_live, 12);
  assert.strictEqual(r.pbr_live, 1.44);
});

t('Dashboard.html 원칙 준수(하프 켈리·승률 없음, 입력 저장·채움 배지 포함)', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/saveCashAndGuards/.test(html) && /updateHoldingRow/.test(html) && /toggleWatchlistItem/.test(html) && /saveQualNote/.test(html));
  assert.ok(/채움 /.test(html) && /내 규칙 점검/.test(html));
  assert.ok(!/하프 켈리|승률/.test(html), '금지 문구 포함됨');
});

t('v0.8.4 2단계 고속 로딩(getFastData + getScoresData) 및 원화 정수 반올림', () => {
  const fast = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(fast.holdings.length, 1);
  assert.strictEqual(fast.scoresKR, undefined, 'getFastData는 무거운 scores를 포함하지 않음');
  const sc = vm.runInContext('getScoresData()', ctx);
  assert.strictEqual(sc.scoresKR.length, 1);
  vm.runInContext('saveCashAndGuards({ cashKrw: 1332898.0000000002 })', ctx);
  const f2 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(Number(f2.settings.CASH_KRW), 1332898, '부동소수점 오차 없이 정수 저장');
});
console.log('webapp ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
