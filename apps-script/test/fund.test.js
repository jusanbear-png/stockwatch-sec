// 4단계(Fund.gs) 시험: 순수 계산 단위 시험 + 가짜 DART·금융위원회 응답으로 전체 흐름 시뮬레이션
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const code = fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8') + '\n' + fs.readFileSync(__dirname + '/../src/Fund.gs', 'utf8');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.stack.split('\n').slice(0, 3).join('\n   ')); } }

// ---------- 가짜 DART 재무제표 만들기 ----------
// co: {fy: {Y: {rev, oi, nip, ni, eqp, eq, cash, debt, cfo, div, bb, da}}, cum: {Y: {...9개월 누적}}, bsq: {...분기말}}
function row(sj, id, nm, amt) { return Object.assign({ sj_div: sj, account_id: id, account_nm: nm }, amt); }
function s(v) { return v === null || v === undefined ? '' : String(v); }
function annualList(co, Y, opt = {}) {
  const c = co.fy[Y] || {}, p = co.fy[Y - 1] || {}, q = co.fy[Y - 2] || {};
  const A = k => ({ thstrm_amount: s(c[k]), frmtrm_amount: s(p[k]), bfefrmtrm_amount: s(q[k]) });
  const B = k => ({ thstrm_amount: s(c[k]), frmtrm_amount: s(p[k]) });          // 재무상태표는 두 기간만
  const L = [
    row('BS', 'ifrs-full_CashAndCashEquivalents', '현금및현금성자산', B('cash')),
    row('BS', '-표준계정코드 미사용-', '단기차입금', B('debt')),
    row('BS', 'ifrs-full_EquityAttributableToOwnersOfParent', '지배기업 소유주지분', B('eqp')),
    row('BS', 'ifrs-full_Equity', '자본총계', B('eq')),
    row('IS', 'ifrs-full_Revenue', opt.revName || '매출액', A('rev')),
    row('IS', '-표준계정코드 미사용-', '영업이익(손실)', A('oi')),
    row('IS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', A('ni')),
    row('IS', '-표준계정코드 미사용-', '지배기업의 소유주에게 귀속되는 당기순이익(손실)', A('nip')),
    row('CIS', 'ifrs-full_ComprehensiveIncomeAttributableToOwnersOfParent', '지배기업 소유주지분', A('nip')),
    row('CF', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', '영업활동현금흐름', A('cfo')),
    row('CF', '-표준계정코드 미사용-', '배당금의 지급', { thstrm_amount: s(c.div === undefined ? '' : -c.div), frmtrm_amount: s(p.div === undefined ? '' : -p.div), bfefrmtrm_amount: s(q.div === undefined ? '' : -q.div) }),
    row('CF', '-표준계정코드 미사용-', '비지배지분에 대한 배당금의 지급', { thstrm_amount: '-999', frmtrm_amount: '-999', bfefrmtrm_amount: '-999' }),
    row('CF', '-표준계정코드 미사용-', '자기주식의 취득', { thstrm_amount: s(c.bb ? -c.bb : ''), frmtrm_amount: s(p.bb ? -p.bb : ''), bfefrmtrm_amount: s(q.bb ? -q.bb : '') })
  ];
  if (opt.da) L.push(row('CF', '-표준계정코드 미사용-', '감가상각비', A('da')));
  return L;
}
function quarterList(co, Y) {
  const c = co.cum[Y] || {}, p = co.cum[Y - 1] || {}, b = co.bsq[Y] || {};
  const I = k => ({ thstrm_amount: '1', thstrm_add_amount: s(c[k]), frmtrm_q_amount: '1', frmtrm_add_amount: s(p[k]) });
  const C = k => ({ thstrm_amount: s(c[k]), frmtrm_amount: s(p[k]) });
  return [
    row('BS', 'ifrs-full_CashAndCashEquivalents', '현금및현금성자산', { thstrm_amount: s(b.cash), frmtrm_amount: '777' }),
    row('BS', '-표준계정코드 미사용-', '단기차입금', { thstrm_amount: s(b.debt), frmtrm_amount: '777' }),
    row('BS', 'ifrs-full_EquityAttributableToOwnersOfParent', '지배기업 소유주지분', { thstrm_amount: s(b.eqp), frmtrm_amount: '777' }),
    row('IS', 'ifrs-full_Revenue', '매출액', I('rev')),
    row('IS', 'dart_OperatingIncomeLoss', '영업이익', I('oi')),
    row('IS', 'ifrs-full_ProfitLoss', '분기순이익', I('ni')),
    row('IS', 'ifrs-full_ProfitLossAttributableToOwnersOfParent', '지배기업 소유주지분', I('nip')),
    row('CF', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', '영업활동으로 인한 현금흐름', C('cfo'))
  ];
}

// 좋은 회사: 매년 성장, 흑자, 순현금, 배당 50%
function goodCo() {
  const fy = {};
  for (let Y = 2015; Y <= 2025; Y++) {
    const k = 1 + (Y - 2015) * 0.1;
    fy[Y] = { rev: Math.round(1000 * k), oi: Math.round(150 * k), ni: Math.round(110 * k), nip: Math.round(100 * k), eqp: Math.round(800 * k), eq: Math.round(850 * k), cash: 300, debt: 100, cfo: Math.round(140 * k), div: Math.round(50 * k), bb: 0 };
  }
  // 9개월 누적: 2026 성장 가속(+30%), 2025 +10%, 2024 +5%
  const cum = { 2026: { rev: 1560, oi: 240, ni: 170, nip: 160, cfo: 200 }, 2025: { rev: 1200, oi: 180, ni: 130, nip: 120, cfo: 150 }, 2024: { rev: 1090, oi: 160, ni: 120, nip: 110, cfo: 140 }, 2023: { rev: 1040, oi: 150, ni: 110, nip: 100, cfo: 130 } };
  const bsq = { 2026: { cash: 400, debt: 50, eqp: 2000 } };
  return { fy, cum, bsq };
}

const ctx = {}; vm.createContext(ctx);
vm.runInContext(code + '\nthis.FLib = FLib; this.Lib = Lib;', ctx);
const F = ctx.FLib;

t('normName 번호·괄호·공백 제거', () => {
  assert.strictEqual(F.normName('Ⅰ. 매출액(주석 3)'), '매출액');
  assert.strictEqual(F.normName('영업이익(손실)'), '영업이익');
  assert.strictEqual(F.normName(' 1. 당기순이익 (손실) '), '당기순이익');
});
t('pick: ID 우선, 없으면 이름', () => {
  const L = annualList(goodCo(), 2025);
  assert.strictEqual(F.pick(L, F.ITEMS.oi).account_nm, '영업이익(손실)');
  assert.strictEqual(F.pick(L, F.ITEMS.ni_parent).sj_div, 'IS', '포괄손익 귀속 줄이 아니라 손익계산서 줄');
});
t('periodValues 사업보고서 3기간', () => {
  const L = annualList(goodCo(), 2025);
  const c = F.periodValues(L, 'annual', 'cur'), p2 = F.periodValues(L, 'annual', 'prev2');
  assert.strictEqual(c.rev, 2000); assert.strictEqual(c.nip === undefined, true);
  assert.strictEqual(c.ni_parent, 200); assert.strictEqual(c.div, 100, '비지배 배당은 빼고 부호는 양수');
  assert.strictEqual(c.bb, 0); assert.strictEqual(c.debt, 100); assert.strictEqual(c.da, null, '감가상각 줄이 없으면 모름');
  assert.strictEqual(p2.rev, 1800); assert.strictEqual(p2.eq_parent, null, '재무상태표 전전기는 없음');
});
t('cancelRatio: 총계 줄 우선, 소계 제외, 최대 1', () => {
  const L = [
    { acqs_mth1: '배당가능이익범위 이내 취득', acqs_mth2: '직접취득', acqs_mth3: '장내직접취득', change_qy_acqs: '1,000', change_qy_incnr: '600' },
    { acqs_mth1: '배당가능이익범위 이내 취득', acqs_mth2: '소계', acqs_mth3: '소계', change_qy_acqs: '1,000', change_qy_incnr: '600' },
    { acqs_mth1: '총계', acqs_mth2: '총계', acqs_mth3: '총계', change_qy_acqs: '1,000', change_qy_incnr: '600' }];
  assert.strictEqual(F.cancelRatio(L), 0.6);
  assert.strictEqual(F.cancelRatio(L.slice(0, 2)), 0.6, '총계 없으면 소계 뺀 줄 합');
  assert.strictEqual(F.cancelRatio([{ acqs_mth1: '총계', change_qy_acqs: '100', change_qy_incnr: '300' }]), 1);
  assert.strictEqual(F.cancelRatio([{ acqs_mth1: '총계', change_qy_acqs: '-', change_qy_incnr: '-' }]), 0);
  assert.strictEqual(F.cancelRatio([]), null);
});
function goodBuilt() {
  const co = goodCo();
  const raw = { fs: 'CFS', annual: {}, quarter: {}, tsk: {}, qcode: '11014' };
  [2025, 2023, 2021, 2019, 2017].forEach(Y => { raw.annual[Y] = annualList(co, Y); });
  [2026, 2025, 2024].forEach(Y => { raw.quarter[Y] = quarterList(co, Y); });
  return F.buildCompany(raw);
}
t('buildCompany: 연도 병합(재무상태표는 오래된 보고서로 채움)', () => {
  const c = goodBuilt();
  assert.strictEqual(c.fy[2023].eq_parent, Math.round(800 * 1.8), '2023 자본은 2023 사업보고서 당기 값');
  assert.strictEqual(c.fy[2015].rev, 1000);
  assert.strictEqual(c.cum[2026].rev, 1560); assert.strictEqual(c.cum[2023].rev, 1040);
  assert.strictEqual(c.bs.eq_parent, 2000); assert.strictEqual(c.bs.year, 2026);
});
t('TTM = 사업연도 + 올해 누적 − 작년 누적', () => {
  const c = goodBuilt();
  assert.strictEqual(F.ttm(c, 2025, 'rev'), 2000 + 1560 - 1200);
  assert.strictEqual(F.ttm(c, 2025, 'rev', 1), 1900 + 1200 - 1090);
  assert.strictEqual(F.ttm(c, 2025, 'rev', 2), 1800 + 1090 - 1040);
  assert.strictEqual(F.ttm(Object.assign({}, c, { qcode: '' }), 2025, 'rev'), 2000, '분기보고서 없으면 사업연도');
});
t('lowPct', () => {
  assert.strictEqual(F.lowPct([10, 12, 14, 16, 18], 9), 0);
  assert.strictEqual(F.lowPct([10, 12, 14, 16, 18], 15), 0.6);
  assert.strictEqual(F.lowPct([10, 12, 14, 16], 9), null, '5개 미만');
  assert.strictEqual(F.lowPct([10, 12, 14, 16, 18, null, -3], 9), 0, '적자 해 제외 후 5개');
  assert.strictEqual(F.lowPct([10, 12, 14, 16, 18], null), null, '현재 PER 계산 불가');
});
t('좋은 회사: 10개 조건 판정과 총점', () => {
  const c = goodBuilt();
  const ye = {}; for (let Y = 2016; Y <= 2025; Y++) ye[Y] = 20 * (100 + 10 * (Y - 2015));   // PER 20배 내내
  const m = F.metrics(c, 2025, { mcapNow: 15 * 240, yearend: ye });                       // 지금 PER 15배(가장 낮음)
  const J = F.judgeGeneral(m, { sectorRoe: 0.05 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(J)), { P1: 1, P2: 1, Q1: 1, Q2: 1, G1: 1, G2: 1, V1: 1, V2: 1, S1: 1, S2: 1 });
  const T = F.total(J, 'general');
  assert.strictEqual(T.total, 10); assert.ok(T.eligible); assert.strictEqual(T.judged, 10);   // v0.7.1~: 10점 만점
  assert.ok(Math.abs(m.roe - 240 / 2000) < 1e-9);
});
t('Q2: 순차입금·EBITDA 경우들', () => {
  const base = { ni: [1, 1, 1], roe: null, cfo_years: 0, rev3: [null, null], rev_ttm: null, per_pct: null, pbr_pct: null, ret: [{ divOnly: null }, {}, {}] };
  const j = o => F.judgeGeneral(Object.assign({}, base, o), {}).Q2;
  assert.strictEqual(j({ netdebt: -5, oi_ttm: 10, ebitda: null }), 1, '순현금 + 영업흑자');
  assert.strictEqual(j({ netdebt: 35, oi_ttm: 10, ebitda: null }), 'N/A', '감가상각 모르고 영업이익 기준 3배 초과');
  assert.strictEqual(j({ netdebt: 35, oi_ttm: 10, ebitda: 10 }), 0, '3.5배');
  assert.strictEqual(j({ netdebt: 35, oi_ttm: 10, ebitda: 12 }), 1, '2.9배');
  assert.strictEqual(j({ netdebt: 20, oi_ttm: 10, ebitda: null }), 1, '영업이익 기준 2배 → EBITDA 기준도 통과');
  assert.strictEqual(j({ netdebt: 20, oi_ttm: -1, ebitda: -1 }), 0, 'EBITDA 적자 + 순차입');
  assert.strictEqual(j({ netdebt: null, oi_ttm: 10, ebitda: 10 }), 'N/A');
});
t('주주환원: 자사주 소각 비율을 모르면', () => {
  const base = { ni: [100, 100, 100], roe: null, cfo_years: 0, rev3: [null, null], rev_ttm: null, per_pct: null, pbr_pct: null, netdebt: null, oi_ttm: null };
  const j = ret => F.judgeGeneral(Object.assign({}, base, { ret }), {});
  let r = j([{ total: null, divOnly: 45, known: false }, { total: 40, known: true }, { total: 30, known: true }]);
  assert.strictEqual(r.S1, 1, '배당만으로 40% 이상이면 충족'); assert.strictEqual(r.S2, 'N/A');
  r = j([{ total: null, divOnly: 20, known: false }, { total: 40, known: true }, { total: 30, known: true }]);
  assert.strictEqual(r.S1, 'N/A', '배당만으로 미달이면 모름');
  r = j([{ total: 0, divOnly: 0, known: true }, { total: 0, known: true }, { total: 0, known: true }]);
  assert.strictEqual(r.S1, 0, '배당·자사주 없음 = 확인된 0'); assert.strictEqual(r.S2, 0, '전부 0은 유지로 치지 않음');
});
t('total: 판정 부족', () => {
  const J = { P1: 1, P2: 'N/A', Q1: 1, Q2: 'N/A', G1: 1, G2: 0, V1: 'N/A', V2: 1, S1: 0, S2: 'N/A' };
  const T = F.total(J, 'general');
  assert.strictEqual(T.judged, 6); assert.strictEqual(T.eligible, false); assert.strictEqual(T.total, 4, 'v0.7.1~: 자료 부족도 참고 점수는 남김(순위 제외)');
  const T2 = F.total({ P1: 1, P2: 0, Q1: 1, Q2: 1, G1: 1, G2: 0, V1: 'N/A', V2: 1, S1: 0, S2: 1 }, 'general');
  assert.strictEqual(T2.total, 6); assert.ok(T2.eligible, '9개 판정 → 순위 자격');
  const TF = F.total({ F1: 1, F2: 'N/A', F3: 1, F4: 0 }, 'financial');
  assert.ok(TF.eligible, '금융 3개 판정·빈 분류 없음'); assert.strictEqual(TF.total, 2);
});
t('v0.7.4 fillNA: 모르는 조건만 동종 중앙값으로', () => {
  const S = { P1: 1, P2: 'N/A', Q1: 0.5, Q2: 'N/A' };
  const F2 = F.fillNA(S, k => (k === 'P2' ? 0.6 : null));
  assert.strictEqual(F2.filled.join(','), 'P2'); assert.strictEqual(F2.S.P2, 0.6); assert.strictEqual(F2.S.Q2, 'N/A', '동종 값도 없으면 그대로'); assert.strictEqual(F2.S.P1, 1);
});
t('금융업·제외 규칙', () => {
  assert.ok(F.isFinancialKR('641', '하나은행', []));
  assert.ok(F.isFinancialKR('64992', 'KB금융', ['KB금융']));
  assert.ok(!F.isFinancialKR('64992', 'SK', ['금융지주']), '일반 지주회사는 일반 점수');
  assert.ok(!F.isFinancialKR('264', '삼성전자', []));
  // v0.7.2~0.7.3: 세 자리 649·64992는 이름으로, 다섯 자리 649xx 금융 코드는 그대로 금융
  assert.ok(!F.isFinancialKR('649', '쿠쿠홀딩스', ['금융지주']), '비금융 지주(세 자리 649)');
  assert.ok(F.isFinancialKR('649', 'BNK금융지주', ['금융지주']));
  assert.ok(F.isFinancialKR('64921', '아무개카드', []), '다섯 자리 카드·할부 코드는 금융');
  assert.ok(F.isFinancialKR('64911', '아무개리스', []), '리스업');
  assert.strictEqual(F.excludeReasonKR({ code: '005935', name: '삼성전자우', mkt: 'KOSPI' }), '우선주·종류주');
  assert.strictEqual(F.excludeReasonKR({ code: '00088K', name: '한화3우B', mkt: 'KOSPI' }), '우선주·종류주');
  assert.strictEqual(F.excludeReasonKR({ code: '123450', name: '하나29호스팩', mkt: 'KOSDAQ' }), '스팩');
  assert.strictEqual(F.excludeReasonKR({ code: '123450', name: 'ESR켄달스퀘어리츠', mkt: 'KOSPI' }), '리츠');
  assert.strictEqual(F.excludeReasonKR({ code: '123450', name: '아무개', mkt: 'KONEX' }), '시장 KONEX');
  assert.strictEqual(F.excludeReasonKR({ code: '005930', name: '삼성전자', mkt: 'KOSPI' }), '');
  assert.strictEqual(F.baseCode('005935'), '005930'); assert.strictEqual(F.baseCode('00088K'), '000880');
});
t('parseCorpXml', () => {
  const xml = '<result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><corp_eng_name>SAMSUNG</corp_eng_name><stock_code>005930</stock_code><modify_date>20250101</modify_date></list>' +
    '<list><corp_code>00999999</corp_code><corp_name>비상장</corp_name><stock_code> </stock_code></list></result>';
  assert.deepStrictEqual(JSON.parse(JSON.stringify(F.parseCorpXml(xml))), { '005930': '00126380' });
});

// ---------- 전체 흐름 시뮬레이션 ----------
const RealDate = Date; let NOW = Date.parse('2026-11-29T01:00:00Z');
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
class Sheet { constructor(n) { this.name = n; this.data = []; }
  ensure(r, c) { while (this.data.length < r) this.data.push([]); for (const x of this.data) while (x.length < c) x.push(''); }
  getRange(a, b, nr, nc) { if (typeof a === 'string') return new Range(this, 1, 1, 1, 1); return new Range(this, a, b, nr || 1, nc || 1); }
  getDataRange() { const w = Math.max(1, ...this.data.map(r => r.length)); return new Range(this, 1, 1, Math.max(1, this.data.length), w); }
  getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(v => v !== '')) return i + 1; return 0; }
  getMaxRows() { return 1000; } setFrozenRows() {} setName(n) { this.name = n; } clearContents() { this.data = []; } }
class Range { constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  setValues(v) { this.sh.ensure(this.r + v.length - 1, this.c + v[0].length - 1); v.forEach((row, i) => row.forEach((x, j) => { this.sh.data[this.r - 1 + i][this.c - 1 + j] = x; })); return this; }
  setValue(x) { return this.setValues([[x]]); }
  getValues() { this.sh.ensure(this.r + this.nr - 1, this.c + this.nc - 1); const o = []; for (let i = 0; i < this.nr; i++) o.push(this.sh.data[this.r - 1 + i].slice(this.c - 1, this.c - 1 + this.nc)); return o; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) if (this.sh.data[this.r - 1 + i]) this.sh.data[this.r - 1 + i][this.c - 1 + j] = ''; return this; }
  setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation() { return this; } setNote() { return this; } }
class SS { constructor(id) { this.id = id; this.sheets = [new Sheet('Sheet1')]; } getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; } getSheets() { return this.sheets; } deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); } getId() { return this.id; } }
const main = new SS('MAIN'), files = { MAIN: main }, props = {}, mails = [], urls = [];
let triggers = [];
function fmt(d, zone, f) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour === '24' ? '00' : p.hour).replace('mm', p.minute).replace('ss', p.second);
}
const resp = (obj, codeN = 200) => ({ getResponseCode: () => codeN, getContentText: () => (typeof obj === 'string' ? obj : JSON.stringify(obj)), getBlob: () => ({ setContentType() { return this; }, _xml: obj }) });

// 가짜 시장: 삼성(좋은 회사, 연결), 소형(별도 재무만), 은행(금융업), 우선주·스팩(제외)
const CORP = { '005930': '00126380', '111110': '00111111', '222220': '00222222', '333330': '00333333' };
const MC = { '005930': 3600, '005935': 1000, '111110': 500, '222220': 3000, '333330': 100, '444440': 9999 };
const NAMES = { '005930': '삼성전자', '005935': '삼성전자우', '111110': '소형', '222220': '가상은행', '333330': '작은', '444440': '하나1호스팩' };
let dartDown = null, fscCalls = 0;
function fscFor(url) {
  fscCalls++;
  const basDt = (url.match(/basDt=(\d{8})/) || [])[1];
  const d = new RealDate(basDt.slice(0, 4) + '-' + basDt.slice(4, 6) + '-' + basDt.slice(6) + 'T00:00:00Z');
  const wd = d.getUTCDay(), md = basDt.slice(4);
  if (wd === 0 || wd === 6 || md === '1231') return resp({ response: { body: { totalCount: 0, items: '' } } });
  const y = Number(basDt.slice(0, 4));
  const past = basDt < '20261101';
  const codes = Object.keys(MC).filter(c => !(c === '333330' && past) && !(c === '005935' && past));     // 333330은 올해 상장, 우선주는 과거 자료 생략
  const items = codes.map(c => ({ basDt, srtnCd: c, itmsNm: NAMES[c], mrktCtg: c === '111110' ? 'KOSDAQ' : 'KOSPI', clpr: '1', mrktTotAmt: String(past ? 25 * (100 + 10 * (y - 2015)) : MC[c]) }));
  return resp({ response: { body: { totalCount: items.length, items: { item: items } } } });
}
function dartFor(url) {
  const api = url.match(/api\/([A-Za-z.]+)\?/)[1];
  if (api === 'corpCode.xml') return resp('<result>' + Object.keys(CORP).map(k => '<list><corp_code>' + CORP[k] + '</corp_code><corp_name>x</corp_name><stock_code>' + k + '</stock_code></list>').join('') + '</result>');
  if (dartDown) return resp({ status: dartDown, message: 'down' });
  const cc = (url.match(/corp_code=(\d+)/) || [])[1], Y = Number((url.match(/bsns_year=(\d+)/) || [])[1]), rc = (url.match(/reprt_code=(\d+)/) || [])[1], fsd = (url.match(/fs_div=(\w+)/) || [])[1];
  const ind = { '00126380': '264', '00111111': '262', '00222222': '641', '00333333': '264' }[cc];
  if (api === 'company.json') return resp({ status: '000', corp_name: 'x', induty_code: ind, acc_mt: '12', corp_cls: 'Y' });
  if (api === 'tesstkAcqsDspsSttus.json') return resp({ status: '013', message: '없음' });
  if (Y > 2025 && rc === '11011') return resp({ status: '013' });
  if (Y === 2026 && rc !== '11014') return resp({ status: '013' });
  const co = goodCo();
  if (cc === '00111111' && fsd === 'CFS') return resp({ status: '013' });              // 별도만 있는 회사
  if (cc === '00333333') return resp({ status: '013' });                                // 재무 없음
  const list = rc === '11011' ? annualList(co, Y) : quarterList(co, Y);
  return resp({ status: '000', list });
}
const sctx = {
  Date: FakeDate, console, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
  SpreadsheetApp: { getActiveSpreadsheet: () => main, openById: id => files[id], flush() {},
    newDataValidation: () => { const b = { requireValueInList() { return b; }, setAllowInvalid() { return b; }, build: () => ({}) }; return b; },
    create: () => { const s = new SS('HIST'); files.HIST = s; return s; },
    getUi: () => ({ alert(m) { sctx._alert = m; }, prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => ' DARTKEY-40 ' }), ButtonSet: {}, Button: { OK: 'OK' }, createMenu() { return this; }, addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }) },
  Utilities: { formatDate: fmt, sleep() {}, unzip: b => [{ getDataAsString: () => b._xml }], parseCsv: null },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail: (to, s, b) => mails.push({ to, s, b }) },
  UrlFetchApp: {
    fetch: (u, o) => { urls.push(u); if (/data\.sec\.gov/.test(u)) return resp('<html>Undeclared Automated Tool</html>', 403); return /apis\.data\.go\.kr/.test(u) ? fscFor(u) : dartFor(u); },
    fetchAll: reqs => reqs.map(r => { urls.push(r.url); return dartFor(r.url); })
  },
  ScriptApp: { WeekDay: { MONDAY: 'MONDAY' }, getProjectTriggers: () => triggers.map(t => ({ getHandlerFunction: () => t.h, _t: t })), deleteTrigger: x => { triggers = triggers.filter(t => t !== x._t); },
    newTrigger: h => { const t = { h }; const ch = { timeBased: () => ch, after: ms => { t.after = ms; return ch; }, atHour: x => { t.hour = x; return ch; }, nearMinute: () => ch, everyDays: () => ch, onWeekDay: () => ch, inTimezone: () => ch, create: () => { triggers.push(t); return t; } }; return ch; } }
};
vm.createContext(sctx);
vm.runInContext(code, sctx);
const run = c => vm.runInContext(c, sctx);
const tab = n => main.getSheetByName(n).data;
const obj = n => { const d = tab(n); return d.slice(1).filter(r => r.some(v => v !== '')).map(r => Object.fromEntries(d[0].map((h, i) => [h, r[i]]))); };

t('setup이 새 탭을 만든다', () => {
  run('setup()');
  ['universe', 'fundamentals', 'scores', 'kr_yearend'].forEach(n => assert.ok(main.getSheetByName(n), n));
  assert.strictEqual(tab('scores')[0].length, 65, 'v0.8.9i: 44 + 17열 + ev_ebit·div_per·roa·flags');
});
t('DART 키 저장(공백 제거)·연결 점검', () => {
  run('saveDartKey()'); assert.strictEqual(props.DART_KEY, 'DARTKEY-40');
  props.SEC_EMAIL = 'me@example.com';
  run('checkFundConnections()');
  const st = obj('settings');
  const t1 = st.find(r => r.key === 'T1_RESULT').value, t2 = st.find(r => r.key === 'T2_RESULT').value;
  assert.ok(/^PASS/.test(t1), t1); assert.ok(/지배순이익 0\.0002조|지배순이익/.test(t1));
  assert.ok(/^FAIL .*HTTP 403/.test(t2), t2);
  assert.ok(/차단됨/.test(sctx._alert));
});
t('수집 시작 → 이어서 실행 → 점수 → 완료 메일', () => {
  props.DATA_GO_KR_KEY = 'PORTALKEY';
  run('startFundKR()');
  assert.strictEqual(triggers.filter(x => x.h === 'fundContinue').length, 1, '이어서 실행 예약');
  for (let i = 0; i < 6 && triggers.some(x => x.h === 'fundContinue'); i++) run('fundContinue()');
  const st = JSON.parse(props.FUND_STATE);
  assert.strictEqual(st.stage, 'done', JSON.stringify(st).slice(0, 300));
  assert.strictEqual(triggers.filter(x => x.h === 'fundContinue').length, 0, '끝나면 예약 지움');
  const uni = obj('universe');
  assert.deepStrictEqual(uni.filter(r => r.excluded !== 'Y').map(r => r.code), ['005930', '222220', '111110', '333330']);
  assert.ok(uni.some(r => r.code === '444440' && r.exclude_reason === '스팩'), '상위권 스팩은 제외 사유와 함께 표시');
  assert.strictEqual(uni.find(r => r.code === '005935').exclude_reason, '우선주·종류주');
  assert.strictEqual(uni.find(r => r.code === '005930').mcap_all, 4600, '우선주 시가총액 합산');
  assert.ok(/^N/.test(uni.find(r => r.code === '333330').listed_1y), '올해 상장');
  assert.strictEqual(st.annualYear, 2025); assert.strictEqual(st.qYear, 2026); assert.strictEqual(st.qcode, '11014');
  const fu = obj('fundamentals');
  assert.strictEqual(fu.find(r => r.code === '111110').fs_div, 'OFS', '연결 없으면 별도');
  assert.strictEqual(fu.find(r => r.code === '333330').status, '재무 없음');
  const sc = obj('scores');
  const ss = sc.find(r => r.code === '005930');
  assert.strictEqual(ss.status, '순위', JSON.stringify(ss));
  assert.strictEqual(ss.type, '일반');
  assert.strictEqual(ss['V1_PER하위30'], 1, 'PER 역사 하위: ' + ss.per_pct);
  assert.strictEqual(ss['V2_PBR하위30'], 1, 'PBR 역사 하위: ' + ss.pbr_pct);
  assert.strictEqual(ss.total, 8.5, 'v0.7.1~ 연속 10점 총점: ' + ss.total);
  assert.strictEqual(ss['P2_ROE섹터이상'], 'N/A', '섹터 종목 5개 미만');
  const bank = sc.find(r => r.code === '222220');
  assert.strictEqual(bank.type, '금융'); assert.strictEqual(bank['P1_흑자3년'], '');
  assert.strictEqual(sc.find(r => r.code === '333330').status, '판정 불가(상장 1년 미만)');
  const sm = sc.find(r => r.code === '111110');
  assert.strictEqual(sm['P1_흑자3년'], 1, '별도 재무는 전체 순이익으로 판정');
  assert.ok(!mails.some(m => /재무 수집·점수 완료/.test(m.s)), 'v0.9.0 완료 메일 없음(실행 기록만)');
  const ye = obj('kr_yearend');
  assert.strictEqual(ye.length, 4); assert.ok(ye.find(r => r.code === '005930').y2016 > 0);
});
t('일시 오류는 감시용 예약으로 다시 시도, 5번 연속이면 멈춤', () => {
  run('startFundKR()');
  const save = sctx.UrlFetchApp.fetchAll;
  sctx.UrlFetchApp.fetchAll = () => { throw new Error('Exception: Timeout'); };
  let st, threw = 0;
  try {
    for (let i = 0; i < 8; i++) {
      try { run('fundContinue()'); } catch (e) { threw++; }
      st = JSON.parse(props.FUND_STATE);
      if (st.stage === 'stopped') break;
      assert.ok(triggers.some(x => x.h === 'fundContinue' && x.after === 8 * 60 * 1000), '실패해도 감시용 예약이 남음');
    }
  } finally { sctx.UrlFetchApp.fetchAll = save; }
  assert.strictEqual(st.stage, 'stopped', st.stage + ' ' + st.errCount);
  assert.strictEqual(threw, 5);
  run('startFundKR()');
  for (let i = 0; i < 6 && triggers.some(x => x.h === 'fundContinue'); i++) run('fundContinue()');
  assert.strictEqual(JSON.parse(props.FUND_STATE).stage, 'done');
});
t('장 마감 판정 시간대에는 수집을 미룸', () => {
  const save = NOW;
  NOW = Date.parse('2026-11-30T07:10:00Z');           // 한국 월 16:10
  run('startFundKR()');
  const before = JSON.parse(props.FUND_STATE).runs;
  run('fundContinue()');
  assert.strictEqual(JSON.parse(props.FUND_STATE).runs, before, '실행 안 함');
  assert.ok(triggers.some(x => x.h === 'fundContinue' && x.after === 20 * 60 * 1000));
  NOW = save;
  for (let i = 0; i < 6 && triggers.some(x => x.h === 'fundContinue'); i++) run('fundContinue()');
  assert.strictEqual(JSON.parse(props.FUND_STATE).stage, 'done');
});
t('실행 기록에 키가 남지 않음 · 일시 오류 1회 재시도', () => {
  run("log_('x','ERROR','https://opendart.fss.or.kr/api/a.json?crtfc_key=SECRET123&corp_code=1 serviceKey=ABC%2B')");
  const last = tab('run_log').filter(r => r[1] === 'x').pop()[3];
  assert.ok(!/SECRET123|ABC/.test(last) && /crtfc_key=\*\*\*/.test(last), last);
  run('startFundKR()');
  const save = sctx.UrlFetchApp.fetchAll; let n = 0;
  sctx.UrlFetchApp.fetchAll = reqs => { if (n++ === 0) throw new Error('Exception: 사용할 수 없는 주소'); return save(reqs); };
  try { for (let i = 0; i < 6 && triggers.some(x => x.h === 'fundContinue'); i++) run('fundContinue()'); } finally { sctx.UrlFetchApp.fetchAll = save; }
  assert.strictEqual(JSON.parse(props.FUND_STATE).stage, 'done'); assert.strictEqual(JSON.parse(props.FUND_STATE).errCount, 0);
});
t('미국 점수 가져오기(GitHub CSV)', () => {
  const save = sctx.UrlFetchApp.fetch;
  sctx.Utilities.parseCsv = (txt) => txt.trim().split('\n').map((l) => l.split(','));
  sctx.UrlFetchApp.fetch = (u) => {
    if (/raw\.githubusercontent\.com\/jusanbear-png\/stockwatch-sec\/main\/out\/status\.json/.test(u)) return resp({ as_of: '2026-11-30', ranked: 1 });
    if (/us_scores\.csv/.test(u)) return resp('market,code,name\nUS,AAPL,Apple\nUS,MSFT,Microsoft');
    if (/us_universe\.csv/.test(u)) return resp('market,code,name,cik\nUS,AAPL,Apple,320193');
    return save(u);
  };
  try { run('importUSMenu()'); } finally { sctx.UrlFetchApp.fetch = save; }
  assert.ok(/순위 1/.test(sctx._alert) && /scores_us 2행/.test(sctx._alert), sctx._alert);
  assert.strictEqual(tab('scores_us')[2][1], 'MSFT');
  assert.strictEqual(tab('universe_us')[1][3], '320193');
});
t('점수만 다시 계산', () => {
  run('rescoreKR()');
  assert.ok(/점수 4개/.test(sctx._alert), sctx._alert);
});

t('하루 호출 한도(020) → 내일 오전 이어서', () => {
  run('startFundKR()');
  dartDown = '020';                                   // 1차 범위·연말 시가총액 뒤 재무 수집에서 한도
  run('fundContinue()');
  const st = JSON.parse(props.FUND_STATE);
  assert.strictEqual(st.stage, 'paused', st.stage); assert.strictEqual(st.resume, 'collect');
  const tg = triggers.filter(x => x.h === 'fundContinue');
  assert.strictEqual(tg.length, 1); assert.strictEqual(tg[0].hour, 9);
  dartDown = null;
  for (let i = 0; i < 6 && triggers.some(x => x.h === 'fundContinue'); i++) run('fundContinue()');
  assert.strictEqual(JSON.parse(props.FUND_STATE).stage, 'done');
  assert.strictEqual(triggers.filter(x => x.h === 'fundContinue').length, 0, '매일 트리거도 지움');
});
t('잘못된 키(010)는 오류로 멈춤', () => {
  run('startFundKR()');
  dartDown = '010';
  assert.throws(() => run('fundContinue()'), /등록되지 않은 키/);
  dartDown = null;
  const logs = obj('run_log').filter(r => r.job === 'fund' && r.status === 'ERROR');
  assert.ok(logs.length >= 1);
  assert.strictEqual(JSON.parse(props.FUND_STATE).stage, 'stopped', '키 문제면 멈춤');
  assert.strictEqual(triggers.filter(x => x.h === 'fundContinue').length, 0, '감시용 예약도 지움');
});
t('한국 scores 월 1회 스냅숏 보존(scores_history)', () => {
  assert.ok(main.getSheetByName('scores_history'), 'setup이 scores_history 탭 생성');
  assert.strictEqual(tab('scores_history')[0].length, 25, 'scores_history 25열');
  // 앞서 rescoreKR()에서 같은 달 스냅숏이 이미 저장됐으므로 행 수 확인
  const initRows = obj('scores_history');
  assert.strictEqual(initRows.length, 4, '첫 점수 계산 시 4행 스냅숏 자동 저장: ' + initRows.length);
  const ym0 = String(initRows[0].snapshot_date).slice(0, 7);
  // 같은 달 재호출(force=false)은 중복 저장 없이 건너뜀
  const skipMsg = run("snapshotScoresKR_(false, '" + ym0 + "-28')");
  assert.ok(/건너뜀/.test(skipMsg), skipMsg);
  assert.strictEqual(obj('scores_history').length, 4, '같은 달 중복 저장 없음');
  // 수동 갱신(force=true)은 해당 월만 덮어쓰고 누적 행 수 유지
  const repMsg = run("snapshotScoresKR_(true, '" + ym0 + "-29')");
  assert.ok(/갱신/.test(repMsg), repMsg);
  const afterRep = obj('scores_history');
  assert.strictEqual(afterRep.length, 4, '수동 갱신 후에도 4행 유지');
  assert.strictEqual(afterRep[0].snapshot_date, ym0 + '-29', '갱신 날짜 반영');
  // 다음 달 호출(force=false)은 새 스냅숏 누적
  const nextMsg = run("snapshotScoresKR_(false, '2027-01-04')");
  assert.ok(/저장/.test(nextMsg), nextMsg);
  const afterNext = obj('scores_history');
  assert.strictEqual(afterNext.length, 8, '다음 달 누적 8행');
  assert.ok(afterNext.some(r => r.snapshot_date === '2027-01-04' && r.code === '005930' && r.total !== '' && r.total_known !== ''), '핵심 열 보존');
});

t('v0.8.9i 저평가 = 자기 과거 + 업종 둘 다 · 점검 배지', () => {
    assert.strictEqual(F.judgeValue(0.1, 15, 10, 0.3), 0, '자기 과거 싸도 업종보다 비싸면 0');
  assert.strictEqual(F.judgeValue(0.1, 9, 10, 0.3), 1);
  assert.strictEqual(F.judgeValue(null, 8, 10, 0.3), 1, '과거 표본 없으면 업종 15% 할인 보조');
  assert.strictEqual(F.judgeValue(null, null, null, 0.3), 'N/A');
  assert.ok(Math.abs(F.scoreValue(0.1, 15, 10, 0.3, 0.8)) < 1e-9);
  assert.strictEqual(JSON.stringify(F.flagsOf({ ni_ttm: 120, oi_ttm: 100, per_pct: 0.1, pbr_pct: 0.8, roe: 0.3, roa: 0.02 }, { sectorRoe: 0.1, sectorRoa: 0.05, valuePct: 0.3 }, false)), JSON.stringify(['영업외이익', '이익정점의심', '레버리지ROE']));
  assert.strictEqual(F.flagsOf({ ni_ttm: 120, oi_ttm: 100, per_pct: null, pbr_pct: null, roe: 0.3, roa: null }, { sectorRoe: 0.1, sectorRoa: null }, true).length, 0, '금융·자산 없음은 배지 없음');
  const sc = tab('scores'), h = sc[0];
  ['ev_ebit', 'div_per', 'roa', 'flags'].forEach((k) => assert.ok(h.indexOf(k) >= 0, k + ' 열'));
});
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
