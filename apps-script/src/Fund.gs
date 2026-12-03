/**
 * 종목 감시 프로그램 4단계 — 재무 수집·점수 (v0.8.5, 설계서 v1.3 "종목 표·필터·점수")
 * v0.8.5: 매일 한국 장 마감 뒤 최신 시가총액만 반영해 점수를 15초 내 재계산하는 refreshKrMcapAndRescore_() 추가(점수식 변경 없음)
 * v0.7.6: 섹터 ROE 기준을 평균(mean) → 중앙값(median)으로 통일(PER·PBR과 같은 기준, 극단값 영향 제거)
 * v0.7.5: 한국 scores 월 1회 스냅숏 보존(snapshotScoresKR_ → scores_history 탭, 같은 달 중복 방지·수동 덮어쓰기 지원)
 * v0.7.4: 모르는 조건(N/A)을 0점으로 두지 않고 같은 업종(→대분류→전체) 중앙값으로 채워 순위용 총점(total)을 계산. 확정 점수(total_known)·상한(total_max)·채운 조건(na_filled)·조건별 연속 점수(s_*)를 함께 기록
 * v0.7.3 (Claude 검토): 649 판정을 '세 자리 649 또는 64992'일 때만 이름 확인으로 좁힘(6491 리스·6492 카드·할부 등 다섯 자리 금융 코드는 그대로 금융업)
 * v0.7.2 자가 감사 패치: 비금융 지주회사(649) 오분류 수정(쿠쿠홀딩스·효성·오리온홀딩스·HDC 등) + status "판정 부족" 호환 통일
 *
 * v0.7.1 변경 (2026-11-29):
 *   - P1: scores·scores_us 쓰기 시 judged·sector_rank 열 텍스트 서식('@') 고정 (날짜 자동 변환 버그 수정)
 *   - P3: 개별 조건 수식 보완 — Q2(빚+영업적자 0점), S1(적자+무환원 0점), P2(대분류 ROE 폴백), G2(양수 성장 필수), V1·V2(표본 부족 시 업종 중앙값 폴백)
 *   - P4: 10점 만점 연속 점수화(조건당 0.0~1.0, 분류별 0.0~2.0, 금융 4.0점 만점) + 판정 부족 완화(judged≥7 & 빈 분류≤1) + settings 경계값 분리
 *
 * 이 파일은 Code.gs와 같은 Apps Script 프로젝트에 "새 파일"로 넣는다(Code.gs의 APP·Lib·시트 도우미를 같이 쓴다).
 *
 * 하는 일(한국)
 *   1) 1차 범위: 금융위원회 주식시세(전 종목, 최근 거래일) → 코스피·코스닥 보통주 시가총액(종류주 합산) 상위 N
 *      제외: 코넥스, 우선주(코드 6번째 자리가 0이 아님), 스팩, 리츠. 상장 1년 미만은 제외하지 않고 "판정 불가" 표시
 *   2) 연말 시가총액: 금융위원회 주식시세의 각 해 마지막 거래일(연도별 PER·PBR용)
 *   3) 재무: OpenDART 단일회사 전체 재무제표(연결 우선, 없으면 별도) + 회사 개황(업종) + 자기주식 현황(소각 비율)
 *   4) 점수: 일반 기업 5개 분류 × 2조건, 금융업 별도 4조건. 확인된 0은 0점, 모르면 N/A
 * 미국(SEC): 구글 Apps Script 요청은 SEC가 막는다는 보고가 있어(Apps Script는 SEC가 요구하는 User-Agent를 바꿀 수 없음)
 *   이 버전은 연결 점검(T2)만 한다. 수집 경로는 점검 결과를 보고 정한다.
 *
 * 한도: Apps Script 1회 6분 → 4분 30초마다 끊고 1분 뒤 이어서 실행(일회성 트리거). OpenDART 하루 20,000건.
 * 이 프로그램은 주문하지 않는다.
 */

var FUND = {
  DART: 'https://opendart.fss.or.kr/api/',
  REF_CORP: '00126380',          // 삼성전자: 최신 보고서가 나왔는지 확인하는 기준 회사
  REPORT_NAMES: { '11011': '사업보고서', '11012': '반기보고서', '11013': '1분기보고서', '11014': '3분기보고서' },
  QUARTER_ORDER: ['11014', '11012', '11013'],
  STATE_KEY: 'FUND_STATE',
  HANDLER: 'fundContinue'
};

// ============================================================
// 1. 순수 계산(FLib) — 구글 서비스 없이 시험할 수 있는 부분
// ============================================================

var FLib = (function () {
  function num(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).replace(/,/g, '').trim();
    if (s === '' || s === '-') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  /** 계정명 정리: 공백·앞 번호(Ⅰ. 1.)·괄호 내용 제거 */
  function normName(nm) {
    var s = String(nm || '').replace(/\s/g, '');
    s = s.replace(/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+[.\)]?/, '').replace(/^\d+[.\)]/, '').replace(/^[IVX]+\./, '');
    s = s.replace(/\([^)]*\)/g, '').replace(/[·ㆍ]/g, '');
    return s;
  }
  function normId(id) { return String(id || '').replace(/^ifrs_/, 'ifrs-full_'); }

  // 항목 정의: 표준 계정 ID 우선, 없으면 계정명 규칙. sj: 찾는 재무제표 구분
  var ITEMS = {
    rev: { sj: ['IS', 'CIS'], ids: ['ifrs-full_Revenue'], re: /^(매출액|매출|수익|영업수익|매출및지분법손익)$/ },
    oi: { sj: ['IS', 'CIS'], ids: ['dart_OperatingIncomeLoss'], re: /^(영업이익|영업손익|영업손실)$/ },
    ni_parent: { sj: ['IS', 'CIS'], ids: ['ifrs-full_ProfitLossAttributableToOwnersOfParent'],
      test: function (n) { return /지배기업|지배주주/.test(n) && !/비지배/.test(n) && !/포괄/.test(n) && /(순이익|순손익|순손실|소유주지분|지분)/.test(n); } },
    ni: { sj: ['IS', 'CIS'], ids: ['ifrs-full_ProfitLoss'], re: /^(당기|분기|반기)?순(이익|손익|손실)$/ },
    eq_parent: { sj: ['BS'], ids: ['ifrs-full_EquityAttributableToOwnersOfParent'],
      test: function (n) { return /지배기업|지배주주/.test(n) && !/비지배/.test(n) && /(자본|지분)/.test(n); } },
    eq: { sj: ['BS'], ids: ['ifrs-full_Equity'], re: /^자본총계$/ },
    cash: { sj: ['BS'], ids: ['ifrs-full_CashAndCashEquivalents'], re: /^현금및현금성자산$/ },
    assets: { sj: ['BS'], ids: ['ifrs-full_Assets'], re: /^자산총계$/ },   // v0.8.9i: ROA(레버리지 ROE 점검, 엉드루 R011)
    cfo: { sj: ['CF'], ids: ['ifrs-full_CashFlowsFromUsedInOperatingActivities'], re: /^영업활동.*현금흐름$/ },
    // v0.8.9j: 자동 가격밴드(B7) 재료 — 영업 세율(법인세 ÷ 세전이익)·단기금융상품(현금성 비영업자산)
    tax: { sj: ['IS', 'CIS'], ids: ['ifrs-full_IncomeTaxExpenseContinuingOperations'], re: /^(법인세비용|법인세수익|법인세비용수익|법인세등|법인세비용\/수익)$/ },
    pretax: { sj: ['IS', 'CIS'], ids: ['ifrs-full_ProfitLossBeforeTax'], re: /^(법인세비용차감전|법인세차감전)(계속영업)?(순이익|순손익|순손실|이익|손익|손실|계속영업이익|계속사업이익)$/ },
    sti: { sj: ['BS'], ids: [], re: /^(단기금융상품|단기투자자산)$/ }
  };
  // v0.8.9j: ITEMS에 새로 넣은 값만 있는 기간을 "자료 있음"으로 세지 않게 한다(기존 수집 동작 보존)
  var VAL_ONLY_KEYS = ['debt', 'div', 'bb', 'tax', 'pretax', 'sti', 'capex', 'intang', 'intpaid'];

  function pick(list, def) {
    var rows = list.filter(function (r) { return def.sj.indexOf(r.sj_div) >= 0; });
    // IS가 있으면 IS 먼저(포괄손익계산서의 귀속 줄과 섞이지 않게)
    rows.sort(function (a, b) { return def.sj.indexOf(a.sj_div) - def.sj.indexOf(b.sj_div); });
    for (var i = 0; i < rows.length; i++) if (def.ids.indexOf(normId(rows[i].account_id)) >= 0) return rows[i];
    for (var j = 0; j < rows.length; j++) {
      var n = normName(rows[j].account_nm);
      if (def.re ? def.re.test(n) : def.test(n)) return rows[j];
    }
    return null;
  }

  /** 기간별 금액 칸 이름: kind 'annual'|'quarter', which 'cur'|'prev'|'prev2' */
  function field(sj, kind, which) {
    if (kind === 'annual') return { cur: ['thstrm_amount'], prev: ['frmtrm_amount'], prev2: ['bfefrmtrm_amount'] }[which];
    if (sj === 'IS' || sj === 'CIS') return { cur: ['thstrm_add_amount', 'thstrm_amount'], prev: ['frmtrm_add_amount', 'frmtrm_q_amount'] }[which];
    if (sj === 'CF') return { cur: ['thstrm_amount'], prev: ['frmtrm_amount'] }[which];
    return { cur: ['thstrm_amount'] }[which];        // BS: 분기보고서의 전기 칸은 직전 사업연도 말이라 쓰지 않음
  }
  function amount(row, kind, which) {
    if (!row) return null;
    var f = field(row.sj_div, kind, which);
    if (!f) return null;
    for (var i = 0; i < f.length; i++) { var v = num(row[f[i]]); if (v !== null) return v; }
    return null;
  }
  function sumLines(rows, kind, which, abs) {
    var tot = 0, any = false;
    rows.forEach(function (r) { var v = amount(r, kind, which); if (v !== null) { tot += abs ? Math.abs(v) : v; any = true; } });
    return { value: any ? tot : null, lines: rows.length };
  }

  /** 차입금·사채 줄(재무상태표 본문). 리스부채는 넣지 않는다(해석). 합계 줄과 세부 줄이 함께 있으면 합계 줄을 뺀다. */
  function debtRows(list) {
    var rows = list.filter(function (r) {
      if (r.sj_div !== 'BS') return false;
      var n = normName(r.account_nm);
      if (!/(차입금|사채)/.test(n)) return false;
      return !/(사채할인|할증|전환권|신주인수권|교환권|이자|대여금|미지급|보증|충당|리스)/.test(n);
    });
    var combined = rows.filter(function (r) { var n = normName(r.account_nm); return /차입금/.test(n) && /사채/.test(n); });
    if (combined.length && combined.length < rows.length) rows = rows.filter(function (r) { return combined.indexOf(r) < 0; });
    return rows;
  }
  function divRows(list) {
    return list.filter(function (r) {
      var n = normName(r.account_nm);
      return r.sj_div === 'CF' && /배당금(의)?지급|배당금지급|배당지급/.test(n) && !/(비지배|종속|수취|수입|수령)/.test(n);
    });
  }
  function buybackRows(list) {
    return list.filter(function (r) { var n = normName(r.account_nm); return r.sj_div === 'CF' && /자기주식(의)?(취득|매입)/.test(n) && !/처분/.test(n); });
  }
  function daRows(list) {
    return list.filter(function (r) { var n = normName(r.account_nm); return r.sj_div === 'CF' && /(감가상각비|상각비)$/.test(n) && !/환입/.test(n); });
  }
  // v0.8.9j: 설비투자(유형자산 취득)·무형자산 취득·이자 지급(현금흐름표 본문 줄, 부호와 상관없이 크기)
  function capexRows(list) {
    return list.filter(function (r) { var n = normName(r.account_nm); return r.sj_div === 'CF' && /^유형자산의?취득(액)?$/.test(n); });
  }
  function intangRows(list) {
    return list.filter(function (r) { var n = normName(r.account_nm); return r.sj_div === 'CF' && /^무형자산의?취득(액)?$/.test(n); });
  }
  function intPaidRows(list) {
    return list.filter(function (r) { var n = normName(r.account_nm); return r.sj_div === 'CF' && /^(이자의?지급|이자지급액|이자비용의?지급)$/.test(n); });
  }

  /** DART 전체 재무제표 응답 1개에서 한 기간의 값을 꺼낸다. */
  function periodValues(list, kind, which) {
    var o = {};
    Object.keys(ITEMS).forEach(function (k) { o[k] = amount(pick(list, ITEMS[k]), kind, which); });
    var bsWhich = (kind === 'quarter') ? (which === 'cur' ? 'cur' : null) : which;
    if (bsWhich === null) { o.eq_parent = null; o.eq = null; o.cash = null; o.assets = null; o.sti = null; }
    var d = debtRows(list);
    o.debt = bsWhich === null ? null : (d.length ? sumLines(d, kind, bsWhich, true).value : (o.eq !== null || o.eq_parent !== null ? 0 : null));
    o.div = sumLines(divRows(list), kind, which, true).value;
    o.bb = sumLines(buybackRows(list), kind, which, true).value;
    var da = daRows(list);
    o.da = da.length ? sumLines(da, kind, which, true).value : null;
    o.capex = sumLines(capexRows(list), kind, which, true).value;
    o.intang = sumLines(intangRows(list), kind, which, true).value;
    o.intpaid = sumLines(intPaidRows(list), kind, which, true).value;
    // 현금흐름표가 응답에 있는데 배당·자사주 줄이 없으면 "본문에 없음 = 0"으로 본다
    var hasCF = list.some(function (r) { return r.sj_div === 'CF'; });
    if (hasCF && o.cfo !== null) { if (o.div === null) o.div = 0; if (o.bb === null) o.bb = 0; }
    return o;
  }

  /** 자기주식 취득·처분 현황 응답 → 소각 비율(소각 ÷ 취득, 최대 1). 모르면 null */
  function cancelRatio(list) {
    if (!list || !list.length) return null;
    var isTot = function (r) { return [r.acqs_mth1, r.acqs_mth2, r.acqs_mth3].some(function (x) { return /총계/.test(String(x || '')); }); };
    var isSub = function (r) { return [r.acqs_mth1, r.acqs_mth2, r.acqs_mth3].some(function (x) { return /계/.test(String(x || '')); }); };
    var tot = list.filter(isTot), rows = tot.length ? tot : list.filter(function (r) { return !isSub(r); });
    var acq = 0, inc = 0, any = false;
    var q = function (v) { return String(v || '').trim() === '-' ? 0 : num(v); };      // 자기주식 표의 '-'는 0
    rows.forEach(function (r) {
      var a = q(r.change_qy_acqs), c = q(r.change_qy_incnr);
      if (a !== null || c !== null) any = true;
      acq += a || 0; inc += c || 0;
    });
    if (!any) return null;
    if (acq <= 0) return inc > 0 ? 1 : 0;
    return Math.min(1, inc / acq);
  }

  /**
   * 회사 1개의 원자료 → 연도·기간별 값.
   * raw: { fs, annual: {Y: list}, quarter: {Y: list}, qcode, tsk: {Y: list}, annualYears:[A, A-2, ...] }
   */
  function buildCompany(raw) {
    var fy = {}, cum = {}, bs = null, years = [];
    Object.keys(raw.annual || {}).map(Number).sort(function (a, b) { return b - a; }).forEach(function (Y) {   // 최근 보고서 값 우선(재작성 반영)
      var list = raw.annual[Y]; if (!list || !list.length) return;
      [['cur', Y], ['prev', Y - 1], ['prev2', Y - 2]].forEach(function (p) {
        var v = periodValues(list, 'annual', p[0]);
        if (!Object.keys(v).some(function (k) { return v[k] !== null && VAL_ONLY_KEYS.indexOf(k) < 0; })) return;
        if (!fy[p[1]]) { fy[p[1]] = v; return; }
        Object.keys(v).forEach(function (k) { if (fy[p[1]][k] === null && v[k] !== null) fy[p[1]][k] = v[k]; });   // 빈 칸만 오래된 보고서로 채움
      });
    });
    Object.keys(raw.quarter || {}).map(Number).sort(function (a, b) { return b - a; }).forEach(function (Y) {
      var list = raw.quarter[Y]; if (!list || !list.length) return;
      if (!cum[Y]) cum[Y] = periodValues(list, 'quarter', 'cur');
      if (!cum[Y - 1]) cum[Y - 1] = periodValues(list, 'quarter', 'prev');
      if (bs === null) { var c = periodValues(list, 'quarter', 'cur'); bs = { eq_parent: c.eq_parent, eq: c.eq, cash: c.cash, debt: c.debt, assets: c.assets, sti: c.sti, year: Y }; }
    });
    var tsk = {};
    Object.keys(raw.tsk || {}).forEach(function (Y) { tsk[Y] = cancelRatio(raw.tsk[Y]); });
    years = Object.keys(fy).map(Number).sort();
    return { fs: raw.fs, fy: fy, cum: cum, bs: bs, tsk: tsk, years: years, qcode: raw.qcode || '' };
  }

  function sub(a, b) { return a === null || b === null || a === undefined || b === undefined ? null : a - b; }
  function add(a, b) { return a === null || b === null || a === undefined || b === undefined ? null : a + b; }

  /** TTM = 사업연도 + 올해 누적 − 작년 같은 기간 누적. 분기보고서가 없으면 사업연도 값 */
  function ttm(c, A, key, shift) {
    shift = shift || 0;
    var Y = A - shift;
    var f = c.fy[Y] && c.fy[Y][key];
    if (f === null || f === undefined) return null;
    if (!c.qcode) return f;
    var now = c.cum[Y + 1] && c.cum[Y + 1][key], before = c.cum[Y] && c.cum[Y][key];
    return add(f, sub(now, before));
  }

  function lowPct(hist, cur) {
    var v = hist.filter(function (x) { return x !== null && isFinite(x) && x > 0; });
    if (v.length < 5 || cur === null || !(cur > 0)) return null;
    var below = v.filter(function (x) { return x < cur; }).length;
    return below / v.length;
  }

  /**
   * 지표 계산. c: buildCompany 결과, A: 최근 사업연도, opt: {mcapNow, yearend: {Y: mcap}, fin: bool}
   */
  function metrics(c, A, opt) {
    var cons = c.fs === 'CFS';
    var niKey = cons ? 'ni_parent' : 'ni', eqKey = cons ? 'eq_parent' : 'eq';
    var m = { A: A, fs: c.fs };
    var fyv = function (Y, k) { return c.fy[Y] ? c.fy[Y][k] : null; };
    m.ni = [A, A - 1, A - 2].map(function (Y) { return fyv(Y, niKey); });
    m.rev_ttm = ttm(c, A, 'rev'); m.rev_ttm1 = ttm(c, A, 'rev', 1); m.rev_ttm2 = ttm(c, A, 'rev', 2);
    m.ni_ttm = ttm(c, A, niKey); m.oi_ttm = ttm(c, A, 'oi');
    var da = ttm(c, A, 'da');
    m.da_ttm = da;
    var bs = c.bs || { eq_parent: fyv(A, 'eq_parent'), eq: fyv(A, 'eq'), cash: fyv(A, 'cash'), debt: fyv(A, 'debt'), assets: fyv(A, 'assets') };
    m.eq_now = bs[eqKey]; m.cash_now = bs.cash; m.debt_now = bs.debt;
    m.roe = (m.ni_ttm !== null && m.eq_now > 0) ? m.ni_ttm / m.eq_now : null;
    // v0.8.9i: ROA(총자산 없으면 N/A — 자산총계는 다음 재수집부터 들어옴), 비지배지분(연결 EV용 = 자본총계 − 지배지분)
    m.assets_now = (bs.assets !== undefined && bs.assets !== null) ? bs.assets : null;
    m.roa = (m.ni_ttm !== null && m.assets_now > 0) ? m.ni_ttm / m.assets_now : null;
    m.nci = (cons && bs.eq !== null && bs.eq !== undefined && bs.eq_parent !== null && bs.eq_parent !== undefined) ? Math.max(0, bs.eq - bs.eq_parent) : 0;
    // 누적 영업현금흐름 vs 누적 순이익(연결 전체 순이익과 비교: 같은 범위끼리, 해석)
    var cf = 0, ni = 0, n = 0;
    for (var Y = A; Y > A - 5; Y--) {
      var a = fyv(Y, 'cfo'), b = fyv(Y, 'ni'); if (b === null) b = fyv(Y, niKey);
      if (a === null || b === null) break;
      cf += a; ni += b; n++;
    }
    m.cfo_years = n; m.cfo_sum = n ? cf : null; m.ni_sum = n ? ni : null;
    m.netdebt = sub(m.debt_now, m.cash_now);
    m.ebitda = add(m.oi_ttm, da);
    m.rev3 = [fyv(A, 'rev'), fyv(A - 3, 'rev')];
    // 밸류
    m.per_now = (opt.mcapNow > 0 && m.ni_ttm > 0) ? opt.mcapNow / m.ni_ttm : null;
    m.pbr_now = (opt.mcapNow > 0 && m.eq_now > 0) ? opt.mcapNow / m.eq_now : null;
    // v0.8.9i: EV/EBIT = (시총 + 순차입금 + 비지배지분) ÷ 최근 4분기 영업이익(엉드루 R010·R013, 연결 EV) · 체감 PER = 시총 ÷ 최근 사업연도 배당 총액(R010)
    m.ev_ebit = (opt.mcapNow > 0 && m.oi_ttm > 0 && m.netdebt !== null) ? (opt.mcapNow + m.netdebt + (m.nci || 0)) / m.oi_ttm : null;
    var div0 = fyv(A, 'div');
    m.div_per = (opt.mcapNow > 0 && div0 > 0) ? opt.mcapNow / div0 : null;
    var perH = [], pbrH = [];
    Object.keys(opt.yearend || {}).forEach(function (y) {
      var mc = opt.yearend[y]; if (!(mc > 0)) return;
      var nI = fyv(Number(y), niKey), eQ = fyv(Number(y), eqKey);
      perH.push(nI > 0 ? mc / nI : null); pbrH.push(eQ > 0 ? mc / eQ : null);
    });
    m.per_hist_n = perH.filter(function (x) { return x !== null; }).length;
    m.pbr_hist_n = pbrH.filter(function (x) { return x !== null; }).length;
    m.per_pct = lowPct(perH, m.per_now); m.pbr_pct = lowPct(pbrH, m.pbr_now);
    // 주주환원(최근 사업연도, 한국은 자사주 중 소각 비율만큼만)
    m.ret = [A, A - 1, A - 2].map(function (Y) {
      var d = fyv(Y, 'div'), bb = fyv(Y, 'bb'), r = c.tsk[Y];
      if (d === null) return { total: null, divOnly: null };
      if (bb === null || bb === 0) return { total: d, divOnly: d, known: true };
      if (r === null || r === undefined) return { total: null, divOnly: d, known: false };
      return { total: d + bb * r, divOnly: d, known: true };
    });
    return m;
  }

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function median(a) {
    if (!a || !a.length) return null;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var mid = Math.floor(b.length / 2);
    return b.length % 2 ? b[mid] : (b[mid - 1] + b[mid]) / 2;
  }
  /** 한국 표준산업분류 앞 2자리 → 8개 산업 대분류(P2·V1·V2 폴백용) */
  function majorSectorKR(sec2) {
    var c = String(sec2 || '').slice(0, 2);
    if (/^(26|27|58|61|62|63)$/.test(c)) return '반도체·IT';
    if (/^(21|86)$/.test(c)) return '바이오·헬스케어';
    if (/^(28|29|30|31)$/.test(c)) return '자동차·기계';
    if (/^(10|11|12|13|14|15|32|45|46|47|55|56)$/.test(c)) return '소비재·유통';
    if (/^(19|20|22|23|24|25|35|36|38)$/.test(c)) return '에너지·화학·소재';
    if (/^(41|42|49|50|51|52|68)$/.test(c)) return '건설·운송·인프라';
    if (/^(64|65|66)$/.test(c)) return '금융';
    return '서비스·기타';
  }

  /** 조건 판정(기존 0/1/N/A 병행 보존 + v0.7.1 P3 보완) */
  function judgeGeneral(m, ctx) {
    var J = {};
    J.P1 = m.ni.some(function (x) { return x === null; }) ? 'N/A' : (m.ni.every(function (x) { return x > 0; }) ? 1 : 0);
    J.P2 = (m.roe === null || ctx.sectorRoe === null || ctx.sectorRoe === undefined) ? 'N/A' : (m.roe >= ctx.sectorRoe ? 1 : 0);
    J.Q1 = m.cfo_years >= 3 ? (m.cfo_sum >= m.ni_sum ? 1 : 0) : 'N/A';
    var maxND = ctx.ndMax || 3;
    if (m.netdebt === null || m.oi_ttm === null) J.Q2 = 'N/A';
    else if (m.netdebt <= 0 && m.oi_ttm > 0) J.Q2 = 1;                        // 순현금 + 영업이익 흑자
    else if (m.netdebt > 0 && m.oi_ttm <= 0) J.Q2 = 0;                        // v0.7.1 P3: 빚이 있는데 영업적자 → 0점
    else if (m.ebitda !== null) J.Q2 = (m.ebitda > 0 && m.netdebt / m.ebitda <= maxND) ? 1 : 0;
    else if (m.oi_ttm > 0 && m.netdebt / m.oi_ttm <= maxND) J.Q2 = 1;
    else J.Q2 = 'N/A';
    J.G1 = (m.rev3[0] === null || m.rev3[1] === null || !(m.rev3[1] > 0)) ? 'N/A' : (m.rev3[0] > m.rev3[1] ? 1 : 0);
    if (m.rev_ttm === null || !(m.rev_ttm1 > 0) || !(m.rev_ttm2 > 0)) J.G2 = 'N/A';
    else {
      var gNow = m.rev_ttm / m.rev_ttm1 - 1, gPrev = m.rev_ttm1 / m.rev_ttm2 - 1;
      var cagr3 = (m.rev3[0] > 0 && m.rev3[1] > 0) ? Math.pow(m.rev3[0] / m.rev3[1], 1 / 3) - 1 : null;
      // v0.7.1 P3: 최근 4분기 성장률 > 0 필수 (역성장 축소 제외) + 가속 또는 3년 CAGR ≥ 10%
      J.G2 = (gNow > 0 && (gNow > gPrev || (cagr3 !== null && cagr3 >= 0.10))) ? 1 : 0;
    }
    var vp = ctx.valuePct === undefined ? 0.3 : ctx.valuePct;
    J.V1 = judgeValue(m.per_pct, m.per_now, ctx.sectorPerMed, vp);
    J.V2 = judgeValue(m.pbr_pct, m.pbr_now, ctx.sectorPbrMed, vp);
    var smin = ctx.shrMin === undefined ? 0.4 : ctx.shrMin, r0 = m.ret[0], ni0 = m.ni[0];
    if (r0.divOnly === null) J.S1 = 'N/A';
    else if (!(ni0 > 0)) J.S1 = (r0.divOnly === 0 && (!r0.known || r0.total === 0)) ? 0 : 'N/A';  // v0.7.1 P3: 적자+무환원 → 0점
    else if (r0.known) J.S1 = r0.total / ni0 >= smin ? 1 : 0;
    else J.S1 = r0.divOnly / ni0 >= smin ? 1 : 'N/A';
    var t = m.ret.map(function (x) { return x.known ? x.total : null; });
    if (t.some(function (x) { return x === null; })) J.S2 = 'N/A';
    else J.S2 = (t[2] > 0 && t[1] >= t[2] && t[0] >= t[1]) ? 1 : 0;
    return J;
  }

  /**
   * v0.8.9i 저평가 판정: 자기 과거 백분위와 업종 중앙값을 둘 다 볼 수 있으면 둘 다 통과해야 1점
   * (엉드루 R015 산업 내 비교 + 프로젝트 B12 "업종 대비 낮아도 자기 과거 상단이면 저평가 유보"의 양방향 적용).
   * 하나만 있으면 그것으로 판정(업종만 있으면 v0.7.1 P3의 중앙값 15% 할인 보조 기준).
   */
  function judgeValue(pct, now, med, vp) {
    var hasSelf = pct !== null && pct !== undefined, hasSec = now !== null && now > 0 && med > 0;
    if (hasSelf && hasSec) return (pct <= vp && now <= med) ? 1 : 0;
    if (hasSelf) return pct <= vp ? 1 : 0;
    if (hasSec) return now <= med * 0.85 ? 1 : 0;
    return 'N/A';
  }
  /** v0.8.9i 저평가 연속 점수: 자기 과거 점수와 업종 점수 중 낮은 쪽(둘 다 싸야 높음). 하나만 있으면 그 점수. */
  function scoreValue(pct, now, med, valFull, valZero) {
    var span = Math.max(0.05, valZero - valFull);
    var self = (pct !== null && pct !== undefined) ? clamp((valZero - pct) / span, 0, 1) : null;
    var sec = (now !== null && now > 0 && med > 0) ? clamp((1.2 - now / med) / 0.4, 0, 1) : null;
    if (self !== null && sec !== null) return Math.min(self, sec);
    if (self !== null) return self;
    if (sec !== null) return sec;
    return 'N/A';
  }
  /**
   * v0.8.9i 점검 배지(점수에는 넣지 않음 · 기준은 해석):
   * 영업외이익 = 최근 4분기 순이익 > 영업이익(엉드루 R012 일회성·영업외 손익 점검) /
   * 이익정점의심 = PER은 자기 과거 하위 30% 이내인데 PBR은 상위 30% 이내(R009 사이클 '싼 PER' 함정) /
   * 레버리지ROE = ROE는 업종 기준 이상인데 ROA는 업종 중앙값 미만(R011 듀퐁).
   */
  function flagsOf(m, ctx, fin) {
    var f = [], vp = ctx.valuePct === undefined ? 0.3 : ctx.valuePct;
    if (!fin && m.ni_ttm > 0 && m.oi_ttm !== null && m.ni_ttm > m.oi_ttm) f.push('영업외이익');
    if (m.per_pct !== null && m.pbr_pct !== null && m.per_pct <= vp && m.pbr_pct >= 1 - vp) f.push('이익정점의심');
    if (!fin && m.roe !== null && ctx.sectorRoe !== null && ctx.sectorRoe !== undefined && m.roe >= ctx.sectorRoe &&
        m.roa !== null && m.roa !== undefined && ctx.sectorRoa !== null && ctx.sectorRoa !== undefined && m.roa < ctx.sectorRoa) f.push('레버리지ROE');
    return f;
  }

  function judgeFinancial(m, ctx) {
    var g = judgeGeneral(m, ctx);
    return { F1: g.P1, F2: g.P2, F3: g.V2, F4: g.S1 };
  }

  /** v0.7.1 P4: 각 조건 연속 점수화(0.0 ~ 1.0점, 모르면 'N/A'). 구간 경계값은 ctx(settings)에서 주입(추정 기준). */
  function scoreContinuous(m, ctx) {
    var S = {};
    var g1Max = ctx.g1CagrMax || 0.10;
    var q2Full = ctx.q2Full !== undefined ? ctx.q2Full : 1;
    var q2Max = ctx.q2Max || 5;
    var valFull = ctx.valuePct !== undefined ? ctx.valuePct : 0.3;
    var valZero = ctx.valZero !== undefined ? ctx.valZero : 0.8;
    var shrFull = ctx.shrMin !== undefined ? ctx.shrMin : 0.4;

    // P1: 3년 중 흑자 연도 수 ÷ 3
    if (m.ni.some(function (x) { return x === null; })) S.P1 = 'N/A';
    else S.P1 = m.ni.filter(function (x) { return x > 0; }).length / m.ni.length;

    // P2: ROE ÷ 섹터 평균 ROE (0~1)
    if (m.roe === null || ctx.sectorRoe === null || ctx.sectorRoe === undefined) S.P2 = 'N/A';
    else if (m.roe <= 0) S.P2 = 0;
    else if (ctx.sectorRoe <= 0) S.P2 = 1;
    else S.P2 = clamp(m.roe / ctx.sectorRoe, 0, 1);

    // Q1: 누적 영업현금흐름 ÷ 누적 순이익 (0~1)
    if (m.cfo_years < 3 || m.cfo_sum === null || m.ni_sum === null) S.Q1 = 'N/A';
    else if (m.ni_sum <= 0) S.Q1 = m.cfo_sum > 0 ? 0.5 : 0;
    else S.Q1 = clamp(m.cfo_sum / m.ni_sum, 0, 1);

    // Q2: 순차입금 ÷ EBITDA (순현금·1배 이하 1.0 → 5배 이상 0.0, 빚+영업적자 0.0)
    if (m.netdebt === null || m.oi_ttm === null) S.Q2 = 'N/A';
    else if (m.netdebt <= 0 && m.oi_ttm > 0) S.Q2 = 1;
    else if (m.netdebt > 0 && m.oi_ttm <= 0) S.Q2 = 0;
    else {
      var denom = m.ebitda !== null ? m.ebitda : (m.oi_ttm > 0 && m.netdebt / m.oi_ttm <= (ctx.ndMax || 3) ? m.oi_ttm : null);
      if (denom === null) S.Q2 = 'N/A';
      else if (denom <= 0) S.Q2 = 0;
      else {
        var ratio = m.netdebt / denom;
        S.Q2 = ratio <= q2Full ? 1 : clamp((q2Max - ratio) / Math.max(0.1, q2Max - q2Full), 0, 1);
      }
    }

    // G1: 3년 매출 연평균 성장률(CAGR) ÷ 10%
    if (m.rev3[0] === null || m.rev3[1] === null || !(m.rev3[1] > 0) || !(m.rev3[0] > 0)) S.G1 = 'N/A';
    else S.G1 = clamp((Math.pow(m.rev3[0] / m.rev3[1], 1 / 3) - 1) / g1Max, 0, 1);

    // G2: 최근 4분기 성장 모멘텀 (양수 성장 기본 0.5 + 가속폭 최대 0.5)
    if (m.rev_ttm === null || !(m.rev_ttm1 > 0) || !(m.rev_ttm2 > 0)) S.G2 = 'N/A';
    else {
      var gNow = m.rev_ttm / m.rev_ttm1 - 1, gPrev = m.rev_ttm1 / m.rev_ttm2 - 1;
      if (gNow <= 0) S.G2 = 0;
      else S.G2 = clamp(0.5 + (gNow > gPrev ? Math.min(0.5, (gNow - gPrev) / 0.10 * 0.5) : 0), 0, 1);
    }

    // V1·V2(v0.8.9i): 자기 과거 백분위(하위 30% 1.0 → 80% 이상 0.0)와 업종 중앙값 대비(0.8배 이하 1.0 → 1.2배 이상 0.0) 중 낮은 쪽
    S.V1 = scoreValue(m.per_pct, m.per_now, ctx.sectorPerMed, valFull, valZero);
    S.V2 = scoreValue(m.pbr_pct, m.pbr_now, ctx.sectorPbrMed, valFull, valZero);

    // S1: 주주환원율 ÷ 40%
    var r0 = m.ret[0], ni0 = m.ni[0];
    if (r0.divOnly === null) S.S1 = 'N/A';
    else if (!(ni0 > 0)) S.S1 = (r0.divOnly === 0 && (!r0.known || r0.total === 0)) ? 0 : 'N/A';
    else if (r0.known) S.S1 = clamp((r0.total / ni0) / shrFull, 0, 1);
    else S.S1 = r0.divOnly / ni0 >= shrFull ? 1 : 'N/A';

    // S2: 3년 중 전년 대비 유지·증가 구간 수 ÷ 2
    var t = m.ret.map(function (x) { return x.known ? x.total : null; });
    if (t.some(function (x) { return x === null; })) S.S2 = 'N/A';
    else if (!(t[2] > 0)) S.S2 = (t[0] > 0 && t[0] >= t[1]) ? 0.5 : 0;
    else S.S2 = ((t[1] >= t[2] ? 1 : 0) + (t[0] >= t[1] ? 1 : 0)) / 2;

    return S;
  }

  function scoreFinancialContinuous(m, ctx) {
    var g = scoreContinuous(m, ctx);
    return { F1: g.P1, F2: g.P2, F3: g.V2, F4: g.S1 };
  }

  var CATS = {
    general: [['수익성', ['P1', 'P2']], ['이익의 질·재무', ['Q1', 'Q2']], ['성장성', ['G1', 'G2']], ['저평가', ['V1', 'V2']], ['주주환원', ['S1', 'S2']]],
    financial: [['수익성', ['F1', 'F2']], ['저평가', ['F3']], ['주주환원', ['F4']]]
  };

  /** v0.7.1 P4: 연속 점수 합계(일반 10.0점 만점·분류별 2.0점, 금융 4.0점 만점). 판정 부족 기준 완화(대안 3: judged≥7 & 빈 분류≤1). */
  function total(S, type, cfg) {
    var cats = CATS[type], subs = [], judged = 0, emptyCats = 0, sum = 0;
    cats.forEach(function (c) {
      var vals = c[1].map(function (k) { return S[k]; }).filter(function (v) { return typeof v === 'number' && isFinite(v); });
      judged += vals.length;
      if (!vals.length) { emptyCats++; subs.push(null); return; }
      var catSum = vals.reduce(function (a, b) { return a + b; }, 0);
      sum += catSum;
      subs.push(Math.round(catSum * 10) / 10);
    });
    var need = type === 'general' ? ((cfg && cfg.minJudged) || 7) : 3;
    var maxEmpty = type === 'general' ? ((cfg && cfg.maxEmptyCats !== undefined) ? cfg.maxEmptyCats : 1) : 0;
    var ok = (judged >= need) && (emptyCats <= maxEmpty);
    return { subs: subs, judged: judged, emptyCats: emptyCats, eligible: ok, total: judged > 0 ? Math.round(sum * 10) / 10 : null };
  }

  /**
   * v0.7.4 모르는 조건 채우기. S: 조건별 연속 점수, peer(k): 그 조건의 동종 중앙값(없으면 null).
   * 돌려줌: { S: 채운 점수, filled: 채운 조건 목록 }. 판정 가능 수(judged)·순위 자격은 원래 S로 정한다.
   */
  function fillNA(S, peer) {
    var out = {}, filled = [];
    Object.keys(S).forEach(function (k) {
      var v = S[k];
      if (typeof v === 'number' && isFinite(v)) { out[k] = v; return; }
      var p = peer(k);
      if (typeof p === 'number' && isFinite(p)) { out[k] = p; filled.push(k); } else out[k] = v;
    });
    return { S: out, filled: filled };
  }

  /** 금융업 여부(한국): 표준산업분류 64·65·66 중 649(기타 금융·지주회사)는 금융 키워드가 있을 때만 금융업으로 분류(v0.7.2 비금융 지주 오분류 수정) */
  function isFinancialKR(induty, name, holdKeywords) {
    var s = String(induty || ''), nm = String(name || '');
    if (!/^(64|65|66)/.test(s)) return false;
    if (s === '649' || /^64992/.test(s)) {            // v0.7.3: 세 자리 649(세분류 없음)·지주회사 64992만 이름으로 판정
      var finKw = (holdKeywords || []).concat(['카드', '캐피탈', '벤처투자', '인베스트', '자산운용', '저축은행', '신용정보', '리스', '파이낸셜']);
      return finKw.some(function (k) { return k && nm.indexOf(k) >= 0; });
    }
    return true;
  }

  /** 유니버스 행 거르기(한국): {code,name,mkt} → 제외 사유('' = 포함) */
  function excludeReasonKR(it) {
    var code = String(it.code), name = String(it.name || '');
    if (it.mkt !== 'KOSPI' && it.mkt !== 'KOSDAQ') return '시장 ' + (it.mkt || '?');
    if (code.length !== 6 || code.charAt(5) !== '0') return '우선주·종류주';
    if (/스팩|SPAC|기업인수목적/i.test(name)) return '스팩';
    if (/리츠|REIT/i.test(name)) return '리츠';
    return '';
  }
  function baseCode(code) { var s = String(code); return s.length === 6 ? s.slice(0, 5) + '0' : s; }

  /** corpCode.xml 문자열 → {종목코드: 고유번호} (상장사만) */
  function parseCorpXml(xml) {
    var out = {}, re = /<list>([\s\S]*?)<\/list>/g, m;
    while ((m = re.exec(xml))) {
      var b = m[1];
      var sc = (b.match(/<stock_code>\s*([0-9A-Z]{6})\s*<\/stock_code>/) || [])[1];
      var cc = (b.match(/<corp_code>\s*(\d{8})\s*<\/corp_code>/) || [])[1];
      if (sc && cc) out[sc] = cc;
    }
    return out;
  }

  function mean(a) { return a.length ? a.reduce(function (s, v) { return s + v; }, 0) / a.length : null; }

  /**
   * v0.8.9j: 자동 가격밴드(B7) 재료 — buildCompany 결과 c를 한·미 공통 모양으로 정리한다(금액은 원 단위 그대로, 모르면 null).
   * 미국 sec_scores.py val_inputs()와 같은 키를 쓴다.
   */
  function valInputs(c, A) {
    var cons = c.fs === 'CFS';
    var fyv = function (Y, k) { var v = c.fy[Y] ? c.fy[Y][k] : null; return v === undefined ? null : v; };
    var bs = c.bs || { eq_parent: fyv(A, 'eq_parent'), eq: fyv(A, 'eq'), cash: fyv(A, 'cash'), debt: fyv(A, 'debt'), sti: fyv(A, 'sti') };
    var capex = ttm(c, A, 'capex'), intang = ttm(c, A, 'intang');
    var yrs5 = [A, A - 1, A - 2, A - 3, A - 4], yrs3 = [A, A - 1, A - 2];
    var nci = null;
    if (cons && bs.eq !== null && bs.eq !== undefined && bs.eq_parent !== null && bs.eq_parent !== undefined) nci = Math.max(0, bs.eq - bs.eq_parent);
    else if (!cons) nci = 0;
    return {
      v: 1, cur: 'KRW', fs: c.fs,
      rev_ttm: ttm(c, A, 'rev'), oi_ttm: ttm(c, A, 'oi'), da_ttm: ttm(c, A, 'da'),
      capex_ttm: capex === null ? null : capex + (intang || 0),
      int_ttm: ttm(c, A, 'intpaid'),
      rev_a: yrs5.map(function (Y) { return fyv(Y, 'rev'); }), oi_a: yrs5.map(function (Y) { return fyv(Y, 'oi'); }),
      tax_a: yrs3.map(function (Y) { return fyv(Y, 'tax'); }), pretax_a: yrs3.map(function (Y) { return fyv(Y, 'pretax'); }),
      years: yrs5,
      cash: bs.cash === undefined ? null : bs.cash, sti: bs.sti === undefined ? null : bs.sti,
      debt: bs.debt === undefined ? null : bs.debt, nci: nci
    };
  }

  return {
    valInputs: valInputs,
    num: num, normName: normName, pick: pick, ITEMS: ITEMS, periodValues: periodValues, cancelRatio: cancelRatio,
    buildCompany: buildCompany, ttm: ttm, lowPct: lowPct, metrics: metrics, judgeGeneral: judgeGeneral,
    judgeFinancial: judgeFinancial, scoreContinuous: scoreContinuous, judgeValue: judgeValue, scoreValue: scoreValue, flagsOf: flagsOf, scoreFinancialContinuous: scoreFinancialContinuous, majorSectorKR: majorSectorKR, median: median, total: total, fillNA: fillNA, CATS: CATS, isFinancialKR: isFinancialKR,
    excludeReasonKR: excludeReasonKR, baseCode: baseCode, parseCorpXml: parseCorpXml, mean: mean, debtRows: debtRows
  };
})();

// ============================================================
// 2. 키 저장·연결 점검(T1·T2)
// ============================================================

function saveDartKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('OpenDART 인증키', 'opendart.fss.or.kr → 인증키 신청/관리 → 오픈API 이용현황의 "API Key"(40자)를 붙여 넣으세요.\n키는 시트가 아니라 이 스크립트의 비공개 속성에 저장돼요.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = String(r.getResponseText() || '').replace(/\s/g, '');
  if (!key) return;
  props_().setProperty('DART_KEY', key);
  ui.alert('저장했어요. (길이 ' + key.length + '자, 앞 ' + key.slice(0, 4) + ' … 뒤 ' + key.slice(-4) + ')\n보통 40자예요. 이어서 "재무 연결 점검"을 눌러 주세요.');
}

function saveSecEmail() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('SEC 연락 이메일(선택)', 'SEC(미국 공시 사이트)는 자동 요청에 연락처를 요구해요. 연결 점검 1회에만 써요.\n비워 두면 미국 점검을 건너뜁니다.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var e = String(r.getResponseText() || '').trim();
  if (e) props_().setProperty('SEC_EMAIL', e); else props_().deleteProperty('SEC_EMAIL');
  ui.alert(e ? '저장했어요.' : '지웠어요.');
}

function dartKey_() {
  var k = props_().getProperty('DART_KEY');
  if (!k) throw new Error('OpenDART 인증키가 없습니다 — 메뉴 "⑦ DART 인증키 저장"을 먼저 하세요.');
  return k;
}
function dartUrl_(api, params) {
  var q = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  return FUND.DART + api + '?crtfc_key=' + encodeURIComponent(dartKey_()) + (q ? '&' + q : '');
}
var DART_STATUS = {
  '010': '등록되지 않은 키', '011': '사용할 수 없는 키', '012': '접근할 수 없는 IP', '013': '조회된 데이터 없음',
  '014': '파일이 없음', '020': '요청 제한 초과(하루 20,000건)', '021': '조회 가능한 회사 개수 초과', '100': '필드 값 오류',
  '101': '부적절한 접근', '800': '시스템 점검 중', '900': '정의되지 않은 오류', '901': '개인정보 보유기간 만료로 사용 불가 키'
};
/** DART JSON 응답 해석: {status, message, list} */
function dartParse_(resp) {
  var code = resp.getResponseCode();
  if (code !== 200) return { status: 'HTTP' + code, message: 'HTTP ' + code, list: [] };
  var j;
  try { j = JSON.parse(resp.getContentText()); } catch (e) { return { status: 'BAD', message: 'JSON 아님: ' + resp.getContentText().slice(0, 120), list: [] }; }
  return { status: String(j.status || ''), message: j.message || DART_STATUS[j.status] || '', list: j.list || [], raw: j };
}
var DART_FATAL = ['010', '011', '012', '020', '101', '800', '901'];

/** T1(DART)·T2(SEC) 연결 점검: 호출 몇 번으로 응답 구조를 확인해 settings에 남긴다. */
function checkFundConnections() {
  var res = runJob_('checkFund', function () {
    var out = [];
    // T1: DART
    try {
      var urls = [
        dartUrl_('company.json', { corp_code: FUND.REF_CORP }),
        dartUrl_('fnlttSinglAcntAll.json', { corp_code: FUND.REF_CORP, bsns_year: String(Number(todayLocal_('KR').slice(0, 4)) - 1), reprt_code: '11011', fs_div: 'CFS' }),
        dartUrl_('tesstkAcqsDspsSttus.json', { corp_code: FUND.REF_CORP, bsns_year: String(Number(todayLocal_('KR').slice(0, 4)) - 1), reprt_code: '11011' })
      ];
      var rs = UrlFetchApp.fetchAll(urls.map(function (u) { return { url: u, muteHttpExceptions: true }; })).map(dartParse_);
      var co = rs[0].raw || {}, fin = rs[1], ts = rs[2];
      var line = 'DART 회사개황 ' + rs[0].status + '(' + (co.corp_name || '-') + ', 업종 ' + (co.induty_code || '-') + ') / 재무제표 ' + fin.status + ' ' + fin.list.length + '줄';
      if (fin.list.length) {
        var b = FLib.buildCompany({ fs: 'CFS', annual: (function () { var o = {}; o[Number(todayLocal_('KR').slice(0, 4)) - 1] = fin.list; return o; })() });
        var Y = b.years[b.years.length - 1], v = b.fy[Y] || {};
        line += ' (' + Y + ' 매출 ' + fmtJo_(v.rev) + ', 지배순이익 ' + fmtJo_(v.ni_parent) + ', 영업현금흐름 ' + fmtJo_(v.cfo) + ', 배당지급 ' + fmtJo_(v.div) + ', 자사주취득 ' + fmtJo_(v.bb) + ', 감가상각 ' + (v.da === null ? '본문에 없음' : fmtJo_(v.da)) + ')';
      }
      var mth = ts.list.slice(0, 3).map(function (r) { return [r.acqs_mth1, r.acqs_mth2, r.acqs_mth3].join('/'); }).join(' | ');
      line += ' / 자기주식 ' + ts.status + ' ' + ts.list.length + '줄, 소각비율 ' + fmtPct_(FLib.cancelRatio(ts.list)) + ' [' + mth + ']';
      var ok1 = rs[0].status === '000' && fin.status === '000';
      setSetting_('T1_RESULT', (ok1 ? 'PASS ' : 'FAIL ') + nowLocal_('KR', 'yyyy-MM-dd HH:mm') + ' | ' + line);
      out.push('■ 한국(DART): ' + (ok1 ? '성공' : '실패') + '\n' + line + (ok1 ? '' : '\n  → ' + (DART_STATUS[rs[0].status] || rs[0].message)));
    } catch (e) { out.push('■ 한국(DART): 실패 — ' + (e.message || e)); setSetting_('T1_RESULT', 'FAIL ' + (e.message || e)); }
    // T2: SEC (연락 이메일이 있을 때만 1회)
    var email = props_().getProperty('SEC_EMAIL');
    if (!email) { out.push('■ 미국(SEC): 연락 이메일이 없어 건너뜀(선택 사항)'); }
    else {
      var r = UrlFetchApp.fetch('https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/dei/EntityCommonStockSharesOutstanding.json',
        { muteHttpExceptions: true, headers: { 'User-Agent': 'StockWatch personal ' + email, 'From': email } });
      var c = r.getResponseCode(), okj = false;
      if (c === 200) { try { okj = !!JSON.parse(r.getContentText()).units; } catch (e) { okj = false; } }
      var l2 = (c === 200 && okj ? 'PASS ' : 'FAIL ') + nowLocal_('KR', 'yyyy-MM-dd HH:mm') + ' | HTTP ' + c + (c === 200 ? '' : ' ' + r.getContentText().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 120));
      setSetting_('T2_RESULT', l2);
      out.push('■ 미국(SEC): ' + (c === 200 && okj ? '성공 — 미국 재무 수집을 만들 수 있어요' : '차단됨 — 예상한 결과예요(구글 서버 요청을 SEC가 막음)') + '\n' + l2);
    }
    return out.join('\n\n');
  });
  SpreadsheetApp.getUi().alert('재무 연결 점검\n\n' + res + '\n\n(이 화면을 캡처해 Claude에게 보여 주셔도 돼요. 키는 화면에 나오지 않아요.)');
}

function fmtJo_(v) { return v === null || v === undefined ? 'N/A' : (Math.round(v / 1e10) / 100) + '조'; }
function fmtPct_(v) { return v === null || v === undefined ? 'N/A' : Math.round(v * 1000) / 10 + '%'; }

// ============================================================
// 3. 진행 상태·이어서 실행
// ============================================================

function fundState_() { var s = props_().getProperty(FUND.STATE_KEY); return s ? JSON.parse(s) : null; }
function saveFundState_(st) { props_().setProperty(FUND.STATE_KEY, JSON.stringify(st)); }
function clearContinue_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === FUND.HANDLER) ScriptApp.deleteTrigger(t); });
}
function scheduleContinue_(ms) {
  clearContinue_();
  ScriptApp.newTrigger(FUND.HANDLER).timeBased().after(ms).create();
}

/** 메뉴: 한국 재무 수집·점수 시작(처음부터). 끝날 때까지 스스로 이어서 실행한다. */
/** 메뉴 ⑨: 화면 알림을 띄우는 시작 버튼. */
function startFundKR() {
  startFundKR_(false);
  SpreadsheetApp.getUi().alert('한국 재무 수집을 예약했어요. 10초쯤 뒤에 시작해요.\n\n화면을 닫아도 돼요. 4분 30초씩 끊어서 스스로 이어 가고, 다 끝나면 메일로 알려 드려요(보통 1시간 안팎 · 추정).\n진행 상황은 메뉴 "진행 상황 보기"나 run_log 탭에서 볼 수 있어요.');
}

/** v0.8.9: 화면 없이 시작(트리거·자동 실행용). getUi()는 트리거에서 오류가 나므로 여기서 부르지 않는다. */
function startFundKR_(auto) {
  dartKey_();
  if (!props_().getProperty('DATA_GO_KR_KEY')) throw new Error('공공데이터포털 키가 없습니다(1차 범위·연말 시가총액에 필요).');
  saveFundState_({ market: 'KR', stage: 'universe', idx: 0, started: nowLocal_('KR', 'yyyy-MM-dd HH:mm'), runs: 0, calls: 0, errors: [], auto: !!auto });
  scheduleContinue_(10 * 1000);
  log_('fund', 'OK', '한국 재무 수집 예약(10초 뒤 시작)' + (auto ? ' · 분기 자동' : ''));
}

/** 일회성 트리거가 부르는 함수 */
function fundContinue() { fundStep_(); }

function stopFund() {
  clearContinue_();
  var st = fundState_();
  if (st) { st.stage = 'stopped'; saveFundState_(st); }
  log_('fund', 'OK', '사용자가 수집을 멈춤');
  SpreadsheetApp.getUi().alert('멈췄어요. 다시 하려면 "⑨ 한국 재무 수집·점수 시작"을 누르세요(처음부터 다시 해요).');
}

function showFundStatus() {
  var st = fundState_();
  var lines = st ? ['단계: ' + ({ universe: '1차 범위 만들기', yearend: '연말 시가총액', collect: '재무 수집', score: '점수 계산', done: '완료', stopped: '멈춤', paused: '내일 이어서(호출 한도)' }[st.stage] || st.stage),
    '진행: ' + (st.stage === 'collect' ? st.idx + ' / ' + (st.total || '?') + '개 회사' : '-'),
    '시작: ' + st.started + ', 실행 ' + st.runs + '회, DART 호출 약 ' + st.calls + '건',
    '최근 보고서: ' + (st.annualYear ? st.annualYear + '년 사업보고서' + (st.qYear ? ' + ' + st.qYear + '년 ' + FUND.REPORT_NAMES[st.qcode] : '') : '-'),
    '오류: ' + (st.errors && st.errors.length ? st.errors.slice(-5).join(' / ') : '없음')] : ['아직 시작하지 않았어요.'];
  SpreadsheetApp.getUi().alert(lines.join('\n'));
}

/** 장 마감 판정·주간 메일 트리거와 겹치지 않을 시간대인가(겹치면 그쪽이 잠금에 막혀 건너뛸 수 있음) */
function fundQuietWindow_() {
  var kr = nowLocal_('KR', 'HHmm'), us = nowLocal_('US', 'HHmm'), mon = Utilities.formatDate(new Date(), APP.TZ.KR, 'u') === '1';
  return (kr >= '1555' && kr <= '1650') || (us >= '1620' && us <= '1710') || (mon && kr >= '0800' && kr <= '0840');
}

/** 한 번 실행분(시간 한도까지) */
function fundStep_() {
  if (fundQuietWindow_()) {
    scheduleContinue_(20 * 60 * 1000);
    log_('fund', 'SKIP', '장 마감 판정 시간대라 20분 뒤로 미룸');
    return '장 마감 판정 시간대 — 20분 뒤 이어서';
  }
  var out = runJob_('fund', function () {
    var st = fundState_();
    if (!st || st.stage === 'done' || st.stage === 'stopped') { clearContinue_(); return '진행 중인 수집 없음'; }
    var t0 = Date.now(), budget = getSetting_('FUND_RUN_SECONDS', 270) * 1000;
    var timeLeft = function () { return budget - (Date.now() - t0); };
    st.runs++;
    if (st.stage !== 'paused') scheduleContinue_(8 * 60 * 1000);   // 감시용: 이번 실행이 6분 한도로 끊겨도 8분 뒤 이어서
    var notes = [];
    try {
      if (st.stage === 'paused') { st.stage = st.resume || 'collect'; saveFundState_(st); }
      if (st.stage === 'universe') { notes.push(buildUniverseKR_(st)); st.stage = 'yearend'; st.yeTodo = null; saveFundState_(st); }
      if (st.stage === 'yearend') {
        notes.push(buildYearendKR_(st, timeLeft));
        if (!st.yeTodo.length) { st.stage = 'collect'; st.idx = 0; }
        saveFundState_(st);
      }
      if (st.stage === 'collect') {
        notes.push(collectKR_(st, timeLeft));
        saveFundState_(st);
      }
      if (st.stage === 'score') { notes.push(computeScoresKR_(st)); st.stage = 'done'; saveFundState_(st); }
    } catch (e) {
      var m = String(e && e.message || e);
      st.errors = (st.errors || []).concat([nowLocal_('KR', 'MM-dd HH:mm') + ' ' + m.slice(0, 120)]).slice(-20);
      if (/요청 제한 초과/.test(m)) {                       // 하루 한도: 내일 오전에 이어서
        st.resume = st.stage; st.stage = 'paused'; saveFundState_(st);
        clearContinue_();
        ScriptApp.newTrigger(FUND.HANDLER).timeBased().atHour(9).nearMinute(10).everyDays(1).inTimezone(APP.TZ.KR).create();
        return '하루 호출 한도 — 내일 오전 9시쯤 이어서: ' + m;
      }
      var fatal = /DART (등록되지 않은 키|사용할 수 없는 키|접근할 수 없는 IP|부적절한 접근|개인정보 보유기간)|인증키가 없습니다|키가 없습니다/.test(m);
      st.errCount = (st.errCount || 0) + 1;
      if (fatal || st.errCount >= 5) { st.resume = st.stage; st.stage = 'stopped'; clearContinue_(); }   // 키 문제나 5번 연속 실패면 멈춤
      saveFundState_(st);
      throw e;
    }
    st.errCount = 0; saveFundState_(st);
    if (st.stage === 'done') {
      clearContinue_();
      sendFundDoneMail_(st);
    } else if (st.stage !== 'paused') scheduleContinue_(60 * 1000);
    return notes.filter(String).join(' | ');
  });
  if (/건너뜀/.test(String(out))) scheduleContinue_(5 * 60 * 1000);   // 다른 작업과 겹치면 5분 뒤 다시
  return out;
}

// ============================================================
// 4. 한국: 1차 범위·연말 시가총액
// ============================================================

/** 금융위원회 시세: 특정 날짜 전 종목(쪽 나눔). 자료가 없는 날이면 [] */
function fscAllForDate_(ymd) {
  var key = Lib.normalizeKey(props_().getProperty('DATA_GO_KR_KEY'));
  var all = [], page = 1, total = null;
  do {
    var resp = fscFetch_(key, 'numOfRows=1000&pageNo=' + page + '&basDt=' + ymd).resp;
    if (resp.getResponseCode() !== 200) {
      var ex = Lib.explainPortalError(resp.getResponseCode(), resp.getContentText());
      throw new Error('금융위원회 API 거부(HTTP ' + ex.status + (ex.code ? ', 코드 ' + ex.code : '') + '): ' + ex.hint);
    }
    var j = JSON.parse(resp.getContentText());
    var body = j.response && j.response.body;
    total = body ? Number(body.totalCount || 0) : 0;
    all = all.concat(Lib.parseFscItems(j));
    page++;
  } while (all.length < total && page <= 6);
  return all;
}
/** 기준일부터 거꾸로 자료가 있는 첫 거래일을 찾는다. {date, items} */
function fscLatestOnOrBefore_(dateStr, maxBack) {
  for (var i = 0; i <= (maxBack || 10); i++) {
    var d = Lib.addDays(dateStr, -i), wd = new Date(d + 'T00:00:00Z').getUTCDay();
    if (wd === 0 || wd === 6) continue;
    var items = fscAllForDate_(d.replace(/-/g, ''));
    if (items.length) return { date: d, items: items };
  }
  return { date: '', items: [] };
}
/** 종목별 → 회사(기본 코드)별 종류주 합산 시가총액 */
function mcapByBase_(items) {
  var out = {};
  items.forEach(function (it) {
    var b = FLib.baseCode(it.srtnCd), v = Lib.toNum(it.mrktTotAmt);
    if (v === null) return;
    out[b] = (out[b] || 0) + v;
  });
  return out;
}

function buildUniverseKR_(st) {
  var today = todayLocal_('KR');
  var latest = fscLatestOnOrBefore_(Lib.addDays(today, -1), 10);
  if (!latest.items.length) throw new Error('금융위원회 시세에서 최근 거래일 자료를 못 찾았어요.');
  var yearAgo = fscLatestOnOrBefore_(Lib.addDays(latest.date, -365), 10);
  var listed1y = {}; yearAgo.items.forEach(function (it) { listed1y[String(it.srtnCd)] = true; });
  var mcAll = mcapByBase_(latest.items);
  // DART 고유번호
  var zip = UrlFetchApp.fetch(dartUrl_('corpCode.xml', {}), { muteHttpExceptions: true });
  if (zip.getResponseCode() !== 200) throw new Error('DART 고유번호 파일 받기 실패 HTTP ' + zip.getResponseCode());
  var blobs = Utilities.unzip(zip.getBlob().setContentType('application/zip'));
  var corp = FLib.parseCorpXml(blobs[0].getDataAsString('UTF-8'));
  var rows = [], N = getSetting_('UNIV_KR_N', 400);
  latest.items.forEach(function (it) {
    var code = String(it.srtnCd), r = { code: code, name: it.itmsNm, mkt: it.mrktCtg };
    var why = FLib.excludeReasonKR(r);
    if (!why && !corp[code]) why = 'DART 고유번호 없음';
    rows.push({ code: code, name: it.itmsNm, mkt: it.mrktCtg, mcap: Lib.toNum(it.mrktTotAmt), mcap_all: mcAll[FLib.baseCode(code)] || null, why: why, corp: corp[code] || '', l1y: !!listed1y[code] });
  });
  var keep = rows.filter(function (r) { return !r.why && r.mcap_all; }).sort(function (a, b) { return b.mcap_all - a.mcap_all; });
  var must = {}; targets_('KR').forEach(function (t) { must[t.code] = true; });
  var inScope = keep.slice(0, N), extra = keep.slice(N).filter(function (r) { return must[r.code]; });
  var exclTop = rows.filter(function (r) { return r.why && r.mcap_all && r.mcap_all >= (inScope.length ? inScope[inScope.length - 1].mcap_all : 0); });
  var out = [];
  inScope.concat(extra).forEach(function (r, i) {
    out.push(['KR', r.code, r.name, r.corp, r.mkt, r.mcap, r.mcap_all, i < inScope.length ? i + 1 : '범위 밖(관심·보유)', '', '', r.l1y ? 'Y' : 'N(상장 1년 미만 — 판정 불가)', latest.date]);
  });
  exclTop.forEach(function (r) { out.push(['KR', r.code, r.name, r.corp, r.mkt, r.mcap, r.mcap_all, '제외', 'Y', r.why, r.l1y ? 'Y' : 'N', latest.date]); });
  var sh = sheet_('universe');
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, APP.SHEETS.universe.length).clearContent();
  if (out.length) sh.getRange(2, 1, out.length, out[0].length).setValues(out);
  st.asOf = latest.date; st.total = inScope.length + extra.length;
  return '1차 범위 ' + inScope.length + '개(+관심·보유 ' + extra.length + ') · 상위권 제외 ' + exclTop.length + ' · 기준일 ' + latest.date;
}

/** 연말 시가총액(종류주 합산): 한 해씩 시트 열에 써서 시간이 모자라면 다음 실행에서 이어 간다. */
function buildYearendKR_(st, timeLeft) {
  var sh = sheet_('kr_yearend');
  var A = Number(String(st.asOf || todayLocal_('KR')).slice(0, 4)) - 1, cols = [];
  for (var y = A - 9; y <= A; y++) cols.push(y);
  if (!st.yeTodo) {                                    // 처음: 머리글 + 종목 코드 행
    var uni = readTable_('universe').filter(function (r) { return r.market === 'KR' && r.excluded !== 'Y'; });
    var need = {}; uni.forEach(function (r) { need[FLib.baseCode(Lib.normCode('KR', r.code))] = true; });
    var codes = Object.keys(need).sort();
    sh.clearContents();
    var head = ['code'].concat(cols.map(function (y) { return 'y' + y; }));
    sh.getRange(1, 1, Math.max(codes.length + 1, 2), 1).setNumberFormat('@');
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    if (codes.length) sh.getRange(2, 1, codes.length, 1).setValues(codes.map(function (c) { return [c]; }));
    st.yeTodo = cols.slice().reverse(); st.yeDates = [];
    saveFundState_(st);
  }
  var codesNow = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues().map(function (r) { return Lib.normCode('KR', r[0]); });
  var did = [];
  while (st.yeTodo.length && timeLeft() > 45000) {
    var Y = st.yeTodo[0];
    var f = fscLatestOnOrBefore_(Y + '-12-31', 8);
    var mc = mcapByBase_(f.items);
    var col = cols.indexOf(Y) + 2;
    if (codesNow.length && codesNow[0]) sh.getRange(2, col, codesNow.length, 1).setValues(codesNow.map(function (c) { return [mc[c] || '']; }));
    st.yeDates.push(Y + ':' + (f.date || '없음'));
    st.yeTodo.shift(); did.push(Y);
    saveFundState_(st);
  }
  return '연말 시가총액 ' + did.length + '개 해 처리' + (st.yeTodo.length ? '(남은 해 ' + st.yeTodo.length + ')' : '(' + st.yeDates.join(', ') + ')');
}

// ============================================================
// 5. 한국: DART 재무 수집
// ============================================================

/** 최근 사업연도(A)와 그 다음 해의 최신 분기보고서를 기준 회사로 확인 */
function detectReportsKR_(st) {
  var cy = Number(todayLocal_('KR').slice(0, 4));
  var probe = function (Y, code) {
    var r = dartParse_(UrlFetchApp.fetch(dartUrl_('fnlttSinglAcntAll.json', { corp_code: FUND.REF_CORP, bsns_year: String(Y), reprt_code: code, fs_div: 'CFS' }), { muteHttpExceptions: true }));
    st.calls++;
    if (DART_FATAL.indexOf(r.status) >= 0) throw new Error('DART ' + (DART_STATUS[r.status] || r.status));
    return r.status === '000';
  };
  st.annualYear = probe(cy - 1, '11011') ? cy - 1 : cy - 2;
  st.qYear = null; st.qcode = '';
  for (var i = 0; i < FUND.QUARTER_ORDER.length; i++) {
    if (probe(st.annualYear + 1, FUND.QUARTER_ORDER[i])) { st.qYear = st.annualYear + 1; st.qcode = FUND.QUARTER_ORDER[i]; break; }
  }
}

function collectKR_(st, timeLeft) {
  var sh = sheet_('fundamentals');
  if (st.idx === 0) {
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, APP.SHEETS.fundamentals.length).clearContent();
    detectReportsKR_(st);
  }
  var uni = readTable_('universe').filter(function (r) { return r.market === 'KR' && r.excluded !== 'Y' && r.corp_code; });
  st.total = uni.length;
  var A = st.annualYear, done = 0, rowsOut = [];
  while (st.idx < uni.length && timeLeft() > 25000) {
    var u = uni[st.idx], cc = String(u.corp_code);
    var rec = fetchCompanyKR_(cc, A, st);
    rowsOut.push(['KR', Lib.normCode('KR', u.code), u.name, cc, rec.status, rec.fs, A, rec.qlabel, nowLocal_('KR', 'yyyy-MM-dd HH:mm'), rec.calls, JSON.stringify(rec.data).slice(0, 49000), rec.note]);
    st.idx++; done++;
    if (rowsOut.length >= 10) { appendRows_(sh, rowsOut); rowsOut = []; saveFundState_(st); }
    Utilities.sleep(500);                               // OpenDART 과다 호출 방지(분당 수백 건 수준)
  }
  appendRows_(sh, rowsOut);
  if (st.idx >= uni.length) st.stage = 'score';
  return '재무 ' + done + '개 수집(누적 ' + st.idx + '/' + uni.length + ')';
}

/** 회사 1개: 개황 + 연결(없으면 별도) 재무제표 + 자기주식. {status, fs, data, calls, note, qlabel} */
function fetchCompanyKR_(cc, A, st) {
  var annualYears = [A, A - 2, A - 4, A - 6, A - 8];
  var qYears = st.qcode ? [st.qYear, st.qYear - 1, st.qYear - 2] : [];
  var tskYears = [A, A - 1, A - 2];
  var build = function (fs) {
    var reqs = [{ k: 'co', u: dartUrl_('company.json', { corp_code: cc }) }];
    annualYears.forEach(function (Y) { reqs.push({ k: 'a' + Y, u: dartUrl_('fnlttSinglAcntAll.json', { corp_code: cc, bsns_year: String(Y), reprt_code: '11011', fs_div: fs }) }); });
    qYears.forEach(function (Y) { reqs.push({ k: 'q' + Y, u: dartUrl_('fnlttSinglAcntAll.json', { corp_code: cc, bsns_year: String(Y), reprt_code: st.qcode, fs_div: fs }) }); });
    tskYears.forEach(function (Y) { reqs.push({ k: 't' + Y, u: dartUrl_('tesstkAcqsDspsSttus.json', { corp_code: cc, bsns_year: String(Y), reprt_code: '11011' }) }); });
    return reqs;
  };
  var run = function (reqs) {
    var opts = reqs.map(function (r) { return { url: r.u, muteHttpExceptions: true }; }), raw;
    try { raw = UrlFetchApp.fetchAll(opts); }
    catch (e) { Utilities.sleep(5000); raw = UrlFetchApp.fetchAll(opts); }    // "사용할 수 없는 주소" 같은 일시 오류는 5초 뒤 1회 재시도
    var rs = raw.map(dartParse_);
    st.calls += reqs.length;
    var o = {};
    reqs.forEach(function (r, i) {
      if (DART_FATAL.indexOf(rs[i].status) >= 0) throw new Error('DART ' + (DART_STATUS[rs[i].status] || rs[i].status));
      o[r.k] = rs[i];
    });
    return o;
  };
  var fs = 'CFS', got = run(build('CFS')), calls = Object.keys(got).length;
  if (got['a' + A].status === '013') {                       // 연결이 없으면 별도
    var again = run(build('OFS').filter(function (r) { return r.k.charAt(0) === 'a' || r.k.charAt(0) === 'q'; }));
    Object.keys(again).forEach(function (k) { got[k] = again[k]; });
    calls += Object.keys(again).length; fs = 'OFS';
  }
  var co = got.co.raw || {};
  var raw = { fs: fs, annual: {}, quarter: {}, tsk: {}, qcode: '' };
  annualYears.forEach(function (Y) { if (got['a' + Y].status === '000') raw.annual[Y] = got['a' + Y].list; });
  qYears.forEach(function (Y) { if (got['q' + Y].status === '000') raw.quarter[Y] = got['q' + Y].list; });
  if (raw.quarter[st.qYear]) raw.qcode = st.qcode;
  tskYears.forEach(function (Y) { if (got['t' + Y].status === '000') raw.tsk[Y] = got['t' + Y].list; });
  var c = FLib.buildCompany(raw);
  var status = raw.annual[A] ? 'OK' : (Object.keys(raw.annual).length ? '최근 사업보고서 없음' : '재무 없음');
  var note = [];
  if (!raw.qcode && st.qcode) note.push('TTM은 사업연도 값(' + FUND.REPORT_NAMES[st.qcode] + ' 없음)');
  if (co.acc_mt && co.acc_mt !== '12') note.push(co.acc_mt + '월 결산');
  return {
    status: status, fs: fs, calls: calls, note: note.join('; '),
    qlabel: raw.qcode ? st.qYear + ' ' + FUND.REPORT_NAMES[raw.qcode] : A + ' 사업보고서',
    data: { fy: c.fy, cum: c.cum, bs: c.bs, tsk: c.tsk, qcode: raw.qcode, induty: co.induty_code || '', acc_mt: co.acc_mt || '', corp_cls: co.corp_cls || '' }
  };
}

// ============================================================
// 6. 점수
// ============================================================

function computeScoresKR_(st) {
  var uni = {}; readTable_('universe').forEach(function (r) { if (r.market === 'KR') uni[Lib.normCode('KR', r.code)] = r; });
  var ye = {}; readTable_('kr_yearend').forEach(function (r) {
    var o = {}; Object.keys(r).forEach(function (k) { var m = k.match(/^y(\d{4})$/); if (m && Lib.toNum(r[k])) o[m[1]] = Lib.toNum(r[k]); });
    ye[Lib.normCode('KR', r.code)] = o;
  });
  var holdKw = String(getSetting_('FIN_HOLDING_KEYWORDS', '금융지주,금융그룹,KB금융,신한지주')).split(',').map(function (s) { return s.trim(); });
  var ctxBase = {
    valuePct: Number(getSetting_('VALUE_PCT', 0.3)),
    valZero: Number(getSetting_('SCORE_VAL_ZERO', 0.8)),
    shrMin: Number(getSetting_('SHR_MIN', 0.4)),
    ndMax: Number(getSetting_('NETDEBT_EBITDA_MAX', 3)),
    q2Full: Number(getSetting_('SCORE_Q2_FULL', 1)),
    q2Max: Number(getSetting_('SCORE_Q2_MAX', 5)),
    g1CagrMax: Number(getSetting_('SCORE_G1_CAGR_MAX', 0.10))
  };
  var totalCfg = {
    minJudged: Number(getSetting_('SCORE_MIN_JUDGED', 7)),
    maxEmptyCats: Number(getSetting_('SCORE_MAX_EMPTY_CATS', 1))
  };
  var minN = Number(getSetting_('SECTOR_MIN_N', 5));
  var items = [];
  readTable_('fundamentals').forEach(function (f) {
    if (f.market !== 'KR') return;
    var code = Lib.normCode('KR', f.code), u = uni[code] || {}, d;
    try { d = JSON.parse(f.data_json); } catch (e) { return; }
    var c = { fs: f.fs_div, fy: d.fy || {}, cum: d.cum || {}, bs: d.bs, tsk: d.tsk || {}, qcode: d.qcode };
    var A = Number(f.fy_end_year);
    var m = FLib.metrics(c, A, { mcapNow: Lib.toNum(u.mcap_all), yearend: ye[FLib.baseCode(code)] || {} });
    var fin = FLib.isFinancialKR(d.induty, f.name, holdKw);
    var sec = String(d.induty || '').slice(0, fin ? 3 : 2);
    items.push({ f: f, u: u, d: d, m: m, fin: fin, code: code, sector: sec, major: fin ? '금융' : FLib.majorSectorKR(sec) });
  });
  // 섹터·대분류·시장 전체 평균 ROE 및 중앙값 PER·PBR(v0.7.1 P3 폴백용)
  var groups = {}, majorGroups = {}, allGenRoe = [], secPer = {}, secPbr = {}, majPer = {}, majPbr = {}, secRoa = {}, majRoa = {};
  items.forEach(function (it) {
    var g = (it.fin ? 'F' : 'G') + it.sector;
    if (it.m.roa !== null && it.m.roa !== undefined) {
      (secRoa[g] = secRoa[g] || []).push(it.m.roa);
      (majRoa[it.major] = majRoa[it.major] || []).push(it.m.roa);
    }
    if (it.m.roe !== null) {
      (groups[g] = groups[g] || []).push(it.m.roe);
      (majorGroups[it.major] = majorGroups[it.major] || []).push(it.m.roe);
      if (!it.fin) allGenRoe.push(it.m.roe);
    }
    if (it.m.per_now !== null && it.m.per_now > 0) {
      (secPer[g] = secPer[g] || []).push(it.m.per_now);
      (majPer[it.major] = majPer[it.major] || []).push(it.m.per_now);
    }
    if (it.m.pbr_now !== null && it.m.pbr_now > 0) {
      (secPbr[g] = secPbr[g] || []).push(it.m.pbr_now);
      (majPbr[it.major] = majPbr[it.major] || []).push(it.m.pbr_now);
    }
  });
  var rows = items.map(function (it) {
    var gKey = (it.fin ? 'F' : 'G') + it.sector;
    var g = groups[gKey] || [], mg = majorGroups[it.major] || [];
    var secRoe = g.length >= minN ? FLib.median(g) : (mg.length >= minN ? FLib.median(mg) : (!it.fin && allGenRoe.length >= minN ? FLib.median(allGenRoe) : null));
    var sp = (secPer[gKey] || []).length >= minN ? FLib.median(secPer[gKey]) : ((majPer[it.major] || []).length >= minN ? FLib.median(majPer[it.major]) : null);
    var sb = (secPbr[gKey] || []).length >= minN ? FLib.median(secPbr[gKey]) : ((majPbr[it.major] || []).length >= minN ? FLib.median(majPbr[it.major]) : null);
    var sa = (secRoa[gKey] || []).length >= minN ? FLib.median(secRoa[gKey]) : ((majRoa[it.major] || []).length >= minN ? FLib.median(majRoa[it.major]) : null);
    var ctx = Object.assign({}, ctxBase, { sectorRoe: secRoe, sectorPerMed: sp, sectorPbrMed: sb, sectorRoa: sa });
    it.flags = FLib.flagsOf(it.m, ctx, it.fin);
    var J = it.fin ? FLib.judgeFinancial(it.m, ctx) : FLib.judgeGeneral(it.m, ctx);
    var S = it.fin ? FLib.scoreFinancialContinuous(it.m, ctx) : FLib.scoreContinuous(it.m, ctx);
    var T = FLib.total(S, it.fin ? 'financial' : 'general', totalCfg);
    it.J = J; it.S = S; it.T = T; it.sectorN = g.length; it.gKey = gKey;
    return it;
  });
  // v0.7.4: 조건별 동종 중앙값(업종 minN개 이상 → 대분류 → 같은 점수 종류 전체)으로 모르는 조건을 채워 순위용 총점 계산
  var condMed = {};
  var addMed = function (key, k, v) { var a = condMed[key + '|' + k] = condMed[key + '|' + k] || []; a.push(v); };
  rows.forEach(function (r) {
    var ty = r.fin ? 'F' : 'G';
    Object.keys(r.S).forEach(function (k) {
      var v = r.S[k];
      if (typeof v !== 'number' || !isFinite(v)) return;
      addMed('s:' + r.gKey, k, v); addMed('m:' + ty + r.major, k, v); addMed('a:' + ty, k, v);
    });
  });
  var peerOf = function (r) {
    var ty = r.fin ? 'F' : 'G';
    return function (k) {
      var lv = ['s:' + r.gKey, 'm:' + ty + r.major, 'a:' + ty];
      for (var i = 0; i < lv.length; i++) { var a = condMed[lv[i] + '|' + k] || []; if (a.length >= minN) return FLib.median(a); }
      return null;
    };
  };
  rows.forEach(function (r) {
    var type = r.fin ? 'financial' : 'general', F = FLib.fillNA(r.S, peerOf(r)), Tf = FLib.total(F.S, type, totalCfg);
    r.Tk = r.T; r.filled = F.filled; r.Sf = F.S;
    if (F.filled.length >= 2) r.flags.push('추정점수');   // v0.8.9i: 업종 중앙값으로 채운 조건 2개 이상(X06 왜곡 표시)
    r.T = { subs: Tf.subs, judged: r.Tk.judged, emptyCats: r.Tk.emptyCats, eligible: r.Tk.eligible, total: r.Tk.total === null ? null : Tf.total };
  });
  // 시장 내 상위 %·섹터 내 순위(같은 점수 종류끼리만)
  ['general', 'financial'].forEach(function (type) {
    var el = rows.filter(function (r) { return (r.fin ? 'financial' : 'general') === type && r.T.eligible && r.T.total !== null; }).sort(function (a, b) { return b.T.total - a.T.total; });
    el.forEach(function (r, i) { r.rankPct = Math.round((i + 1) / el.length * 1000) / 10; });
    var bySec = {};
    el.forEach(function (r) { (bySec[r.sector] = bySec[r.sector] || []).push(r); });
    Object.keys(bySec).forEach(function (s) { bySec[s].forEach(function (r, i) { r.secRank = (i + 1) + '/' + bySec[s].length; }); });
  });
  var keys = ['P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2', 'S1', 'S2', 'F1', 'F2', 'F3', 'F4'];
  var r2 = function (x) { return x === null || x === undefined ? 'N/A' : Math.round(x * 1000) / 1000; };
  var out = rows.sort(function (a, b) { return (b.T.total === null ? -1 : b.T.total) - (a.T.total === null ? -1 : a.T.total); }).map(function (r) {
    var sub = r.T.subs, cats = FLib.CATS[r.fin ? 'financial' : 'general'];
    var subOf = function (name) { var i = cats.map(function (c) { return c[0]; }).indexOf(name); return i < 0 ? '' : (sub[i] === null ? 'N/A' : sub[i]); };
    var listed1y = String(r.u.listed_1y || '').charAt(0) !== 'N';
    var status = !listed1y ? '판정 불가(상장 1년 미만)' : (r.T.eligible ? '순위' : '판정 부족');
    var shr = (r.m.ret[0].total !== null && r.m.ni[0] > 0) ? r.m.ret[0].total / r.m.ni[0] : null;
    // v0.7.1: 자료 부족 종목도 참고 연속 점수 기록(10점 만점 / 금융 4점 만점), 기존 0/1 조건 열은 전진 검증 비교용 유지
    return ['KR', r.code, r.f.name, r.sector, r.fin ? '금융' : '일반', status, listed1y && r.T.total !== null ? r.T.total : '', r.rankPct || '', r.secRank || '',
      subOf('수익성'), subOf('이익의 질·재무'), subOf('성장성'), subOf('저평가'), subOf('주주환원'), r.T.judged + '/' + (r.fin ? 4 : 10)]
      .concat(keys.map(function (k) { return r.J[k] === undefined ? '' : r.J[k]; }))
      .concat([r2(r.m.roe), r2(r.m.per_now), r2(r.m.pbr_now), r2(r.m.per_pct), r2(r.m.pbr_pct),
        r.m.ebitda > 0 && r.m.netdebt !== null ? r2(r.m.netdebt / r.m.ebitda) : 'N/A', r2(shr), r.m.rev_ttm === null ? 'N/A' : r.m.rev_ttm, r.m.ni_ttm === null ? 'N/A' : r.m.ni_ttm,
        r.f.fs_div, r.f.latest_report, r.u.as_of || '', r.sectorN, 'v0.8.9i 점수(10점)·저평가 과거+업종·N/A 동종 중앙값', r.f.note || '']
      .concat([r.Tk.total === null ? '' : r.Tk.total, r.Tk.total === null ? '' : Math.round((r.Tk.total + ((r.fin ? 4 : 10) - r.Tk.judged)) * 10) / 10, r.filled.join(',')])
      .concat(keys.map(function (k) { return r.S[k] === undefined ? '' : r2(typeof r.S[k] === 'number' ? r.S[k] : null); }))
      .concat([r2(r.m.ev_ebit), r2(r.m.div_per), r2(r.m.roa), (r.flags || []).join(',')]));
  });
  var sh = sheet_('scores');
  sh.getRange(1, 1, 1, APP.SHEETS.scores.length).setValues([APP.SHEETS.scores]).setFontWeight('bold');   // v0.8.9i: 새 열 머리글 자동 보충
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, APP.SHEETS.scores.length).clearContent();
  if (out.length) {
    // v0.7.1 P1: sector_rank(9열)·judged(15열) 날짜 자동 변환 방지
    sh.getRange(2, 9, out.length, 1).setNumberFormat('@');
    sh.getRange(2, 15, out.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, out.length, out[0].length).setValues(out);
  }
  var nE = out.filter(function (r) { return r[5] === '순위'; }).length;
  st.scored = out.length; st.eligible = nE;
  try { snapshotScoresKR_(false); } catch (e) { log_('scoresSnapshot', 'ERROR', e && e.message ? e.message : e); }
  return '점수 ' + out.length + '개(v0.7.5 연속 10점·N/A 동종 중앙값 · 정상 ' + nE + ', 자료 부족·불가 ' + (out.length - nE) + ')';
}

/** v0.7.5: 한국 scores 월 1회 스냅숏 보존(scores_history 탭). force=false면 같은 달(YYYY-MM)이 이미 있을 때 건너뛴다. */
function snapshotScoresKR_(force, dateOverride) {
  var scores = readTable_('scores');
  if (!scores.length) return 'scores 탭 비어 있음 — 건너뜀';
  var head = APP.SHEETS.scores_history;
  var ss = ss_();
  var sh = ss.getSheetByName('scores_history');
  if (!sh) {
    sh = ss.insertSheet('scores_history');
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    (APP.TEXT_COLUMNS.scores_history || []).forEach(function (col) {
      var j = head.indexOf(col);
      if (j >= 0 && sh.getMaxRows() > 1) sh.getRange(2, j + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    });
  }
  var snapDate = dateOverride || todayLocal_('KR');
  var ym = String(snapDate).slice(0, 7);
  var existing = readTable_('scores_history');
  var hasMonth = existing.some(function (r) { return String(r.snapshot_date || '').slice(0, 7) === ym; });
  if (hasMonth && !force) return '이번 달(' + ym + ') 스냅숏 이미 있음 — 건너뜀';
  var rows = scores.map(function (r) {
    return head.map(function (h) {
      if (h === 'snapshot_date') return snapDate;
      return r[h] === undefined || r[h] === null ? '' : r[h];
    });
  });
  var setTextCols = function (startRow, nRows) {
    if (!nRows) return;
    (APP.TEXT_COLUMNS.scores_history || []).forEach(function (col) {
      var j = head.indexOf(col);
      if (j >= 0) sh.getRange(startRow, j + 1, nRows, 1).setNumberFormat('@');
    });
  };
  if (hasMonth && force) {
    var kept = existing
      .filter(function (r) { return String(r.snapshot_date || '').slice(0, 7) !== ym; })
      .map(function (r) { return head.map(function (h) { return r[h] === undefined || r[h] === null ? '' : r[h]; }); });
    var all = kept.concat(rows);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, head.length).clearContent();
    setTextCols(2, all.length);
    if (all.length) sh.getRange(2, 1, all.length, head.length).setValues(all);
    var msgR = '스냅숏 갱신 ' + snapDate + ' (' + rows.length + '행, 누적 ' + all.length + '행)';
    log_('scoresSnapshot', 'OK', msgR);
    return msgR;
  }
  var startRow = Math.max(2, sh.getLastRow() + 1);
  setTextCols(startRow, rows.length);
  sh.getRange(startRow, 1, rows.length, head.length).setValues(rows);
  var msg = '스냅숏 저장 ' + snapDate + ' (' + rows.length + '행, 누적 ' + (existing.length + rows.length) + '행)';
  log_('scoresSnapshot', 'OK', msg);
  return msg;
}

/** 메뉴: 한국 scores 스냅숏 지금 저장·갱신(scores_history 탭) */
function snapshotScoresKRMenu() {
  var res = runJob_('scoresSnapshot', function () { return snapshotScoresKR_(true); });
  SpreadsheetApp.getUi().alert(res);
}


/** v0.8.5: 매일 한국 장 마감 뒤 최신 시가총액만 갱신해 400종목 PER·PBR·점수를 자동 재계산(~15초) */
function refreshKrMcapAndRescore_() {
  var uRows = readTable_('universe');
  if (!uRows.length) return 'universe 비어 있음 — 건너뜀';
  var got = fscLatestOnOrBefore_(todayLocal_('KR'), 7);
  if (!got || !got.items || !got.items.length) return '금융위원회 최신 시총 없음 — 건너뜀';
  var mcapByCode = {}, mcapAll = mcapByBase_(got.items);
  got.items.forEach(function (it) {
    var code = Lib.normCode('KR', it.srtnCd);
    var mc = FLib.num(it.mrktTotAmt);
    if (code && mc !== null && mc > 0) mcapByCode[code] = mc;
  });
  var sh = sheet_('universe'), head = APP.SHEETS.universe;
  var updated = 0;
  var out = uRows.map(function (r) {
    var code = Lib.normCode('KR', r.code);
    var base = FLib.baseCode(code);
    var mc = mcapByCode[code], mca = mcapAll[base] || mc;
    if (mc) { r.mcap = mc; r.mcap_all = mca; r.as_of = got.date; updated++; }
    return head.map(function (h) { return r[h] === undefined || r[h] === null ? '' : r[h]; });
  });
  if (updated > 0 && out.length) {
    sh.getRange(2, 2, out.length, 1).setNumberFormat('@');
    sh.getRange(2, 4, out.length, 1).setNumberFormat('@');
    sh.getRange(2, 12, out.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, out.length, head.length).setValues(out);
    var st = fundState_() || {};
    st.asOf = got.date;
    var msg = computeScoresKR_(st);
    saveFundState_(st);
    log_('dailyRescoreKR', 'OK', got.date + ' 시총 ' + updated + '개 갱신 · ' + msg);
    return msg;
  }
  return '갱신 대상 없음';
}

/** 메뉴: 수집한 재무로 점수만 다시 계산(설정 문턱을 바꿨을 때) */
function rescoreKR() {
  var res = runJob_('rescore', function () { var st = fundState_() || {}; var m = computeScoresKR_(st); saveFundState_(st); return m; });
  SpreadsheetApp.getUi().alert(res);
}

function sendFundDoneMail_(st) {
  var to = getSetting_('ALERT_EMAIL', '') || Session.getEffectiveUser().getEmail();
  var top = readTable_('scores').filter(function (r) { return r.status === '순위'; }).slice(0, 10)
    .map(function (r, i) { return (i + 1) + '. ' + r.name + ' ' + r.total + '점 (판정 ' + r.judged + ')'; });
  MailApp.sendEmail(to, MAIL_TAG_.record + '한국 재무 수집·점수 완료 — 순위 ' + (st.eligible || 0) + '개',
    ['한국 1차 범위 재무 수집과 점수 계산이 끝났어요.', '',
      '기준: ' + st.annualYear + '년 사업보고서' + (st.qYear ? ' + ' + st.qYear + '년 ' + FUND.REPORT_NAMES[st.qcode] : '') + ', 시가총액 기준일 ' + st.asOf,
      '점수 ' + (st.scored || 0) + '개 중 순위 ' + (st.eligible || 0) + '개(나머지는 판정 부족·불가)', '실행 ' + st.runs + '회, DART 호출 약 ' + st.calls + '건', '',
      '총점 상위 10(검증 전 · 참고용, 매수 추천 아님):'].concat(top).concat(['', 'scores 탭에서 조건별 1/0/N/A를 볼 수 있어요.']).join('\n'));
}

// ============================================================
// 7. 미국 점수 가져오기(v0.6.0) — GitHub Actions가 SEC 자료로 만든 CSV
// ============================================================

/** 공개 저장소의 out/*.csv를 읽어 scores_us·universe_us 탭을 통째로 바꾼다. 결과 문자열을 돌려준다. */
function importUS_() {
  var repo = String(getSetting_('US_SCORES_REPO', '') || '').trim();
  if (!repo) return '미국 저장소 설정 없음 — 건너뜀';
  var base = 'https://raw.githubusercontent.com/' + repo + '/main/out/';
  var get = function (name) {
    var r = UrlFetchApp.fetch(base + name + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('GitHub ' + name + ' HTTP ' + r.getResponseCode());
    return r.getContentText('UTF-8');
  };
  var st = {};
  try { st = JSON.parse(get('status.json')); } catch (e) { st = {}; }
  if (st.error) throw new Error('GitHub 작업 실패: ' + String(st.error).slice(0, 200));
  // v0.7 G14: GitHub 작업이 멈추면(60일 비활성화 등) 조용히 낡은 점수를 쓰게 되므로 완료 시각을 확인한다
  var fin = st.finished_at || (st.as_of ? st.as_of + 'T00:00:00Z' : '');
  var ageDays = fin ? (Date.now() - new Date(fin).getTime()) / 86400000 : null;
  var fresh = ageDays === null ? '완료 시각 모름(GitHub 상태 확인 필요)' : (ageDays > 10 ? '[경고] ' + Math.floor(ageDays) + '일 전 계산 — GitHub Actions가 멈췄는지 확인' : Math.floor(ageDays) + '일 전 계산(정상)');
  PropertiesService.getScriptProperties().setProperty('US_FRESHNESS', fresh);
  if (ageDays === null || ageDays > 10) {
    var to = getSetting_('ALERT_EMAIL', '') || Session.getEffectiveUser().getEmail();
    MailApp.sendEmail(to, MAIL_TAG_.check + '미국 점수 갱신이 멈췄을 수 있어요', fresh + '\nGitHub 저장소 ' + repo + '의 Actions 탭에서 최근 실행을 확인해 주세요.');
  }
  var out = [];
  [['us_scores.csv', 'scores_us'], ['us_universe.csv', 'universe_us']].forEach(function (p) {
    var rows = Utilities.parseCsv(get(p[0]));
    if (rows.length < 2) throw new Error(p[0] + ' 비어 있음');
    var w = rows[0].length;
    rows = rows.map(function (r) { while (r.length < w) r.push(''); return r.slice(0, w); });
    var ss = ss_(), sh = ss.getSheetByName(p[1]) || ss.insertSheet(p[1]);
    sh.clearContents();
    sh.getRange(1, 1, rows.length, 2).setNumberFormat('@');            // 시장·종목 코드는 글자로
    // v0.7.1 P1: sector_rank·judged 열 날짜 자동 변환 방지
    ['sector_rank', 'judged'].forEach(function (col) {
      var ci = rows[0].indexOf(col);
      if (ci >= 0) sh.getRange(2, ci + 1, rows.length - 1, 1).setNumberFormat('@');
    });
    sh.getRange(1, 1, rows.length, w).setValues(rows);
    sh.getRange(1, 1, 1, w).setFontWeight('bold');
    sh.setFrozenRows(1);
    out.push(p[1] + ' ' + (rows.length - 1) + '행');
  });
  // v0.8.9j: 자동 가격밴드 재료(us_valinputs.csv → val_inputs_us). 아직 GitHub에 없으면 건너뜀(점수 가져오기는 그대로 성공)
  try {
    var vr = UrlFetchApp.fetch(base + 'us_valinputs.csv?t=' + Date.now(), { muteHttpExceptions: true });
    if (vr.getResponseCode() === 200) {
      var vrows = Utilities.parseCsv(vr.getContentText('UTF-8'));
      if (vrows.length >= 2) {
        var vw = vrows[0].length;
        vrows = vrows.map(function (r) { while (r.length < vw) r.push(''); return r.slice(0, vw); });
        var vss = ss_(), vsh = vss.getSheetByName('val_inputs_us') || vss.insertSheet('val_inputs_us');
        vsh.clearContents();
        vsh.getRange(1, 1, vrows.length, 3).setNumberFormat('@');
        vsh.getRange(1, 1, vrows.length, vw).setValues(vrows);
        vsh.getRange(1, 1, 1, vw).setFontWeight('bold');
        vsh.setFrozenRows(1);
        out.push('val_inputs_us ' + (vrows.length - 1) + '행');
      }
    }
  } catch (e) { out.push('가치 재료 건너뜀(' + String(e.message || e).slice(0, 60) + ')'); }
  var line = '미국 점수 ' + (st.as_of || '?') + ' 기준 · 순위 ' + (st.ranked === undefined ? '?' : st.ranked) + ' · ' + out.join(', ');
  log_('importUS', 'OK', line);
  return line;
}

function importUSMenu() {
  var res = runJob_('importUS_menu', function () { return importUS_(); });
  SpreadsheetApp.getUi().alert(res);
}
