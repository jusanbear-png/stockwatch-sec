// v0.8.9d 운영 시나리오 시험: 웹 앱(보유 추가·수정·매도)과 장 마감 엔진(dailyKR/US)을 한 환경에서 이어 돌린다.
const h = require('./_scenario_harness.js');
const { run, call, tab, main, GF, YH, mails, files, setNow, FakeDate, RealDate, check, findings } = h;

setNow('2026-12-01T07:20:00Z');   // 한국 화 16:20
run('setup()');
const dq = main.getSheetByName('dash_quotes') || main.insertSheet('dash_quotes');
const origRow = (r) => ['=IF(holdings!C' + r + '="","",holdings!A' + r + '&":"&IF(holdings!A' + r + '="KR",TEXT(holdings!C' + r + ',"000000"),UPPER(holdings!C' + r + ')))', '=IF(A' + r + '="","",holdings!D' + r + ')', '=IF(A' + r + '="","",IFERROR(GOOGLEFINANCE(I' + r + ',"price"),""))', '=x', '=x', '=x', '=x', '=x', '=IF(A' + r + '="","",holdings!B' + r + '&":"&MID(A' + r + ',4,20))'];
dq.data = [['key', 'name', 'price', 'high52', 'low52', 'changepct', 'closeyest', 'tradetime', 'symbol']];
for (let r = 2; r <= 19; r++) dq.data.push(origRow(r));
dq.data.push(['MKT:USDKRW', '원달러', 1400, '', '', '', '', '', 'CURRENCY:USDKRW']);
const days = (n, endIso) => { const out = []; let d = RealDate.parse(endIso + 'T00:00:00Z'); while (out.length < n) { const wd = new RealDate(d).getUTCDay(); if (wd && wd < 6) out.unshift(new RealDate(d).toISOString().slice(0, 10)); d -= 86400000; } return out; };
files.HIST.getSheetByName('prices_daily').getRange(2, 1, 250, 8).setValues(days(250, '2026-11-30').map((dd, i) => [dd, 'KR', '005930', 50000 + i * 100, 1000, 50500 + i * 100, 49500 + i * 100, 'T']));
const gf = (sym, price) => { GF[sym] = { price, high52: price * 1.1, low52: price * 0.7, volumeavg: 1000, marketcap: 1, volume: 2000, high: price + 300, low: price - 300, tradetime: new FakeDate(h.getNow() - 3600000), datadelay: 0, closeyest: price, changepct: 0 }; };
const st = (k) => tab('rule_state').find(r => r[0] === k) || [];
const add = (o) => call('addHoldingRow', Object.assign({ market: 'KR', exchange: 'KRX', buyDate: '2026-12-01', qty: 1, stopMethod: '추세형' }, o));

// S1 웹 앱으로 새로 산 종목 → 그날 장 마감 판정이 정상(손절가 누락 아님) → 화면에 매수일·현재가
check(add({ code: '5930', name: '삼성전자', qty: 10, buyPrice: 75000, stopPrice: 72000 }).ok, 'S1 추가');
gf('KRX:005930', 74900);
run('dailyKR()');
check(!mails.some(m => /손절가 누락/.test(m.s)), 'S1 손절가 누락 메일 없음');
check(st('KR:005930')[1] === 'holding', 'S1 엔진이 보유로 판정');
let fd = run('getFastData()');
check(fd.holdings[0].price === 74900 && fd.holdings[0].buy_date === '2026-12-01', 'S1 화면 현재가·매수일');

// S2 손절 충족 → 매도 마감 → 며칠 뒤 재매수: 예전 충족 상태로 "미실행 확인" 메일이 오면 안 됨
setNow('2026-12-02T07:20:00Z'); gf('KRX:005930', 69000); run('dailyKR()');
check(mails.some(m => /손절 조건 충족/.test(m.s)), 'S2 충족 메일');
check(call('closeHoldingRow', 'KR', '005930', '2026-12-02', 68500).ok, 'S2 매도 마감');
check(st('KR:005930')[6] === '', 'S2 매도 마감 때 충족 상태 지움');
setNow('2026-12-07T07:20:00Z'); gf('KRX:005930', 76000);
check(add({ code: '005930', name: '삼성전자', buyDate: '2026-12-07', qty: 5, buyPrice: 76000, stopPrice: 72000 }).added, 'S2 재매수');
let m0 = mails.length; run('dailyKR()');
check(!mails.slice(m0).some(m => /미실행 확인/.test(m.s)), 'S2 재매수 뒤 예전 충족으로 미실행 메일 없음: ' + mails.slice(m0).map(m => m.s));

// S3 매도일이 매수일보다 앞이면 거부
check(call('closeHoldingRow', 'KR', '005930', '2026-12-03', '').ok === false, 'S3 매도일 < 매수일 거부');
// S4 수량 0 저장 거부(매도 마감으로 안내)
const r4 = call('updateHoldingRow', 'KR', '005930', 0, 76000, '추세형', '', '');
check(r4.ok === false && /매도 마감/.test(r4.message), 'S4 수량 0 거부');
// S5 기존 평단가가 빈 행에 추가 매수 합치기 거부
const hs = main.getSheetByName('holdings'), head = tab('holdings')[0];
const openRow = () => tab('holdings').findIndex(x => x[head.indexOf('code')] === '005930' && x[head.indexOf('status')] === 'open') + 1;
hs.getRange(openRow(), head.indexOf('buy_price') + 1).setValue('');
check(add({ code: '005930', name: '삼성전자', qty: 5, buyPrice: 80000, stopPrice: 1, merge: true }).ok === false, 'S5 빈 평단가 합치기 거부');
hs.getRange(openRow(), head.indexOf('buy_price') + 1).setValue(76000);

// S6 거래소 확인: GLD는 목록상 NYSE지만 현재가는 NYSEARCA → NYSEARCA를 고름, 지금가 반환
(main.getSheetByName('universe_us') || main.insertSheet('universe_us')).getRange(1, 1, 2, 5).setValues([['market', 'code', 'name', 'cik', 'exchange'], ['US', 'GLD', 'SPDR GOLD', '1', 'NYSE']]);
gf('NYSEARCA:GLD', 380);
const lk = call('lookupHoldingCandidate', 'US', 'gld');
check(lk.exchange === 'NYSEARCA' && lk.listedExchange === 'NYSE' && lk.quoteOk && lk.lastPrice === 380, 'S6 현재가 나오는 거래소 선택: ' + JSON.stringify(lk));
const lk2 = call('lookupHoldingCandidate', 'US', 'ZZZZ');
check(lk2.quoteChecked && !lk2.quoteOk, 'S6 현재가 없는 코드는 quoteOk=false');

// S7 한국 영문 혼용 단축코드(2024~) 허용, 잘못된 형식은 거부
check(call('lookupHoldingCandidate', 'KR', '0080G0').ok, 'S7 영문 혼용 코드 허용');
check(!call('lookupHoldingCandidate', 'KR', 'abc').ok && !call('lookupHoldingCandidate', 'US', '12$').ok, 'S7 잘못된 형식 거부');

// S8 매수·매도 반복으로 보유 행이 19행(현재가 수식 18칸)을 넘어도 새 종목 현재가가 나옴
for (let k = 0; k < 22; k++) {
  const code = String(100000 + k);
  add({ code, name: 'T' + k, buyPrice: 1000, stopPrice: 900 });
  if (k < 20) call('closeHoldingRow', 'KR', code, '2026-12-07', 1000);
  gf('KRX:' + code, 1000);
}
fd = run('getFastData()');
check(fd.holdings.some(x => x.key === 'KR:100021' && x.price === 1000), 'S8 25행 넘어도 현재가 표시');
check(dq.data.some(x => x[0] === 'MKT:USDKRW'), 'S8 시장 지표 줄 보존');
check(!fd.holdings.some(x => x.key === 'KR:100000'), 'S8 매도 마감 종목은 보유에서 빠짐');

// S9 시트에서 보유 행 정렬해도 줄 번호 짝이 맞음
const body = hs.data.slice(1).filter(x => x.some(v => v !== '')).reverse();
hs.data = [hs.data[0]].concat(body);
fd = run('getFastData()');
check(fd.holdings.find(x => x.key === 'KR:005930').price === 76000 && fd.holdings.find(x => x.key === 'KR:100021').price === 1000, 'S9 정렬 후 현재가 짝');

// S10 미국 점 티커 업종(BRK.B → 금융), 업종 코드 없는 종목은 산업재로 단정하지 않음
check(run("gicsSectorUS_('', 'BRK.B', '')") === '금융', 'S10 BRK.B 금융');
check(run("gicsSectorUS_('', 'ZZZZ', '')") === '기타', 'S10 업종 코드 없음 → 기타');

// S11 거래소를 잘못 넣은 보유(GLD를 NYSE로) → 현재가 없음 → 자동 확인으로 NYSEARCA로 바로잡기 · 추가 매수 때도 바로잡기
hs.getRange(hs.getLastRow() + 1, 1, 1, 14).setValues([['US', 'NYSE', 'GLD', '금 ETF', '2026-11-01', 360, 3, 330, '가치형', 'open', '', '', '', '']]);
call('ensureDashQuoteRows_', hs.getLastRow());
fd = run('getFastData()');
check(fd.holdings.find(x => x.key === 'US:GLD').price === null, 'S11 거래소 오타면 현재가 없음');
const fx1 = call('fixHoldingExchange', 'US', 'GLD');
check(fx1.ok && fx1.changed && fx1.exchange === 'NYSEARCA', 'S11 거래소 자동 확인: ' + JSON.stringify(fx1));
fd = run('getFastData()');
check(fd.holdings.find(x => x.key === 'US:GLD').price === 380, 'S11 바로잡은 뒤 현재가 표시');
check(call('fixHoldingExchange', 'US', 'GLD').changed === false, 'S11 맞으면 그대로');
hs.getRange(tab('holdings').findIndex(x => x[2] === 'GLD') + 1, 2).setValue('NYSE');
add({ market: 'US', code: 'GLD', name: '금 ETF', exchange: 'NYSEARCA', qty: 2, buyPrice: 380, stopPrice: 1, stopMethod: '가치형', merge: true });
const gRow = tab('holdings').find(x => x[2] === 'GLD');
check(gRow[1] === 'NYSEARCA' && gRow[6] === 5 && gRow[5] === 368, 'S11 추가 매수 합치며 거래소도 바로잡음: ' + gRow.slice(0, 8));

// S12 점수 표에 없는 보유 종목(ETF)을 누르면 그 종목이 열려야 함(점수 표 첫 줄로 바뀌면 안 됨)
const dash = require('fs').readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
check(/notScored: true/.test(dash) && /재무 점수 대상 아님/.test(dash), 'S12 점수 대상 아님 처리');
check(!/const s = findScore\(state\.detailKey\) \|\| \(\(DATA\.scoresKR/.test(dash), 'S12 첫 줄 대체 제거');

// S13 메일 등급: 보유+관심 종목은 기본으로 진입 관측 메일 없음, 손절 충족은 [긴급] 종목감시, 손절가 상향은 [기록] 종목감시
{
  const wl = main.getSheetByName('watchlist');
  wl.getRange(2, 1, 1, 11).setValues([['KR', 'KRX', '005930', '삼성전자', '2026-11-01', '관심', 'active', '', '', '', '']]);
  const ent = () => tab('alerts_log').filter(r => r[3] === 'ENTRY' && r[2] === '005930').length;
  const e0 = ent();
  setNow('2026-12-08T07:20:00Z'); gf('KRX:005930', 77000);
  run('dailyKR()');
  check(ent() === e0, 'S13 보유 중이면 진입 관측 알림 생략(ENTRY_ALERT_HELD 기본 FALSE)');
  check(mails.filter(m => /^\[(긴급|확인|기록)\] 종목감시 · /.test(m.s)).length === mails.filter(m => /종목감시/.test(m.s)).length, 'S13 모든 제목이 등급+종목감시로 시작');
  check(mails.some(m => m.s.indexOf('[긴급] 종목감시 · [손절 조건 충족') === 0), 'S13 손절 충족은 [긴급]');
  check(!mails.some(m => /^\[긴급\]/.test(m.s) && /손절가 상향/.test(m.s)), 'S13 손절가 상향은 [긴급] 아님');
  check(!mails.some(m => /\[긴급 손절\]/.test(m.s)), 'S13 옛 [긴급 손절] 제목 없음');
}

console.log('scenarios ' + h.ok() + ' passed, ' + findings.length + ' failed');
findings.forEach(f => console.error('FAIL', f));
process.exit(findings.length ? 1 : 0);
