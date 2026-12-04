// v0.8.9j 자동 가격밴드(B7 방식) 시험: ① 엔진 JS 이식본 = 원본 Python 엔진(shared/engine_cases.json)
// ② 시나리오 규칙(가격 격벽·보류·범위) ③ 한국 DART 즉시 조회·val_inputs 저장·재사용 ④ 미국 재료 탭 ⑤ 화면 연결
const fs = require('fs'), assert = require('assert');
const h = require('./_scenario_harness.js');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, '\n  ', e.stack || e); } };
const close = (a, b, msg) => { const tol = 1e-9 * Math.max(1, Math.abs(b)); assert.ok(Math.abs(a - b) <= tol, msg + ': ' + a + ' vs ' + b); };

const E = JSON.parse(fs.readFileSync(__dirname + '/../../shared/engine_cases.json', 'utf8'));
const VEng = h.run('VEng');

t('엔진 버전이 원본과 같음', () => assert.strictEqual(VEng.VERSION, E.engine));
E.cases.forEach((c) => t('엔진 일치: ' + c.name, () => {
  const r = VEng.runCase(E.base, c.delta), x = c.expect;
  assert.strictEqual(r.status, x.status);
  assert.strictEqual(r.terminal.status, x.terminal_status);
  x.fcf.forEach((v, i) => close(r.fcf[i], v, 'fcf' + i));
  if (x.TV_H !== undefined) close(r.terminal.TV_H, x.TV_H, 'TV_H');
  if (x.status === 'ok') {
    close(r.EV, x.EV, 'EV'); close(r.equity, x.equity, 'equity'); close(r.terminal_share, x.terminal_share, 'terminal_share');
    assert.strictEqual(r.per_share.status, x.ps_status);
    if (x.per_share !== null && x.per_share !== undefined) close(r.per_share.per_share, x.per_share, 'per_share');
    if (x.per_share_lower !== null) close(r.per_share_lower, x.per_share_lower, 'per_share_lower');
  } else close(r.pv_explicit_only, x.pv_explicit_only, 'pv_explicit_only');
}));
t('엔진 일치: 자기주식법·터미널', () => {
  E.tsm.forEach((c) => { const r = VEng.tsmClosedForm(c.E, c.S, c.tr); assert.strictEqual(r.status, c.expect.status); close(r.per_share, c.expect.per_share, 'tsm'); close(r.diluted_shares, c.expect.diluted_shares, 'dil'); });
  E.terminal.forEach((c) => { const r = VEng.terminalFcff(...c.args); assert.strictEqual(r.status, c.expect.status); if (r.status === 'ok') close(r.TV_H, c.expect.TV_H, 'tv'); });
});

// ---------- 순수 시나리오 규칙 ----------
const risk = h.run('valRisk_("KR")');
const VIN = {
  v: 1, cur: 'KRW', rev_ttm: 1000e8, oi_ttm: 120e8, da_ttm: 40e8, capex_ttm: 60e8, int_ttm: 5e8,
  rev_a: [980e8, 900e8, 850e8, 800e8, 760e8], oi_a: [118e8, 90e8, 70e8, 95e8, 80e8],
  tax_a: [25e8, 20e8, 15e8], pretax_a: [110e8, 85e8, 65e8], cash: 150e8, sti: 50e8, debt: 200e8, nci: 10e8,
  shares: 2e7, period_end: '2026-09-30', induty: '26110'
};
const calc = (vin, today) => h.run('valuationFromInputs_(' + JSON.stringify(vin) + ',' + JSON.stringify(risk) + ',"Semiconductor","' + (today || '2026-12-03') + '")');

t('기준 시나리오·범위: 기준값이 범위 안, 이름 붙인 대안, 확률 없음', () => {
  const r = calc(VIN);
  assert.ok(r.ok);
  assert.ok(r.reference > 0 && r.range.low <= r.reference && r.reference <= r.range.high);
  const ids = r.cases.map(c => c.id);
  ['base', 'avg_margin', 'no_growth', 'k_up', 'k_down', 'moat'].forEach(id => assert.ok(ids.includes(id), id));
  assert.ok(/기대값·확률상 중앙값이 아니에요/.test(r.reference_meaning) && /보장된 바닥이 아니에요/.test(r.range_meaning));
  assert.ok(!/확률|가중/.test(JSON.stringify(r.cases)), '시나리오에 확률·가중이 없음');
  assert.strictEqual(r.cases.find(c => c.id === 'k_up').per_share < r.reference, true, '할인율 올리면 낮아짐');
  assert.ok(r.cases.find(c => c.id === 'moat').per_share > r.reference, '초과수익 지속이면 높아짐');
});
t('민감도 표(B5·B7): 할인율 × 초과수익 3×3, 기준 칸 = 기준값, 초과수익 늘면 커짐', () => {
  const r = calc(VIN);
  assert.strictEqual(r.sens.vals.length, 3); assert.strictEqual(r.sens.vals[0].length, 3);
  close(r.sens.vals[0][1], r.reference, '기준 칸');
  assert.ok(r.sens.vals[2][1] > r.sens.vals[0][1] && r.sens.vals[0][0] > r.sens.vals[0][2]);
});
t('가정 기록: 업종 베타 재레버리지·시총 가중 아님·세율·위험 입력 출처', () => {
  const a = calc(VIN).a;
  close(a.beta_l, 1.50 * (1 + (1 - 0.275) * 0.0259), 'beta_l');
  close(a.tax_op, 60 / 260, '실효세율 3년'); assert.ok(/실효세율/.test(a.tax_src));
  assert.strictEqual(a.rating, 'AAA'); // 이자보상 120/5 = 24배
  assert.ok(/국고채 10년물/.test(a.rf_src) && /Damodaran/.test(a.erp_src));
  close(a.g0, Math.pow(980 / 800, 1 / 3) - 1, 'g0 3년 CAGR');
  assert.ok(a.elapsed > 0.17 && a.elapsed < 0.18, '9-30 → 12-03 경과 ' + a.elapsed);
});
t('가격 격벽: 계산 함수는 현재가를 받지 않고, 위치는 계산 뒤에만 붙음', () => {
  const src = fs.readFileSync(__dirname + '/../src/Valuation.gs', 'utf8');
  const body = src.slice(src.indexOf('function valuationFromInputs_'), src.indexOf('function valAttachPrice_'));
  assert.ok(!/price|curPx|mcap|시가총액\s*\(/.test(body.replace(/가격 격벽|현재가를 받지 않는다/g, '')), '가치 계산 본문에 가격 입력 없음');
  const r = calc(VIN);
  const p = h.run('valAttachPrice_(' + JSON.stringify(r) + ', ' + (r.range.high * 1.5) + ')');
  assert.strictEqual(p.price.position, '범위 위');
  assert.strictEqual(p.reference, r.reference, '가격을 붙여도 가치 결과는 그대로');
  const p2 = h.run('valAttachPrice_(' + JSON.stringify(r) + ', ' + (r.range.low * 0.5) + ')');
  assert.strictEqual(p2.price.position, '범위 아래');
});
t('보류: 매출 없음 · 현금/차입금 없음(0으로 안 채움) · 기준일 1년 초과', () => {
  assert.ok(/매출·영업이익/.test(calc(Object.assign({}, VIN, { rev_ttm: null })).hold));
  assert.ok(/0으로 채우지/.test(calc(Object.assign({}, VIN, { debt: null })).hold));
  assert.ok(/1년 넘게/.test(calc(VIN, '2027-11-01').hold));
});
t('적자 기업: 기준 시나리오 성립 안 하면 기준값 비움·다른 시나리오를 기준으로 올리지 않음', () => {
  const r = calc(Object.assign({}, VIN, { oi_ttm: -30e8 }));
  assert.ok(r.ok);
  assert.strictEqual(r.reference, null);
  assert.ok(r.notes.some(n => /기준값을 비워/.test(n)));
});
t('주식 수 없음: 주당가치 보류·지분가치 총액은 표시', () => {
  const r = calc(Object.assign({}, VIN, { shares: null }));
  assert.strictEqual(r.reference, null);
  assert.ok(r.cases[0].equity > 0 && /주식 수 없음/.test(r.cases[0].why));
});
t('기저율 밖 성장률은 자르지 않고 경고', () => {
  const r = calc(Object.assign({}, VIN, { rev_a: [980e8, 500e8, 300e8, 100e8, 50e8] }));
  assert.strictEqual(r.growth_outlier, true);
  assert.ok(r.a.g0 > 1, '자르지 않음');
  assert.ok(r.notes.some(n => /분포 밖/.test(n)));
});
t('이자 자료 없음 + 차입금 있음 → BBB 가정 표시', () => {
  const r = calc(Object.assign({}, VIN, { int_ttm: null }));
  assert.ok(/BBB/.test(r.a.rating) && r.notes.some(n => /BBB/.test(n)));
});
t('업종 연결: 미국 SIC·한국 KSIC', () => {
  assert.strictEqual(h.run('valIndustryUS_("3674")'), 'Semiconductor');
  assert.strictEqual(h.run('valIndustryUS_("7372")'), 'Software (System & Application)');
  assert.strictEqual(h.run('valIndustryUS_("")'), 'Total Market (without financials)');
  assert.strictEqual(h.run('valIndustryKR_("26110")'), 'Semiconductor');
  assert.strictEqual(h.run('valIndustryKR_("30121")'), 'Auto & Truck');
  assert.strictEqual(h.run('valIndustryKR_("29271")'), 'Semiconductor Equip');
  assert.strictEqual(h.run('valIndustryKR_("31111")'), 'Shipbuilding & Marine');
});
t('설정 탭 값이 있으면 위험 입력을 덮어씀(출처 표시)', () => {
  h.run('setup()');
  h.run('setSetting_("VAL_RF_KR", 0.041)');
  const r = h.run('valRisk_("KR")');
  close(r.rf, 0.041, 'rf'); assert.ok(/설정 탭/.test(r.rf_src));
  h.run('setSetting_("VAL_RF_KR", "")');
});

// ---------- 한국: DART 즉시 조회 ----------
const row = (sj, nm, id, cur, prev, prev2) => ({ sj_div: sj, account_nm: nm, account_id: id || '-', thstrm_amount: String(cur), frmtrm_amount: prev === undefined ? '' : String(prev), bfefrmtrm_amount: prev2 === undefined ? '' : String(prev2) });
const annual = (k) => [
  row('IS', '매출액', 'ifrs-full_Revenue', 1000 * k, 900 * k, 850 * k), row('IS', '영업이익', 'dart_OperatingIncomeLoss', 110 * k, 90 * k, 70 * k),
  row('IS', '법인세비용차감전순이익', 'ifrs-full_ProfitLossBeforeTax', 100 * k, 85 * k, 65 * k), row('IS', '법인세비용', 'ifrs-full_IncomeTaxExpenseContinuingOperations', 22 * k, 19 * k, 14 * k),
  row('IS', '지배기업의 소유주에게 귀속되는 당기순이익', 'ifrs-full_ProfitLossAttributableToOwnersOfParent', 75 * k, 64 * k, 49 * k), row('IS', '당기순이익', 'ifrs-full_ProfitLoss', 78 * k, 66 * k, 51 * k),
  row('BS', '현금및현금성자산', 'ifrs-full_CashAndCashEquivalents', 150 * k, 140 * k, 120 * k), row('BS', '단기금융상품', '-', 50 * k, 40 * k, 30 * k),
  row('BS', '단기차입금', '-', 120 * k, 100 * k, 90 * k), row('BS', '사채', '-', 80 * k, 80 * k, 80 * k),
  row('BS', '자본총계', 'ifrs-full_Equity', 900 * k, 850 * k, 800 * k), row('BS', '지배기업의 소유주에게 귀속되는 자본', 'ifrs-full_EquityAttributableToOwnersOfParent', 880 * k, 832 * k, 784 * k),
  row('CF', '영업활동현금흐름', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', 140 * k, 120 * k, 100 * k), row('CF', '감가상각비', '-', 40 * k, 38 * k, 36 * k),
  row('CF', '유형자산의 취득', '-', -55 * k, -50 * k, -45 * k), row('CF', '무형자산의 취득', '-', -5 * k, -4 * k, -3 * k), row('CF', '이자의 지급', '-', -5 * k, -5 * k, -5 * k)
];
let dartCalls = [];
const dartJson = (o) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
h.setFetch((url) => {
  if (!/opendart/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ response: { body: { items: '' } } }) };
  dartCalls.push(url);
  const q = Object.fromEntries(url.split('?')[1].split('&').map(s => s.split('=')));
  if (/stockTotqySttus/.test(url)) return dartJson({ status: '000', list: [{ se: '보통주', distb_stock_co: '19,000,000' }, { se: '우선주', distb_stock_co: '1,000,000' }, { se: '합계', distb_stock_co: '20,000,000' }] });
  if (q.corp_code === '00999999') return dartJson({ status: '013', list: [] });
  if (q.reprt_code === '11011' && q.bsns_year === '2025') return dartJson({ status: '000', list: annual(1e8) });
  if (q.reprt_code === '11011' && q.bsns_year === '2023') return dartJson({ status: '000', list: annual(0.8e8) });
  return dartJson({ status: '013', list: [] });
});
h.props.DART_KEY = 'SECRET_DART_KEY_123';

t('한국: 상세를 열면 DART에서 그 회사만 받아 계산하고 val_inputs에 저장', () => {
  h.run('setup()');
  const ss = h.main;
  const fsh = ss.getSheetByName('fundamentals');
  const head = h.run('APP.SHEETS.fundamentals');
  const rowv = head.map(c => ({ market: 'KR', code: '123450', name: '예시반도체', corp_code: '00123450', status: 'OK', fs_div: 'CFS', fy_end_year: 2025, latest_report: '2025 사업보고서',
    data_json: JSON.stringify({ induty: '26110', acc_mt: '12' }) }[c] === undefined ? '' : { market: 'KR', code: '123450', name: '예시반도체', corp_code: '00123450', status: 'OK', fs_div: 'CFS', fy_end_year: 2025, latest_report: '2025 사업보고서', data_json: JSON.stringify({ induty: '26110', acc_mt: '12' }) }[c]));
  fsh.getRange(2, 1, 1, head.length).setValues([rowv]);
  h.setNow('2026-03-20T03:00:00Z');
  dartCalls = [];
  const r = h.run('getValuationBand("KR","123450","예시반도체", 50000)');
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  assert.ok(dartCalls.length >= 3 && dartCalls.length <= 4, 'DART 호출 ' + dartCalls.length);
  assert.ok(dartCalls.every(u => /corp_code=00123450/.test(u)), '그 회사만 조회');
  close(r.a.shares, 20e6, '보통주+우선주'); assert.ok(r.notes.some(n => /우선주/.test(n)), '우선주 합산 가정 표시');
  close(r.a.debt, 200e8, '차입금'); close(r.a.sti, 50e8, '단기금융상품'); close(r.a.nci, 20e8, '비지배지분 = 자본총계 − 지배');
  close(r.a.cash, 150e8, '현금');
  assert.ok(/DART 연결/.test(r.a.src));
  assert.ok(r.price && r.price.value === 50000, '가격 위치는 결과 뒤에 붙음');
  const vt = ss.getSheetByName('val_inputs').data;
  assert.strictEqual(vt.length, 2); assert.strictEqual(vt[1][1], '123450');
  assert.ok(!/SECRET_DART/.test(vt[1].join('|')), '저장된 재료에 키 없음');
});
t('한국: 다시 열면 캐시 재사용(DART 0회), 캐시가 지워져도 val_inputs 재사용', () => {
  dartCalls = [];
  h.run('getValuationBand("KR","123450","예시반도체", 52000)');
  assert.strictEqual(dartCalls.length, 0);
  Object.keys(h.cacheStore).forEach(k => { if (/^valband/.test(k)) delete h.cacheStore[k]; });
  const r = h.run('getValuationBand("KR","123450","예시반도체", 52000)');
  assert.ok(r.ok); assert.strictEqual(dartCalls.length, 0, '30일 안·같은 보고서면 시트 재료 재사용');
});
t('한국: 금융업·수집 목록 밖 종목은 보류', () => {
  const ss = h.main, ssh = ss.getSheetByName('scores'), head = h.run('APP.SHEETS.scores');
  const fh = h.run('APP.SHEETS.fundamentals');
  ss.getSheetByName('fundamentals').getRange(3, 1, 1, fh.length).setValues([fh.map(c => ({ market: 'KR', code: '105560', name: '예시금융', corp_code: '00105560', fy_end_year: 2025, latest_report: '2025 사업보고서', data_json: '{}' }[c] || ''))]);
  ssh.getRange(2, 1, 1, head.length).setValues([head.map(c => ({ market: 'KR', code: '105560', name: '예시금융', type: '금융' }[c] || ''))]);
  const r = h.run('getValuationBand("KR","105560","예시금융")');
  assert.strictEqual(r.ok, false); assert.ok(r.fin && /금융업/.test(r.hold));
  const r2 = h.run('getValuationBand("KR","069500","KODEX 200")');
  assert.ok(!r2.ok && /수집 목록에 없는/.test(r2.hold));
});

// ---------- 미국: 가져온 재료 탭 ----------
t('미국: 재료 탭이 없으면 안내(저장 안 함), 가져온 뒤 바로 계산', () => {
  const r0 = h.run('getValuationBand("US","NVDA","NVIDIA", 180)');
  assert.ok(!r0.ok && /미국 점수 가져오기/.test(r0.hold));
  assert.ok(!Object.keys(h.cacheStore).some(k => k === 'valband_v1_US_NVDA'), '재료 없음 보류는 캐시에 안 남김');
  const sh = h.main.insertSheet('val_inputs_us');
  const vin = Object.assign({}, VIN, { cur: 'USD', rev_ttm: 150e9, oi_ttm: 90e9, rev_a: [130e9, 61e9, 27e9, 27e9, 17e9], oi_a: [81e9, 33e9, 4e9, 10e9, 4.5e9], tax_a: [12e9, 4e9, 0.2e9], pretax_a: [84e9, 34e9, 4.2e9],
    cash: 10e9, sti: 30e9, debt: 8.5e9, nci: 0, shares: 24.4e9, int_ttm: 0.25e9, period_end: '2026-10-26', sic: '3674', src: 'SEC companyfacts' });
  sh.getRange(1, 1, 2, 4).setValues([['market', 'code', 'as_of', 'data_json'], ['US', 'NVDA', '2026-11-30', JSON.stringify(vin)]]);
  h.setNow('2026-12-03T03:00:00Z');
  const r = h.run('getValuationBand("US","NVDA","NVIDIA", 180)');
  assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
  assert.strictEqual(r.a.industry, 'Semiconductor'); assert.strictEqual(r.cur, 'USD');
  assert.ok(r.growth_outlier, '3년 CAGR 69% → 기저율 밖 경고');
  sh.getRange(3, 1, 1, 4).setValues([['US', 'JPM', '2026-11-30', JSON.stringify({ fin: true })]]);
  assert.ok(h.run('getValuationBand("US","JPM","JPMorgan")').fin);
});

// ---------- 화면 연결 ----------
t('화면: 상세 열 때 자동 호출·시트 입력 필요 문구 없음·원칙 문구', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/getValuationBand\(/.test(html), '자동 호출');
  assert.ok(/무조건 싸다는 뜻은 아니에요/.test(html) && /비싸다는 판정은 아니에요/.test(html), '범위 위·아래 해석(B8)');
  assert.ok(!/탭에 보수\(low\)·기본\(base\)·낙관\(high\) 기준값을 넣으면/.test(html), '시트 입력 안내 문구 제거');
  assert.ok(/기대값·확률|확률 구간/.test(html) || /reference_meaning/.test(html));
  assert.ok(!/목표가는|매수 추천|매도 추천/.test(html.slice(html.indexOf('renderValBand'), html.indexOf('renderValBand') + 6000)));
});

// ---------- v0.9.0 정의판 10 정합 ----------
const calcInd = (vin, ind) => h.run('valuationFromInputs_(' + JSON.stringify(vin) + ',' + JSON.stringify(risk) + ',' + JSON.stringify(ind) + ',"2026-12-03")');
t('v0.9.0 세율: 첫해 실효세율 → 5년째 법정 한계세율 직선 수렴(B2)', () => {
  const r = calc(VIN), tp = r.a.tax_path;
  assert.strictEqual(tp.length, 5); close(tp[0], r.a.tax_op, '첫해'); close(tp[4], risk.taxm, '5년째 = 한계세율');
  close(tp[2], (r.a.tax_op + risk.taxm) / 2, '가운데');
});
t('v0.9.0 성장 창: 3년이 없으면 직전 1년(2년 단계 없음)', () => {
  const r = calc(Object.assign({}, VIN, { rev_a: [980e8, 900e8, 850e8] }));
  assert.ok(/1년/.test(r.a.g_src), r.a.g_src); close(r.a.g0, 980 / 900 - 1, 'g0');
});
t('v0.9.0 적자(TTM 마진 ≤ 0): 기준 미성립 + 평균 마진 대안만, 값 하나면 단일(B5·B7 부분 결과)', () => {
  const r = calc(Object.assign({}, VIN, { oi_ttm: -10e8 }));
  assert.strictEqual(r.deficit, true); assert.strictEqual(r.reference, null);
  assert.strictEqual(r.cases.map(c => c.id).join(), 'base,avg_margin');
  assert.ok(r.range && r.range.single, '단일 시나리오'); assert.ok(r.sens.vals.every(row => row.every(v => v === null)), '민감도 계산 안 함');
  const r2 = calc(Object.assign({}, VIN, { oi_ttm: -10e8, oi_a: [-5e8, -6e8, -7e8, -1e8, -2e8] }));
  assert.strictEqual(r2.range, null, '평균 마진도 적자면 범위 없음');
});
t('v0.9.0 사이클 정점: 사이클 업종 + TTM 마진 ≥ 연간 최고면 라벨, 비사이클은 라벨 없음', () => {
  const v = Object.assign({}, VIN, { oi_ttm: 200e8 });
  const r = calcInd(v, 'Semiconductor');
  assert.strictEqual(r.near_peak, true); assert.ok(/정점 근처 마진 기준/.test(r.cases[0].label)); assert.ok(/사이클 평균/.test(r.cases[1].label));
  assert.strictEqual(calcInd(v, 'Beverage (Soft)').near_peak, false);
});
t('v0.9.0 최근 마진이 과거 평균의 절반 미만이면 경고만(값 그대로)', () => {
  const v = Object.assign({}, VIN, { oi_ttm: 40e8 }), r = calc(v);
  assert.strictEqual(r.low_vs_avg, true); assert.ok(r.notes.some(n => /절반도 안/.test(n)));
  assert.strictEqual(calc(VIN).low_vs_avg, false);
});
t('v0.9.0 한국 우선주 매핑(B6): ○○우 → 보통주, 우B·전환 → 보류', () => {
  assert.strictEqual(JSON.stringify(h.run('valPrefCommonKR_("005935","삼성전자우")')), '{"common":"005930"}');
  assert.ok(h.run('valPrefCommonKR_("005387","현대차2우B")').hold);
  assert.strictEqual(h.run('valPrefCommonKR_("005930","삼성전자")'), null);
});

console.log('valuation ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
