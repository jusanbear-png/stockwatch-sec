// 구글 서비스 가짜(mock)로 실제 흐름을 돌려 보는 통합 시뮬레이션.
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
  setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation(r) { this.sh.validation = r; return this; } setNote(n) { this.sh.note = n; return this; }
}
function evalCell(sh, i, j) {
  const v = sh.data[i][j];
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
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8'), ctx);
const run = code => vm.runInContext(code, ctx);
const tab = n => main.getSheetByName(n).data;
let ok = 0; const check = (c, m) => { assert.ok(c, m); ok++; };

// 1) 초기 설정
run('setup()');
check(files.HIST && files.HIST.getSheetByName('prices_daily'), '이력 파일 생성');
check(!main.getSheetByName('Sheet1'), '빈 기본 시트 삭제');
check(tab('settings').length === 39, '기본 설정값 38개(v0.9.0 APPROACH_ATR) + 머리글: ' + tab('settings').length);
run('setup()');   // 두 번 실행해도 설정이 중복되지 않아야 함
check(tab('settings').filter(r => r[0] === 'COOLDOWN_DAYS').length === 1, 'setup 재실행 시 설정 중복 없음');
// 아래 예전 흐름(보유+관심 종목의 진입 관측 메일)을 그대로 시험하려고 v0.8.9f 설정을 켠다. 기본값(FALSE)은 scenarios.test.js에서 시험.
main.getSheetByName('settings').getRange(tab('settings').findIndex(r => r[0] === 'ENTRY_ALERT_HELD') + 1, 2).setValue('TRUE');

// 2) 관심 종목(코드를 숫자로 잘못 입력) + 미국 보유 종목
main.getSheetByName('watchlist').getRange(2, 1, 1, 11).setValues([['KR', 'KRX', 5930, '삼성전자', '2026-11-27', '테스트', 'active', '', '', 70000, 'test']]);
main.getSheetByName('holdings').getRange(2, 1, 2, 13).setValues([['US', 'NASDAQ', 'AAPL', 'Apple', '2026-11-01', 160, 1, 150, '추세형', 'open', '', '', ''], ['KR', 'KRX', '005930', '삼성전자', '2026-11-01', 60000, 1, 70000, '가치형', 'open', '', '', '']]);
main.getSheetByName('valuation').getRange(2, 1, 1, 8).setValues([['KR', '005930', '삼성전자', 80000, 'KRW', '2026-11-20', 'FCFF', 'test']]);
check(main.getSheetByName('holdings').validation.list.join() === '추세형,가치형', '손절 유형 드롭다운');

// 3) 한국 과거 이력 채우기: 상승 추세 300거래일(어제까지)
props.DATA_GO_KR_KEY = 'K E Y+/=';
fscResponder = url => {
  const items = []; let d = RealDate.UTC(2025, 8, 1), i = 0;
  while (items.length < 300) { const dt = new RealDate(d); const wd = dt.getUTCDay(); if (wd && wd < 6) { items.push({ basDt: dt.toISOString().slice(0, 10).replace(/-/g, ''), srtnCd: '005930', clpr: String(40000 + i * 80), trqu: '1000', hipr: '', lopr: '' }); i++; } d += 86400000; }
  const last = items[items.length - 1].basDt;
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: { item: items } } } }), _last: last };
};
run('backfillKR()');
check(fetches[0].includes('serviceKey=KEY%2B%2F%3D'), '키 공백 제거 후 URL 인코딩');
check(fetches[0].includes('likeSrtnCd=005930'), '숫자로 입력한 코드를 6자리로 복원');
const histRows = () => files.HIST.getSheetByName('prices_daily').data.slice(1).filter(r => r[0]);
const n0 = histRows().length;
check(n0 === 300, '이력 300행 추가: ' + n0);
run('backfillKR()');
check(histRows().length === 300, '재실행 시 중복 없음');

// 이력의 마지막 날이 '오늘' 이전인지 확인하고 오늘 시세 준비
const lastClose = 40000 + 299 * 80;
GF['KRX:005930'] = { price: lastClose + 500, high52: lastClose + 600, volumeavg: 1000, marketcap: 1, volume: 5000, high: lastClose + 600, low: lastClose, tradetime: new FakeDate(NOW - 3600000), datadelay: 20, closeyest: lastClose };

// 4) 한국 장 마감 판정
run('dailyKR()');
let alerts = tab('alerts_log').slice(1).filter(r => r[0]);
check(histRows().length === 301, '오늘 가격 1행 추가');
check(!alerts.some(r => r[3] === 'ENTRY' && r[2] === '005930'), 'v0.9.0 보유 종목은 진입 관측 알림 없음(관심 종목만 · ENTRY_ALERT_HELD 무시): ' + JSON.stringify(alerts));
run('dailyKR()');
alerts = tab('alerts_log').slice(1).filter(r => r[0]);
check(alerts.filter(r => r[3] === 'STOP_FIRST_REACHED').length === 1 && mails.length === 1, 'v0.9.0 같은 날 재실행해도 첫 도달 알림·메일 1건: ' + mails.length);
check(histRows().length === 301, '같은 날 재실행해도 이력 1행');
const st = tab('rule_state').slice(1).find(r => r[0] === 'KR:005930');
check(st && st[1] === 'holding' && st[2] === true, '보유 상태 + 진입 조건 기록: ' + JSON.stringify(st));

// 5) 휴장일: 시세 시각이 어제면 저장·판정 보류
NOW = Date.parse('2026-11-30T07:20:00Z');   // 월요일인데 시세는 금요일 것
let holidayErr = '';
try { run('dailyKR()'); } catch (e) { holidayErr = String(e.message || e); }
check(/시세가 전부/.test(holidayErr), 'v0.9.0 휴장일 목록에 없는 평일 시세 정지(보유 있음) → 실행 실패(구글 기본 실패 메일): ' + holidayErr);
check(histRows().length === 301, '휴장일(시세 날짜 다름) 저장 안 함');

// 6) 한국 가치형 손절: 금요일 장 마감 판정에서 종가 ≤ 손절가 → 메일(기술적 판단 + 가치 참고)
const krMail = mails.find(m => /삼성전자/.test(m.s) || /삼성전자/.test(m.b));
check(krMail && /손절 조건 충족 · 가치형/.test(krMail.b), '가치형 손절 메일: ' + (krMail && krMail.s));
check(/기준값 80000 KRW/.test(krMail.b) && /기대값 아님/.test(krMail.b), '가치 참고 줄');
check(!/진입 조건 관측/.test(krMail.b), 'v0.7: 긴급 메일에는 진입 관측을 섞지 않음');
check(krMail.s.indexOf('[긴급] 종목감시 · [손절 조건 충족') === 0, 'v0.8.9f: 제목 앞에 [긴급] 종목감시: ' + krMail.s);
check(/한 번만 와요/.test(krMail.b), 'v0.9.0 최초 1회 안내 문장');
const mailsAfterKR = mails.length;
check(mailsAfterKR === 1, 'v0.9.0 메일 1통(첫 도달만 · 보유 종목 진입 관측 없음 · 시세 정지는 메일 대신 실행 실패): ' + mails.length);

// 7) 미국 추세형: 뉴욕 월 16:40 판정 → 기술적 판단만
NOW = Date.parse('2026-11-30T21:40:00Z');
GF['NASDAQ:AAPL'] = { price: 149, high52: 200, volumeavg: 1e7, marketcap: 1, volume: 5e6, high: 151, low: 148, tradetime: new FakeDate(NOW - 1800000), datadelay: 0, closeyest: 152 };
run('dailyUS()');
const us = mails[mails.length - 1];
check(/손절 조건 충족 · 추세형/.test(us.s) && !/가치 참고/.test(us.b), '추세형 메일에 가치 줄 없음');
alerts = tab('alerts_log').slice(1).filter(r => r[0]);
check(!alerts.some(r => r[3] === 'ENTRY' && r[2] === 'AAPL'), '보유만 한 종목은 진입 알림 없음');
// 다음 날 회복해도 미실행 확인 메일
NOW = Date.parse('2026-12-01T21:40:00Z');
GF['NASDAQ:AAPL'].price = 155; GF['NASDAQ:AAPL'].tradetime = new FakeDate(NOW - 1800000);
const nUS = mails.length;
run('dailyUS()');
check(mails.length === nUS && tab('alerts_log').slice(1).some(r => r[3] === 'STOP_REMINDER' && r[2] === 'AAPL' && r[5] === 'screen'), 'v0.9.0 회복해도 미실행 확인은 화면 기록만(메일 없음)');
// 손절가를 사후에 내리면 변경 감지
main.getSheetByName('holdings').getRange(2, 8).setValue(140);
NOW = Date.parse('2026-12-02T21:40:00Z'); GF['NASDAQ:AAPL'].tradetime = new FakeDate(NOW - 1800000);
run('dailyUS()');
check(mails.length === nUS && tab('alerts_log').slice(1).some(r => r[3] === 'STOP_STOP_CHANGED' && r[2] === 'AAPL'), 'v0.9.0 사후 손절가 변경 감지는 화면 기록만');
const n1 = mails.length;
NOW = Date.parse('2026-12-03T21:40:00Z'); GF['NASDAQ:AAPL'].tradetime = new FakeDate(NOW - 1800000);
run('dailyUS()');
check(mails.length === n1, '변경 후 조건 미충족이면 메일 없음');
// 매도 처리하면 대상에서 빠짐
main.getSheetByName('holdings').getRange(2, 10).setValue('closed');
GF['NASDAQ:AAPL'].price = 100;
NOW = Date.parse('2026-12-04T21:40:00Z'); GF['NASDAQ:AAPL'].tradetime = new FakeDate(NOW - 1800000);
run('dailyUS()');
check(mails.length === n1, '매도(closed) 후 알림 없음');

// 8) backfill_inbox: 정상 1행 + 형식 오류 1행
main.getSheetByName('backfill_inbox').getRange(2, 1, 2, 6).setValues([['2026-11-20', 'US', 'AAPL', 155, 1e6, 'search:example'], ['bad', 'US', 'AAPL', '', '', 'x']]);
run('importBackfill()');
const inbox = tab('backfill_inbox').slice(1).filter(r => r.some(v => v !== ''));
check(inbox.length === 1 && inbox[0][0] === 'bad', '형식 오류 행은 남김');
check(histRows().some(r => r[0] === '2026-11-20' && r[2] === 'AAPL'), '정상 행은 이력으로');

// 9) 트리거
run('installTriggers()');
const tg = triggers.filter(t => !t.after);
check(tg.length === 5 && tg[0].tz === 'Asia/Seoul' && tg[1].tz === 'America/New_York' && tg[2].wd === 'MONDAY' && tg.filter(t => t.h === 'watchdog').length === 2 && !tg.some(t => t.h === 'intradayCheck'), 'v0.7 트리거 5개(장 마감 2 + 월요일 + 누락 감시 2): ' + tg.map(t => t.h).join(','));
// 주간 정상 작동 메일
NOW = Date.parse('2026-12-06T23:20:00Z');   // 한국 월요일 08:20
const before = mails.length;
run('weeklyHeartbeat()');
const hbLog = tab('run_log').slice(1).filter(r => r[1] === 'weeklyHeartbeat').pop() || [];
check(mails.length === before, 'v0.9.0 주간 보고 메일 없음');
check(/daily_US: 성공/.test(String(hbLog[3])) && /보유 1종목/.test(String(hbLog[3])), 'v0.9.0 주간 점검 내용은 실행 기록에: ' + hbLog[3]);

const errors = tab('run_log').slice(1).filter(r => r[2] === 'ERROR' && !/시세가 전부/.test(String(r[3])));
check(errors.length === 0, 'run_log 오류 없음: ' + JSON.stringify(errors));
console.log(ok + ' checks passed');

// v0.3.2: V2 주소 우선, V2가 30이면 예전 주소로
fetches.length = 0;
fscResponder = url => url.includes('_V2')
  ? { getResponseCode: () => 403, getContentText: () => '{"OpenAPI_ServiceResponse":{"cmmMsgHeader":{"errMsg":"SERVICE_KEY_IS_NOT_REGISTERED_ERROR","returnReasonCode":"30"}}}' }
  : { getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: { item: [] } } } }) };
run('backfillKR()');
check(fetches[0].includes('GetStockSecuritiesInfoService_V2/getStockPriceInfo_V2') && fetches[1].includes('/service/GetStockSecuritiesInfoService/getStockPriceInfo'), 'V2 먼저, 30이면 예전 주소');
fetches.length = 0;
fscResponder = url => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: '' } } }) });
run('backfillKR()');
check(fetches.length > 0 && fetches.every(u => u.includes('_V2')), 'V2가 되면 예전 주소는 부르지 않음');
console.log('v0.3.2 checks passed');

// ---- v0.4.0 ----
// (a) backfill_inbox 자동 가져오기 + 손절가 자동 상향(미국)
{
  const inboxRows = []; let d = RealDate.UTC(2026, 9, 26);
  while (inboxRows.length < 30) { const dt = new RealDate(d); const wd = dt.getUTCDay(); if (wd && wd < 6) { const c = 100 + inboxRows.length; inboxRows.push([dt.toISOString().slice(0, 10), 'US', 'MSFT', c, 1000, 'test', c + 2, c - 2]); } d += 86400000; }
  const lastInbox = inboxRows[inboxRows.length - 1][0];
  main.getSheetByName('backfill_inbox').getRange(2, 1, inboxRows.length, 8).setValues(inboxRows);
  main.getSheetByName('holdings').getRange(4, 1, 1, 13).setValues([['US', 'NASDAQ', 'MSFT', 'Microsoft', '', 200, 1, 100, '추세형', 'open', '', '', '처음 손절']]);
  // inbox 마지막 날 다음 영업일을 '오늘'로
  let nd = RealDate.parse(lastInbox + 'T00:00:00Z') + 86400000; while ([0, 6].includes(new RealDate(nd).getUTCDay())) nd += 86400000;
  const todayUS = new RealDate(nd).toISOString().slice(0, 10);
  NOW = RealDate.parse(todayUS + 'T21:40:00Z');
  GF['NASDAQ:MSFT'] = { price: 130, high52: 140, volumeavg: 1000, marketcap: 1, volume: 900, high: 132, low: 128, tradetime: new FakeDate(NOW - 1800000), datadelay: 0, closeyest: 129 };
  const m0 = mails.length;
  run('dailyUS()');
  const hrow = tab('holdings')[3];
  check(histRows().filter(r => r[2] === 'MSFT').length === 31, 'inbox 30행 자동 반영 + 오늘 1행');
  check(tab('backfill_inbox').slice(1).every(r => r.every(v => v === '')), 'inbox 비움');
  check(hrow[7] === 118, '손절가 자동 상향 100 → 118: ' + hrow[7]);
  check(/손절 자동 상향/.test(hrow[12]) && /ATR22\(4\)/.test(hrow[12]), '근거 메모: ' + hrow[12]);
  check(mails.length === m0, 'v0.9.0 손절가 상향은 메일 없음(화면 기록만): ' + mails.length);
  check(tab('alerts_log').slice(1).some(r => r[3] === 'STOP_RAISED' && r[2] === 'MSFT'), 'alerts_log에 STOP_RAISED');
  run('dailyUS()');
  check(tab('holdings')[3][7] === 118 && mails.length === m0, '같은 날 재실행 시 추가 상향·메일 없음');
  // 다음 날 하락 → 손절가는 내려가지 않음
  let nd2 = nd + 86400000; while ([0, 6].includes(new RealDate(nd2).getUTCDay())) nd2 += 86400000;
  NOW = RealDate.parse(new RealDate(nd2).toISOString().slice(0, 10) + 'T21:40:00Z');
  Object.assign(GF['NASDAQ:MSFT'], { price: 120, high: 125, low: 119, tradetime: new FakeDate(NOW - 1800000) });
  run('dailyUS()');
  check(tab('holdings')[3][7] === 118, '하락해도 손절가 유지(내리지 않음)');
  const apm = mails.slice(m0);
  check(apm.length === 1 && apm[0].s.indexOf('[확인] 종목감시 · [손절선 접근 · 추세형] Microsoft') === 0, 'v0.9.0 종가 120 ≤ 손절가 118 + 1×ATR → 손절선 접근 첫 메일([확인]): ' + apm.map(m => m.s));
  // 설정으로 끄기
  const setRow = tab('settings').findIndex(r => r[0] === 'STOP_AUTO_RAISE');
  main.getSheetByName('settings').getRange(setRow + 1, 2).setValue('FALSE');
  let nd3 = nd2 + 86400000; while ([0, 6].includes(new RealDate(nd3).getUTCDay())) nd3 += 86400000;
  NOW = RealDate.parse(new RealDate(nd3).toISOString().slice(0, 10) + 'T21:40:00Z');
  Object.assign(GF['NASDAQ:MSFT'], { price: 200, high: 202, low: 198, tradetime: new FakeDate(NOW - 1800000) });
  run('dailyUS()');
  check(tab('holdings')[3][7] === 118, 'STOP_AUTO_RAISE=FALSE면 상향 안 함');
  check(mails.slice(m0).length === 1, 'v0.9.0 접근이 풀려도 바로 다시 메일 없음');
  main.getSheetByName('settings').getRange(setRow + 1, 2).setValue('TRUE');
}
// (b) 한국 빈 날짜 자동 채움: 어제 자료가 이력에 없으면 금융위원회 응답에서 더함(오늘 날짜 행은 무시)
{
  NOW = Date.parse('2026-12-08T07:20:00Z');   // 한국 화 16:20
  fetches.length = 0;
  fscResponder = url => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: { item: [
    { basDt: '20261207', srtnCd: '005930', clpr: '64000', trqu: '1000', hipr: '64500', lopr: '63500' },
    { basDt: '20261208', srtnCd: '005930', clpr: '99999', trqu: '1', hipr: '1', lopr: '1' }] } } } }) });
  Object.assign(GF['KRX:005930'], { tradetime: new FakeDate(NOW - 3600000) });
  run('dailyKR()');
  const kr = histRows().filter(r => r[2] === '005930');
  check(fetches.some(u => u.includes('likeSrtnCd=005930') && u.includes('beginBasDt=20261124')), '최근 14일 조회: ' + fetches[0]);
  check(kr.some(r => r[0] === '2026-12-07' && r[7] === 'FSC' && r[5] === 64500), '어제 빈 날짜 채움(고가 포함)');
  check(kr.filter(r => r[0] === '2026-12-08').length === 1 && kr.find(r => r[0] === '2026-12-08')[7] === 'GF', '오늘 행은 GOOGLEFINANCE 종가 1행만');
  // API 실패해도 판정은 계속
  fscResponder = url => { throw new Error('network down'); };
  NOW = Date.parse('2026-12-09T07:20:00Z'); Object.assign(GF['KRX:005930'], { tradetime: new FakeDate(NOW - 3600000) });
  run('dailyKR()');
  const lastLog = tab('run_log').filter(r => r[1] === 'daily_KR').pop();
  check(lastLog[2] === 'OK' && /빈 날짜 채움 실패/.test(lastLog[3]), 'API 실패해도 판정 OK + 기록: ' + lastLog[3]);
}
const errors2 = tab('run_log').slice(1).filter(r => r[2] === 'ERROR' && !/시세가 전부/.test(String(r[3])));   // v0.9.0 예상된 휴장일 실행 실패 제외
check(errors2.length === 0, 'v0.4 run_log 오류 없음: ' + JSON.stringify(errors2));

// v0.8.9: 분기 재무 자동 수집 판단 — run_log ts가 날짜(Date)로 읽혀도 비교돼야 함
{
  ctx.__rows = [{ job: 'fund', status: 'OK', ts: new FakeDate(Date.parse('2026-11-03T01:00:00Z')), detail: '점수 400개(v0.7.5 ...)' }];
  check(run("quarterlyFundDue_('2026-11-10', __rows, null)").due === false, '11월 완료 기록(Date) 있으면 다시 안 함');
  check(run("quarterlyFundDue_('2026-11-10', [], null)").due === true, '11월 기록 없으면 시작');
  check(run("quarterlyFundDue_('2026-11-10', [], { stage: 'collect' })").due === false, '수집 진행 중이면 시작 안 함');
  check(run("quarterlyFundDue_('2026-11-10', [], { stage: 'done' })").due === true, '지난 수집이 끝난 상태면 시작');
  check(run("quarterlyFundDue_('2026-12-01', [], null)").due === false, '12월은 분기 수집 달 아님');
  check(run("quarterlyFundDue_('2027-02-01', __rows, null)").due === false, '2월 아님');
  check(run("quarterlyFundDue_('2026-11-10', [{ job: 'fund', status: 'OK', ts: '2026-11-04 09:00:00', detail: '점수 3개' }], null)").due === false, '문자열 ts도 비교');
}
console.log('v0.4.0 checks passed (total ' + ok + ')');
