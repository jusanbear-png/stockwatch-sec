// 순수 계산 함수 단위 테스트: Code.gs를 구글 서비스 없이 불러와 Lib만 검사한다.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8') + '\nthis.Lib = Lib; this.APP = APP;', ctx);
const L = ctx.Lib;
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '\n  ', e.message); } }

// ---- 기본 ----
t('toNum', () => {
  assert.strictEqual(L.toNum('1,234'), 1234); assert.strictEqual(L.toNum('#N/A'), null);
  assert.strictEqual(L.toNum(''), null); assert.strictEqual(L.toNum(0), 0); assert.strictEqual(L.toNum('abc'), null);
});
t('normDate', () => {
  assert.strictEqual(L.normDate('20261127'), '2026-11-27'); assert.strictEqual(L.normDate('2026-11-27'), '2026-11-27');
  assert.strictEqual(L.normDate(new Date(2026, 0, 5)), '2026-01-05'); assert.strictEqual(L.normDate(''), '');
});
t('normCode KR 앞자리 0 복원', () => {
  assert.strictEqual(L.normCode('KR', 5930), '005930'); assert.strictEqual(L.normCode('US', 'aapl'), 'AAPL');
  assert.strictEqual(L.normCode('KR', '247540'), '247540');
});
t('gfSymbol', () => {
  assert.strictEqual(L.gfSymbol('KR', '', 5930), 'KRX:005930');
  assert.strictEqual(L.gfSymbol('KR', 'kosdaq', '247540'), 'KOSDAQ:247540');
  assert.strictEqual(L.gfSymbol('US', 'NASDAQ', 'aapl'), 'NASDAQ:AAPL');
  assert.strictEqual(L.gfSymbol('US', '', 'AAPL'), 'AAPL');
});
t('smaAt', () => {
  const v = [1, 2, 3, 4, 5];
  assert.strictEqual(L.smaAt(v, 5, 0), 3); assert.strictEqual(L.smaAt(v, 2, 0), 4.5);
  assert.strictEqual(L.smaAt(v, 2, 1), 3.5); assert.strictEqual(L.smaAt(v, 6, 0), null);
  assert.strictEqual(L.smaAt([1, null, 3], 3, 0), null);
});

// ---- 진입 조건 ----
function series(n, f, vol) {
  const out = []; const start = Date.UTC(2025, 0, 1);
  for (let i = 0; i < n; i++) out.push({ date: new Date(start + i * 86400000).toISOString().slice(0, 10), close: f(i), volume: vol ? vol(i) : 1000 });
  return out;
}
t('상승 추세 + 거래량 급증 → 진입 true(수동 ATH)', () => {
  const h = series(260, i => 100 + i * 0.5, i => i === 259 ? 3000 : 1000);
  const r = L.evalEntry(h, { athManual: 230 });
  assert.strictEqual(r.checks.near52, true); assert.strictEqual(r.checks.sma200Rising, true);
  assert.strictEqual(r.checks.sma150Above200, true); assert.strictEqual(r.checks.volSurge, true);
  assert.strictEqual(r.checks.nearAth, true); assert.strictEqual(r.entry, true);
});
t('거래량 평균에 당일 미포함', () => {
  const h = series(260, i => 100 + i, i => i === 259 ? 1500 : 1000);
  assert.strictEqual(L.evalEntry(h, { athManual: 1 }).checks.volSurge, true);   // 1500 ≥ 1000×1.5
  const h2 = series(260, i => 100 + i, i => i === 259 ? 1499 : 1000);
  assert.strictEqual(L.evalEntry(h2, { athManual: 1 }).checks.volSurge, false);
});
t('이력 부족 → 판정 불가(null), false 우선', () => {
  const h = series(100, i => 100 + i, i => i === 99 ? 5000 : 1000);   // 거래량은 충족시켜 이력 부족만 남긴다
  const r = L.evalEntry(h, {});
  assert.strictEqual(r.checks.sma200Rising, null); assert.strictEqual(r.entry, null);
  const h2 = series(100, i => 200 - i);  // 하락: 52주 고점 대비 -50%
  const r2 = L.evalEntry(h2, { high52: 200 });
  assert.strictEqual(r2.checks.near52, false); assert.strictEqual(r2.entry, false);
});
t('부분 이력 ATH: 충족은 확정 불가, 미충족은 확정', () => {
  const up = series(260, i => 100 + i);
  assert.strictEqual(L.evalEntry(up, {}).checks.nearAth, null);
  const down = series(260, i => i < 100 ? 300 : 150);
  assert.strictEqual(L.evalEntry(down, {}).checks.nearAth, false);
});
t('하락 추세 → 200일선 상승 false', () => {
  const h = series(260, i => 400 - i);
  const r = L.evalEntry(h, { athManual: 400 });
  assert.strictEqual(r.checks.sma200Rising, false); assert.strictEqual(r.entry, false);
});

// ---- 기업행위 보정 ----
t('5:1 분할 보정', () => {
  const h = [{ date: '2026-01-01', close: 500, volume: 10 }, { date: '2026-01-02', close: 100, volume: 50 }];
  const a = L.adjustForActions(h, [{ date: '2026-01-02', ratio: 5 }]);
  assert.strictEqual(a[0].close, 100); assert.strictEqual(a[0].volume, 50); assert.strictEqual(a[1].close, 100);
});
t('cleanHistory 정렬·중복 제거', () => {
  const c = L.cleanHistory([{ date: '2026-01-02', close: 2 }, { date: '2026-01-01', close: 1 }, { date: '2026-01-02', close: 3 }]);
  assert.strictEqual(JSON.stringify(c.map(r => r.close)), '[1,3]');
});

// ---- 재알림 ----
t('재알림: 첫 충족 알림, 연속 충족 무알림, 5일 꺼진 뒤 재알림', () => {
  let s = {}, d;
  d = L.entryAlertDecision(s, true, 5); assert.strictEqual(d.alert, true); s = d.state;
  d = L.entryAlertDecision(s, true, 5); assert.strictEqual(d.alert, false); s = d.state;
  for (let i = 0; i < 3; i++) { d = L.entryAlertDecision(s, false, 5); s = d.state; }
  d = L.entryAlertDecision(s, true, 5); assert.strictEqual(d.alert, false, '3일만 꺼졌으면 재알림 안 함'); s = d.state;
  for (let i = 0; i < 5; i++) { d = L.entryAlertDecision(s, false, 5); s = d.state; }
  d = L.entryAlertDecision(s, true, 5); assert.strictEqual(d.alert, true, '5일 꺼진 뒤 재알림');
});
t('재알림: 판정 불가일은 꺼진 날로 세지 않음', () => {
  let s = { everAlerted: true, offCount: 4, entryNow: false };
  let d = L.entryAlertDecision(s, null, 5); assert.strictEqual(d.state.offCount, 4);
  d = L.entryAlertDecision(d.state, true, 5); assert.strictEqual(d.alert, false);
});
t('재알림: 판정 불가 다음 날 충족은 wasOn=false로 본다', () => {
  let s = { everAlerted: false, offCount: 0, entryNow: null };
  assert.strictEqual(L.entryAlertDecision(s, true, 5).alert, true);
});

// ---- 손절·장 시간 ----
t('stopTouched', () => {
  assert.strictEqual(L.stopTouched(99, 100), true); assert.strictEqual(L.stopTouched(100, 100), true);
  assert.strictEqual(L.stopTouched(101, 100), false); assert.strictEqual(L.stopTouched(null, 100), false);
  assert.strictEqual(L.stopTouched(50, ''), false); assert.strictEqual(L.stopTouched(50, 0), false);
});
t('isSessionOpen', () => {
  assert.strictEqual(L.isSessionOpen('KR', 1, '09:00'), true); assert.strictEqual(L.isSessionOpen('KR', 1, '15:31'), false);
  assert.strictEqual(L.isSessionOpen('KR', 6, '10:00'), false); assert.strictEqual(L.isSessionOpen('US', 5, '15:59'), true);
  assert.strictEqual(L.isSessionOpen('US', 3, '09:29'), false);
});

// ---- 점수 ----
t('주주환원: 0은 false, 순이익 ≤0은 null, 자료 없음 null', () => {
  assert.strictEqual(L.payoutRatioCond(0, 100, 0.4), false); assert.strictEqual(L.payoutRatioCond(50, 100, 0.4), true);
  assert.strictEqual(L.payoutRatioCond(30, 100, 0.4), false); assert.strictEqual(L.payoutRatioCond(50, -10, 0.4), null);
  assert.strictEqual(L.payoutRatioCond(null, 100, 0.4), null);
});
t('주주환원 3년 연속 유지·증가', () => {
  assert.strictEqual(L.payoutSustainCond([10, 10, 12, 15]), true); assert.strictEqual(L.payoutSustainCond([10, 12, 11, 15]), false);
  assert.strictEqual(L.payoutSustainCond([0, 0, 0, 0]), false); assert.strictEqual(L.payoutSustainCond([10, null, 12, 15]), null);
});
t('자기 과거 하위 30%', () => {
  const hist = [10, 12, 14, 16, 18, 20, 22, 24, 26, 28];
  assert.strictEqual(L.lowInOwnHistoryCond(13, hist, 0.3, 5), true);
  assert.strictEqual(L.lowInOwnHistoryCond(20, hist, 0.3, 5), false);
  assert.strictEqual(L.lowInOwnHistoryCond(-5, hist, 0.3, 5), null);
  assert.strictEqual(L.lowInOwnHistoryCond(13, [10, 12, 14], 0.3, 5), null);
});
t('점수: 분류 소계 평균과 순위 자격', () => {
  const full = { a: [true, true], b: [true, false], c: [false, false], d: [true, null], e: [false, true] };
  const r = L.scoreCategories(full, 8);
  assert.strictEqual(r.judged, 9); assert.strictEqual(r.eligible, true);
  assert.strictEqual(r.total, 60);   // (1 + .5 + 0 + 1 + .5)/5
  const missingCat = { a: [true, true], b: [true, true], c: [true, true], d: [true, true], e: [null, null] };
  const r2 = L.scoreCategories(missingCat, 8);
  assert.strictEqual(r2.eligible, false, '한 분류가 전부 N/A면 순위 제외');
  const few = { a: [true, null], b: [true, null], c: [true, null], d: [true, null], e: [true, true] };
  assert.strictEqual(L.scoreCategories(few, 8).eligible, false, '판정 6개 < 8');
});
t('X06 예시: N/A 많은 종목이 순위에서 유리해지지 않음', () => {
  const sparse = { a: [true, null], b: [true, null], c: [true, null], d: [true, null], e: [null, true] };
  const dense = { a: [true, true], b: [true, true], c: [true, false], d: [true, true], e: [true, true] };
  const s = L.scoreCategories(sparse, 8), d = L.scoreCategories(dense, 8);
  assert.strictEqual(s.total > d.total, true);   // 점수 자체는 높게 나오지만
  assert.strictEqual(s.eligible, false);          // 순위 자격이 없어야 한다
  assert.strictEqual(d.eligible, true);
});

// ---- 금융업 ----
t('금융업 판정(X05)', () => {
  assert.strictEqual(L.isFinancial('KR', '64110', false), true);    // 은행
  assert.strictEqual(L.isFinancial('KR', '65110', false), true);    // 보험
  assert.strictEqual(L.isFinancial('KR', '64992', false), false);   // 비금융 지주
  assert.strictEqual(L.isFinancial('KR', '64992', true), true);     // 금융지주
  assert.strictEqual(L.isFinancial('KR', '26110', false), false);
  assert.strictEqual(L.isFinancial('US', '6021', false), true); assert.strictEqual(L.isFinancial('US', '6311', false), true);
  assert.strictEqual(L.isFinancial('US', '6500', false), false); assert.strictEqual(L.isFinancial('US', '6794', false), false);
  assert.strictEqual(L.isFinancial('US', '', false), false);
});

// ---- 재무 기간 ----
t('한국 누적 → 분기 단독', () => {
  const q = L.krQuartersFromCumulative(10, 25, 45, 70);
  assert.strictEqual([q.q1, q.q2, q.q3, q.q4].join(), '10,15,20,25');
  assert.strictEqual(L.krQuartersFromCumulative(10, null, 45, 70).q2, null);
});
t('미국 4분기·TTM', () => {
  assert.strictEqual(L.usQ4(100, 20, 25, 30), 25); assert.strictEqual(L.usQ4(100, 20, null, 30), null);
  assert.strictEqual(L.ttm([1, 2, 3, 4]), 10); assert.strictEqual(L.ttm([1, 2, 3]), null);
});
t('섹터 비율과 표본 부족', () => {
  const rows = [];
  for (let i = 0; i < 25; i++) rows.push({ sector: 'A', near: i < 10 });
  for (let i = 0; i < 11; i++) rows.push({ sector: 'B', near: true });
  rows.push({ sector: 'B', near: null });
  const r = L.sectorRatios(rows, 20);
  assert.strictEqual(r.A.ratio, 0.4); assert.strictEqual(r.B.ratio, null); assert.strictEqual(r.B.sampleShort, true); assert.strictEqual(r.B.n, 11);
});

// ---- 일정(설계서 v1.2 분기 고정 일자 표와 대조) ----
t('2026 법정 기한·갱신 시점', () => {
  const s = L.reviewSchedule(2026);
  const row = k => [s[k].kr, s[k].us1, s[k].us2].join(',');
  assert.strictEqual(row('annual'), '2026-03-31,2026-03-16,2026-04-07');
  assert.strictEqual(row('q1'), '2026-05-15,2026-05-11,2026-05-22');
  assert.strictEqual(row('q2'), '2026-08-14,2026-08-10,2026-08-21');
  assert.strictEqual(row('q3'), '2026-11-16,2026-11-09,2026-11-23');
});

// ---- 금융위원회 응답 해석 ----
t('금융위 응답: 여러 행·한 행·빈 응답', () => {
  const many = { response: { body: { items: { item: [{ basDt: '20261127', srtnCd: '005930', clpr: '55,000', trqu: '123', hipr: '56000', lopr: '54000' }, { basDt: '20261126', srtnCd: '005930', clpr: '54000', trqu: '100' }] } } } };
  const rows = L.parseFscItems(many).map(L.fscItemToRow);
  assert.strictEqual(rows.length, 2); assert.strictEqual(rows[0].date, '2026-11-27'); assert.strictEqual(rows[0].close, 55000);
  const one = { response: { body: { items: { item: { basDt: '20261127', srtnCd: '5930', clpr: '1' } } } } };
  assert.strictEqual(L.parseFscItems(one).map(L.fscItemToRow)[0].code, '005930');
  assert.strictEqual(L.parseFscItems({ response: { body: { items: '' } } }).length, 0);
  assert.strictEqual(L.parseFscItems({}).length, 0);
});


// ---- v0.2.0 종가 기준 손절 ----
t('손절 유형 정규화', () => {
  assert.strictEqual(L.normStopType('가치형'), 'value'); assert.strictEqual(L.normStopType(' 추세형 '), 'trend');
  assert.strictEqual(L.normStopType('Value'), 'value'); assert.strictEqual(L.normStopType(''), null);
});
t('손절 판정: 첫 충족 → 같은 날 재실행 무알림 → 다음 날 확인(회복해도)', () => {
  let d = L.stopDecision({}, 95, 100, '2026-12-01');
  assert.strictEqual(d.kind, 'BREACH'); assert.strictEqual(d.state.breachDate, '2026-12-01');
  let d2 = L.stopDecision(d.state, 95, 100, '2026-12-01'); assert.strictEqual(d2.kind, null);
  let d3 = L.stopDecision(d.state, 105, 100, '2026-12-02');
  assert.strictEqual(d3.kind, 'REMINDER'); assert.strictEqual(d3.recovered, true); assert.strictEqual(d3.state.breachDate, '2026-12-01');
});
t('손절 판정: 미충족이면 아무것도 없음, 같은 값이면 충족(≤)', () => {
  assert.strictEqual(L.stopDecision({}, 101, 100, 'x').kind, null);
  assert.strictEqual(L.stopDecision({}, 100, 100, 'x').kind, 'BREACH');
  assert.strictEqual(L.stopDecision({}, null, 100, 'x').kind, null);
});
t('손절 판정: 충족 뒤 손절가 변경 감지', () => {
  const st = { breachDate: '2026-12-01', breachStop: 100 };
  const a = L.stopDecision(st, 95, 90, '2026-12-02');
  assert.strictEqual(a.kind, 'STOP_CHANGED'); assert.strictEqual(a.retouched, false); assert.strictEqual(a.state.breachDate, '');
  const b = L.stopDecision(st, 85, 90, '2026-12-02');
  assert.strictEqual(b.retouched, true); assert.strictEqual(b.state.breachStop, 90);
  // 시트에서 문자열로 읽힌 같은 손절가는 변경으로 보지 않음
  assert.strictEqual(L.stopDecision({ breachDate: '2026-12-01', breachStop: '100' }, 95, 100, '2026-12-02').kind, 'REMINDER');
});
t('가치 기준일 낡음 판정', () => {
  assert.strictEqual(L.valuationStale('KR', '2026-11-20', '2026-12-01'), false);
  assert.strictEqual(L.valuationStale('KR', '2026-11-10', '2026-11-20'), true);      // 11-16 3분기 기한 경과
  assert.strictEqual(L.valuationStale('US', '2026-11-10', '2026-11-20'), false);     // 미국 2차는 11-23
  assert.strictEqual(L.valuationStale('US', '2026-11-10', '2026-11-24'), true);
  assert.strictEqual(L.valuationStale('KR', '2026-12-20', '2027-04-01'), true);      // 연간 기한 경과
  assert.strictEqual(L.valuationStale('KR', '', '2026-12-01'), true);
});
t('알림 문안: 추세형은 가치 줄 없음, 가치형은 기준값 줄 있음', () => {
  const base = { kind: 'BREACH', name: 'A', code: '000001', market: 'KR', close: 95, stop: 100, sma200: 100, high52: 120 };
  const tr = L.buildStopMessage(Object.assign({ type: 'trend' }, base));
  assert.ok(/추세형/.test(tr.subject)); assert.ok(!/가치 참고/.test(tr.body)); assert.ok(/기술적 판단/.test(tr.body));
  assert.ok(/손절가 대비 -5%/.test(tr.body)); assert.ok(/52주 고점 대비 -20.8%/.test(tr.body));
  const va = L.buildStopMessage(Object.assign({ type: 'value', valuation: { base: 120, currency: 'KRW', asOf: '2026-11-20' }, stale: true }, base));
  assert.ok(/가치형/.test(va.subject)); assert.ok(/기준값 120 KRW/.test(va.body)); assert.ok(/-20.8%/.test(va.body));
  assert.ok(/기대값 아님/.test(va.body)); assert.ok(/재계산이 필요/.test(va.body)); assert.ok(/판정에 쓰지 않음/.test(va.body));
  const nov = L.buildStopMessage(Object.assign({ type: 'value', valuation: null }, base));
  assert.ok(/가치 미산출/.test(nov.body));
  const none = L.buildStopMessage(Object.assign({ type: null }, base));
  assert.ok(/추세형으로 처리/.test(none.body)); assert.ok(!/가치 참고/.test(none.body));
  const rem = L.buildStopMessage(Object.assign({ type: 'trend', breachDate: '2026-12-01', recovered: true }, base, { kind: 'REMINDER' }));
  assert.ok(/미실행 확인/.test(rem.subject)); assert.ok(/매도 대상은 그대로/.test(rem.body));
});


// ---- v0.3.0 주간 정상 작동 ----
t('실행 기록 요약', () => {
  const rows = [
    { ts: '2026-11-20 16:20:00', job: 'daily_KR', status: 'OK' },          // 기간 밖
    { ts: '2026-11-24 16:21:00', job: 'daily_KR', status: 'OK' },
    { ts: new Date(2026, 10, 25, 6, 40), job: 'daily_US', status: 'ERROR' },
    { ts: '2026-11-26 16:22:00', job: 'daily_KR', status: 'SKIP' },
    { ts: '2026-11-27 16:20:00', job: 'daily_KR', status: 'OK' }];
  const r = L.summarizeRunLog(rows, '2026-11-23');
  assert.strictEqual(r.total.OK, 2); assert.strictEqual(r.total.ERROR, 1); assert.strictEqual(r.total.SKIP, 1);
  assert.strictEqual(r.byJob.daily_US.ERROR, 1); assert.strictEqual(r.healthy, false);
  assert.strictEqual(r.lastOk, '2026-11-27 16:20:00');
  assert.strictEqual(L.summarizeRunLog([], '2026-11-23').healthy, false);   // 기록 없음도 정상 아님
  assert.strictEqual(L.summarizeRunLog(rows.filter(x => x.status !== 'ERROR'), '2026-11-23').healthy, true);
});
t('가치 미산출 문구에 요청 방법 안내', () => {
  const m = L.buildStopMessage({ kind: 'BREACH', name: 'B사', code: '000002', market: 'KR', type: 'value', close: 9, stop: 10, valuation: null });
  assert.ok(/B사 가치형 등록/.test(m.body));
});


// ---- v0.3.1 키 점검 ----
t('인증키 정리', () => {
  assert.strictEqual(L.normalizeKey('  abc123\n'), 'abc123');
  assert.strictEqual(L.normalizeKey('ab%2Bcd%3D%3D'), 'ab+cd==');
  assert.strictEqual(L.normalizeKey('ab+cd=='), 'ab+cd==');
  assert.strictEqual(L.normalizeKey('a b\tc'), 'abc');
  assert.strictEqual(L.normalizeKey(null), '');
});
t('키 요약은 앞뒤 4글자만', () => {
  const d = L.describeKey('a7d6' + 'x'.repeat(56) + '5ea9');
  assert.strictEqual(d.length, 64); assert.strictEqual(d.head, 'a7d6'); assert.strictEqual(d.tail, '5ea9');
  assert.strictEqual(L.describeKey('0123abcd').kind, '영문·숫자만(16진수)');
});
t('포털 오류 쉬운 말', () => {
  const j = '{"OpenAPI_ServiceResponse":{"cmmMsgHeader":{"errMsg":"SERVICE_KEY_IS_NOT_REGISTERED_ERROR","returnAuthMsg":"등록되지 않은 서비스키","returnReasonCode":"30"}}}';
  const e = L.explainPortalError(403, j);
  assert.strictEqual(e.code, '30'); assert.ok(/Decoding/.test(e.hint));
  const x = L.explainPortalError(200, '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE_ACCESS_DENIED_ERROR</errMsg><returnReasonCode>20</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>');
  assert.strictEqual(x.code, '20'); assert.ok(/승인/.test(x.hint));
  assert.strictEqual(L.explainPortalError(500, 'oops').code, '');
});

// ---- v0.4.0 손절가 자동 상향 ----
function ohlc(n, f) {
  const out = []; let d = Date.UTC(2026, 0, 5);
  while (out.length < n) { const dt = new Date(d); const wd = dt.getUTCDay(); if (wd && wd < 6) { const c = f(out.length); out.push({ date: dt.toISOString().slice(0, 10), close: c, high: c + 2, low: c - 2, volume: 1 }); } d += 86400000; }
  return out;
}
t('ATR 단순 평균: 진폭 4 일정 → 4', () => {
  const h = ohlc(30, () => 100);
  assert.strictEqual(L.atr(h, 22), 4);
});
t('ATR: 전일 종가 갭 반영', () => {
  const h = [{ close: 100 }, { close: 110, high: 111, low: 109 }];
  assert.strictEqual(L.atr(h, 1), 11);     // |111-100|
});
t('ATR: 고가·저가 없으면 null', () => {
  const h = ohlc(30, () => 100); h[h.length - 3].high = null;
  assert.strictEqual(L.atr(h, 22), null);
  assert.strictEqual(L.atr(ohlc(10, () => 1), 22), null);
});
t('ATR 공식: 진폭 평균', () => {
  const h = [{ close: 10 }, { close: 12, high: 13, low: 9 }, { close: 11, high: 12, low: 10 }];
  assert.strictEqual(L.atr(h, 2), (4 + 2) / 2);
});
t('한국 호가 단위', () => {
  assert.strictEqual(L.krTick(1999), 1); assert.strictEqual(L.krTick(2000), 5); assert.strictEqual(L.krTick(19990), 10);
  assert.strictEqual(L.krTick(20000), 50); assert.strictEqual(L.krTick(199900), 100); assert.strictEqual(L.krTick(200000), 500);
  assert.strictEqual(L.krTick(788000), 1000);
});
t('손절가 내림: 한국 호가·미국 센트', () => {
  assert.strictEqual(L.roundStop('KR', 139179.3), 139100);
  assert.strictEqual(L.roundStop('KR', 788318.2), 788000);
  assert.strictEqual(L.roundStop('KR', 245250), 245000);
  assert.strictEqual(L.roundStop('US', 235.519), 235.51);
  assert.strictEqual(L.roundStop('US', 226.08), 226.08);
});
t('상향: 후보가 높을 때만, 내리지 않음', () => {
  const h = ohlc(30, i => 100 + i);            // 마지막 종가 129, ATR 4 → 후보 117
  const today = h[h.length - 1].date;
  const up = L.raiseStopDecision({ hist: h, today, stop: 110, breachDate: '', market: 'US', n: 22, mult: 3 });
  assert.ok(up.raise); assert.strictEqual(up.newStop, 117 - 0); assert.strictEqual(up.prevStop, 110);
  const keep = L.raiseStopDecision({ hist: h, today, stop: 120, breachDate: '', market: 'US', n: 22, mult: 3 });
  assert.ok(!keep.raise);
});
t('상향 안 함: 충족 상태·오늘 가격 없음·손절가 없음', () => {
  const h = ohlc(30, i => 100 + i), today = h[h.length - 1].date;
  assert.ok(!L.raiseStopDecision({ hist: h, today, stop: 50, breachDate: '2026-01-02', market: 'US' }).raise);
  assert.ok(!L.raiseStopDecision({ hist: h, today: '2099-01-01', stop: 50, breachDate: '', market: 'US' }).raise);
  assert.ok(!L.raiseStopDecision({ hist: h, today, stop: '', breachDate: '', market: 'US' }).raise);
});
t('분할 보정이 고가·저가도 나눔', () => {
  const r = L.adjustForActions([{ date: '2026-01-02', close: 100, high: 110, low: 90, volume: 10 }], [{ date: '2026-01-03', ratio: 2 }]);
  assert.strictEqual(r[0].high, 55); assert.strictEqual(r[0].low, 45); assert.strictEqual(r[0].volume, 20);
});
t('isTrue: FALSE만 꺼짐', () => {
  assert.ok(L.isTrue('TRUE')); assert.ok(L.isTrue(true)); assert.ok(L.isTrue(''));
  assert.ok(!L.isTrue('FALSE')); assert.ok(!L.isTrue(false)); assert.ok(!L.isTrue(' false '));
});

// v0.7
assert.strictEqual(L.suspectAction('KR', 100000, 50000), true, '한국 반토막 = 분할 의심');
assert.strictEqual(L.suspectAction('KR', 100000, 70000), false, '한국 -30%(하한가)는 정상 가능');
assert.strictEqual(L.suspectAction('US', 100, 64), true, '미국 -35% 이상 급락 표시');
assert.strictEqual(L.suspectAction('US', 100, 70), false);
assert.strictEqual(L.looksHoliday([{ code: 'A', date: '2026-11-27' }, { code: 'B', date: '2026-11-27' }], 2), true);
assert.strictEqual(L.looksHoliday([{ code: 'A', date: '2026-11-27' }], 2), false, '일부만 지연이면 휴장 아님');
assert.strictEqual(L.maskKeys('x?crtfc_key=ABC123&y=1 serviceKey=zz'), 'x?crtfc_key=***&y=1 serviceKey=***');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
