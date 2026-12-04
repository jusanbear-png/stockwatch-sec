/**
 * 종목 감시 프로그램 (v0.8.9) — 설계서 v1.3
 *
 * 1단계 범위
 *   - 시트 구조 만들기(setup), API 키 저장
 *   - T3 자가진단: Apps Script가 GOOGLEFINANCE 현재값을 읽을 수 있는지
 *   - 관심·보유 종목 가격 저장(자체 이력 축적), 한국 과거 이력 채우기(금융위원회 API)
 *   - 장 마감 후 판정(추세 템플릿 + 거래량 유입, 재알림 규칙, 손절 미실행 확인)
 *   - 손절은 종가 기준(v0.2.0): 종가 ≤ 손절가면 장 마감 후 Gmail. 다음 거래일 시가 매도는 사용자가 직접.
 *     손절 유형은 보유 등록 때 고른다 — 추세형: 기술적 판단만 / 가치형: 기술적 판단 + 기준값 참고 1줄(판정에는 안 씀)
 *   - 실행 기록과 실패 시 오류 다시 던지기(구글 실패 알림 메일이 오도록)
 *   - 주간 정상 작동 메일(v0.3.0): 매주 월요일 아침, 지난 7일 실행 결과 요약
 *   - 가치형 기준값은 Claude가 계산해 valuation 탭에 기록(시트 프로그램은 비교만)
 *   - v0.4.0: 손절가 자동 상향(종가 − 3×ATR22, 올라갈 때만), 한국 빈 날짜 자동 채움(금융위원회 최근 14일),
 *     backfill_inbox 자동 가져오기(고가·저가 포함), 안전장치 설정 칸(비워 두면 동작 없음)
 *   - v0.8.5: holdings buy_reason 열 분리(손절 상향 note와 충돌 방지), 매일 한국 장 마감 뒤 시총·점수 15초 자동 갱신, Gemini API 키 메뉴/마스킹, 웹 앱 8탭(안내 탭·그래픽·20개 더보기·AI 정성·버그 수정)
 *   - v0.8.4: 웹 앱 2단계 분할 로딩(getFastData ~1초 + scores 백그라운드 분리), 이력 기반 ATR22 보강, MKT:TNX 금리(%) 표기, 저장 상태 즉시 표시
 *   - v0.8.3: 모바일 화면 최적화(doGet viewport 메타 태그·반응형 여백·터치 탭) 및 렌더링 숫자 방어(fmtFix·try/catch)
 *   - v0.8.2: 웹 앱 최종 통합(v0.8.1 현금·안전장치·보유·★관심·관심이유 저장 + v0.8.2 종목 상세 DART공시·주요경제지뉴스·커뮤니티링크·내재가치밴드·qual 정성탭)
 *   - v0.8.0: Apps Script 웹 앱(WebApp.gs·Dashboard.html 7탭 읽기 전용·새로고침·1종목 실시간 PER/PBR) + 분기 한국 재무 자동 수집(4·5·8·11월 첫 월요일)
 *   - v0.7.6: 섹터 ROE 기준을 평균 → 중앙값으로 통일(Fund·sec_scores·parity 동시 변경, 극단값 영향 제거)
 *   - v0.7.5: 한국 scores 월 1회 스냅숏 보존(scores_history 탭 — 전진 검증용, 같은 달 중복 방지·수동 갱신 메뉴)
 *   - v0.7.4: scores 탭 끝에 total_known·total_max·na_filled·조건별 연속 점수(s_*) 17열 추가(Fund v0.7.4와 짝)
 *   - v0.7.3: 연속 점수 경계값 6개를 settings에 노출(Fund v0.7.1~v0.7.3과 짝), valuation 탭에 low_value·high_value 열 추가(내재가치 범위)
 *   - v0.7.0(Gemini 피드백 반영): 손절 충족·미실행은 [긴급 손절] 별도 메일, 분할·권리락 의심 급락은 손절 판정 보류,
 *     시세 지연 시 30분 뒤 1회 재시도, 시세 누락 경고, 자동 실행 누락 감시(매일 2회), 오류 메시지의 키 가림,
 *     미국 점수 신선도(10일) 점검, 가치형 손절가 자동 상향 켜고 끄기(STOP_AUTO_RAISE_VALUE)
 *   - v0.6.0: 미국 점수 가져오기(GitHub stockwatch-sec가 만든 CSV → scores_us·universe_us 탭), 월요일 주간 메일 전에 자동
 *   - v0.5.1: 실행 기록에 API 키가 남지 않게 가림, DART 일시 접속 오류 1회 재시도
 *   - v0.5.0: 한국 재무 수집·점수(Fund.gs — 같은 프로젝트의 별도 파일), 메뉴 "재무·점수"
 * 대시보드 화면 확장과 Claude 해설은 다음 단계.
 *
 * 이 프로그램은 주문하지 않는다. 모든 매매는 사용자가 증권사 앱에서 직접 한다.
 */

// ============================================================
// 1. 설정
// ============================================================

var APP = {
  VERSION: '0.9.0',
  TZ: { KR: 'Asia/Seoul', US: 'America/New_York' },
  SESSION: { KR: { open: '09:00', close: '15:30' }, US: { open: '09:30', close: '16:00' } },
  SHEETS: {
    settings: ['key', 'value', '설명'],
    watchlist: ['market', 'exchange', 'code', 'name', 'added_date', 'reason', 'status', 'removed_date', 'removed_reason', 'ath_manual', 'ath_source'],
    holdings: ['market', 'exchange', 'code', 'name', 'buy_date', 'buy_price', 'qty', 'stop_price', 'stop_method', 'status', 'sell_date', 'sell_price', 'note', 'buy_reason'],
    rule_state: ['key', 'state', 'entry_now', 'ever_alerted', 'off_count', 'last_entry_alert', 'stop_alert_date', 'last_eval', 'detail', 'stop_at_breach',
      'appr_now', 'appr_ever', 'appr_off', 'dd_now', 'dd_ever', 'dd_off'],   // v0.9.0 손절선 접근·고점 대비 -20% 최초 1회 상태(뒤에만 추가)
    valuation: ['market', 'code', 'name', 'base_value', 'currency', 'as_of', 'method', 'note', 'low_value', 'high_value'],
    alerts_log: ['ts', 'market', 'code', 'type', 'message', 'commentary_status', 'commentary'],
    corporate_actions: ['date', 'market', 'code', 'ratio', 'note'],
    backfill_inbox: ['date', 'market', 'code', 'close', 'volume', 'source', 'high', 'low'],
    quotes: ['symbol', 'price', 'high52', 'volumeavg', 'marketcap', 'volume', 'high', 'low', 'tradetime', 'datadelay', 'closeyest'],
    run_log: ['ts', 'job', 'status', 'detail', 'duration_ms'],
    universe: ['market', 'code', 'name', 'corp_code', 'mkt', 'mcap', 'mcap_all', 'rank', 'excluded', 'exclude_reason', 'listed_1y', 'as_of'],
    fundamentals: ['market', 'code', 'name', 'corp_code', 'status', 'fs_div', 'fy_end_year', 'latest_report', 'collected_at', 'calls', 'data_json', 'note'],
    scores: ['market', 'code', 'name', 'sector', 'type', 'status', 'total', 'rank_pct', 'sector_rank', 'sub_profit', 'sub_quality', 'sub_growth', 'sub_value', 'sub_return', 'judged',
      'P1_흑자3년', 'P2_ROE섹터이상', 'Q1_현금흐름≥순이익', 'Q2_순차입금EBITDA', 'G1_매출3년성장', 'G2_매출가속', 'V1_PER하위30', 'V2_PBR하위30', 'S1_주주환원40', 'S2_환원유지증가',
      'F1_흑자3년', 'F2_ROE업종이상', 'F3_PBR하위30', 'F4_주주환원40',
      'roe', 'per_now', 'pbr_now', 'per_pct', 'pbr_pct', 'netdebt_ebitda', 'shr', 'rev_ttm', 'ni_ttm', 'fs_div', 'latest_report', 'mcap_asof', 'sector_n', 'badge', 'note',
      'total_known', 'total_max', 'na_filled', 's_P1', 's_P2', 's_Q1', 's_Q2', 's_G1', 's_G2', 's_V1', 's_V2', 's_S1', 's_S2', 's_F1', 's_F2', 's_F3', 's_F4',
      'ev_ebit', 'div_per', 'roa', 'flags'],
    scores_history: ['snapshot_date', 'code', 'name', 'sector', 'type', 'status', 'total', 'total_known', 'total_max', 'na_filled', 'mcap_asof',
      's_P1', 's_P2', 's_Q1', 's_Q2', 's_G1', 's_G2', 's_V1', 's_V2', 's_S1', 's_S2', 's_F1', 's_F2', 's_F3', 's_F4'],
    qual: ['market', 'code', 'name', 'updated_at', 'rev_mix', 'moat_level', 'moat_tags', 'swot_s', 'swot_w', 'swot_o', 'swot_t', 'pre_mortem', 'source'],   // v0.8.9: 13번째 칸 source(맨 끝에만 추가 · 기존 12칸 위치 불변)
    kr_yearend: ['code'],
    company_brief: ['market', 'code', 'name', 'brief', 'source', 'updated_at']
  },
  HISTORY_SHEET: 'prices_daily',
  HISTORY_HEADER: ['date', 'market', 'code', 'close', 'volume', 'high', 'low', 'source'],
  TEXT_COLUMNS: {           // 앞자리 0이 사라지지 않도록 텍스트로 둘 열
    watchlist: ['code', 'added_date', 'removed_date'],
    holdings: ['code', 'buy_date', 'sell_date'],
    corporate_actions: ['date', 'code'],
    backfill_inbox: ['date', 'code'],
    rule_state: ['key', 'last_entry_alert', 'stop_alert_date', 'last_eval'],
    valuation: ['code', 'as_of'],
    universe: ['code', 'corp_code', 'as_of'],
    fundamentals: ['code', 'corp_code'],
    scores: ['code', 'sector'],
    scores_history: ['snapshot_date', 'code', 'sector', 'mcap_asof'],
    qual: ['code', 'updated_at'],
    kr_yearend: ['code']
  },
  QUOTE_ATTRS: ['price', 'high52', 'volumeavg', 'marketcap', 'volume', 'high', 'low', 'tradetime', 'datadelay', 'closeyest'],
  DEFAULT_SETTINGS: [
    ['ALERT_EMAIL', '', '손절·진입 알림 메일 받을 주소. 비우면 이 구글 계정 주소'],
    ['NEAR_HIGH_52W', 0.75, '진입 조건: 종가 ≥ 52주 고점 × 이 값 (= 고점 대비 -25% 이내, V003)'],
    ['ATH_MIN', 0.70, '진입 조건: 종가 ≥ 사상 최고가 × 이 값 (= -30% 이내, V003)'],
    ['SMA_RISE_LOOKBACK', 21, '200일선 1개월 상승 판정에 쓰는 거래일 수(해석)'],
    ['VOL_MULT', 1.5, '거래량 유입: 당일 거래량 ≥ 직전 평균 × 이 값(해석)'],
    ['VOL_LOOKBACK', 20, '거래량 평균 기간(거래일, 해석)'],
    ['COOLDOWN_DAYS', 5, '같은 알림 재발송 전, 조건이 꺼져 있어야 하는 거래일 수(해석)'],
    ['APPROACH_ATR', 1, 'v0.9.0 손절선 접근 메일: 종가 ≤ 손절가 + 이 값 × ATR(ATR_N)이 처음 될 때 1회(해석 · ATR = 하루 평균 변동 폭)'],
    ['ENTRY_ALERT_HELD', 'FALSE', 'v0.9.0부터 사용 안 함 — 진입 관측 메일은 관심 종목(보유 제외)에만 보내요'],
    ['BACKFILL_DAYS', 450, '한국 과거 이력 채우기 기간(달력 일수)'],
    ['STOP_AUTO_RAISE', 'TRUE', '손절가 자동 상향: TRUE면 장 마감 뒤 종가 − ATR_MULT×ATR(ATR_N)이 지금 손절가보다 높을 때만 올림(내리지 않음). 끄려면 FALSE'],
    ['SCORE_VAL_ZERO', 0.8, '연속 점수: 자기 과거 PER·PBR 백분위가 이 값 이상이면 저평가 0점(하위 VALUE_PCT 이내면 1점, 그 사이는 비례). 추정 경계'],
    ['SCORE_Q2_FULL', 1, '연속 점수: 순차입금÷EBITDA가 이 배수 이하면 1점'],
    ['SCORE_Q2_MAX', 5, '연속 점수: 순차입금÷EBITDA가 이 배수 이상이면 0점'],
    ['SCORE_G1_CAGR_MAX', 0.10, '연속 점수: 3년 매출 연평균 성장률이 이 값 이상이면 G1 1점'],
    ['SCORE_MIN_JUDGED', 7, '일반 기업 순위 자격: 판정 가능한 조건 최소 개수(10개 중)'],
    ['SCORE_MAX_EMPTY_CATS', 1, '일반 기업 순위 자격: 판정이 하나도 없는 분류 허용 개수(5개 중)'],
    ['HOLIDAYS_KR', '', '한국 휴장일 목록(예: 2026-12-25,2026-12-31). 평일에 시세가 전부 예전 날짜인데 여기 없으면 장애 확인 메일을 보냄'],
    ['HOLIDAYS_US', '', '미국 휴장일 목록(뉴욕 날짜). 쓰임은 HOLIDAYS_KR과 같음'],
    ['STOP_AUTO_RAISE_VALUE', 'TRUE', '가치형 보유 종목에도 손절가 자동 상향을 적용할지(TRUE/FALSE). v0.7 추가, 기본값은 이전과 같이 TRUE'],
    ['ATR_N', 22, '손절 계산에 쓰는 ATR 기간(거래일). 매수 때 정한 규칙: 22'],
    ['ATR_MULT', 3, '손절 계산에 쓰는 ATR 배수. 매수 때 정한 규칙: 3'],
    ['KR_GAPFILL_DAYS', 14, '한국 장 마감 판정 때 금융위원회 API로 다시 확인하는 최근 기간(달력 일수). 빈 날짜를 자동으로 채움'],
    ['MAX_POSITION_KRW', '', '안전장치: 종목당 최대 금액(원). 비워 두면 점검 안 함'],
    ['MAX_HOLDINGS', '', '안전장치: 최대 보유 종목 수. 비워 두면 점검 안 함'],
    ['LOSS_STOP_PCT', '', '안전장치: 누적 손실 중단선(%, 예: 20). 비워 두면 점검 안 함'],
    ['UNIV_KR_N', 400, '한국 1차 범위: 시가총액(종류주 합산) 상위 몇 개(설계 1차 범위)'],
    ['FUND_RUN_SECONDS', 270, '재무 수집 1회 실행 시간(초). 6분 한도 안에서 끊고 1분 뒤 이어서 실행'],
    ['SECTOR_MIN_N', 5, 'ROE·PER·PBR 섹터 중앙값을 낼 최소 종목 수. 모자라면 상위 분류로 대체, 그래도 모자라면 N/A(해석)'],
    ['VALUE_PCT', 0.3, '저평가: 현재 PER·PBR이 자기 연도별 값 중 하위 이 비율 이내(R009 해석)'],
    ['SHR_MIN', 0.4, '주주환원: (배당+소각 자사주) ÷ 지배주주 순이익 ≥ 이 값(V098 해석)'],
    ['NETDEBT_EBITDA_MAX', 3, '재무안정: 순차입금 ÷ EBITDA ≤ 이 값'],
    ['FIN_HOLDING_KEYWORDS', '금융지주,금융그룹,KB금융,신한지주', '지주회사(업종 64992) 중 이름에 이 말이 있으면 금융업 점수(쉼표로 구분, 해석)'],
    ['US_SCORES_REPO', 'jusanbear-png/stockwatch-sec', '미국 점수 CSV가 있는 GitHub 저장소(공개). 비우면 미국 점수 가져오기를 하지 않음'],
    ['T1_RESULT', '', 'DART 연결 점검 결과(자동 기록)'],
    ['T2_RESULT', '', 'SEC 연결 점검 결과(자동 기록)'],
    ['T3_RESULT', '', 'GOOGLEFINANCE 현재값 읽기 자가진단 결과(자동 기록)'],
    ['LAST_SUCCESS', '', '마지막으로 성공한 작업과 시각(자동 기록)']
  ],
  STOP_TYPES: ['추세형', '가치형'],
  // 새로 활용신청한 키는 V2 주소에만 등록된다(포털 개발계정 상세의 End Point: GetStockSecuritiesInfoService_V2).
  // 예전 주소는 V2 키를 "등록되지 않은 서비스키(30)"로 거부하므로 V2를 먼저, 안 되면 예전 주소를 시도한다.
  FSC_PRICE_URLS: [
    'https://apis.data.go.kr/1160100/GetStockSecuritiesInfoService_V2/getStockPriceInfo_V2',
    'https://apis.data.go.kr/1160100/service/GetStockSecuritiesInfoService/getStockPriceInfo'
  ]
};

// ============================================================
// 2. 순수 계산 함수 (구글 서비스를 쓰지 않음 → Node로 단위 테스트)
// ============================================================

var Lib = (function () {
  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).replace(/,/g, '').trim();
    if (s === '' || /^#/.test(s)) return null;          // #N/A 같은 시트 오류
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** 'yyyy-MM-dd' 문자열로 맞춘다. Date 또는 'yyyyMMdd'·'yyyy-MM-dd' 문자열을 받는다. */
  function normDate(v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') {
      if (isNaN(v.getTime())) return '';
      return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
    }
    var s = String(v).trim();
    var m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
    return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
  }

  /** 한국 종목코드는 6자리로 맞춘다(시트가 숫자로 바꿔 앞자리 0을 지우는 경우 대비). */
  function normCode(market, code) {
    var s = String(code === null || code === undefined ? '' : code).trim().toUpperCase();
    if (market === 'KR' && /^\d+$/.test(s) && s.length < 6) s = ('000000' + s).slice(-6);
    return s;
  }

  function gfSymbol(market, exchange, code) {
    var c = normCode(market, code);
    var ex = String(exchange || '').trim().toUpperCase();
    if (!ex) ex = market === 'KR' ? 'KRX' : '';
    return ex ? ex + ':' + c : c;
  }

  function mean(arr) {
    if (!arr.length) return null;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  /** 끝에서 offset만큼 앞에서 끝나는 n일 이동평균. 데이터가 모자라면 null. */
  function smaAt(values, n, offset) {
    offset = offset || 0;
    var end = values.length - offset;
    if (n <= 0 || end - n < 0) return null;
    var w = values.slice(end - n, end);
    for (var i = 0; i < w.length; i++) if (w[i] === null) return null;
    return mean(w);
  }

  /** 분할·병합 보정: ratio = 기업행위 후 주식 수 / 전 주식 수 (5:1 분할이면 5). 그 날짜 이전 가격을 ratio로 나눈다. */
  function adjustForActions(hist, actions) {
    var acts = (actions || []).filter(function (a) { return a && a.date && toNum(a.ratio) > 0; });
    return hist.map(function (r) {
      var f = 1;
      for (var i = 0; i < acts.length; i++) if (r.date < acts[i].date) f *= toNum(acts[i].ratio);
      if (f === 1) return r;
      var dv = function (x) { return x === null || x === undefined ? null : x / f; };
      return {
        date: r.date,
        close: dv(r.close), high: dv(r.high), low: dv(r.low),
        volume: r.volume === null || r.volume === undefined ? null : r.volume * f
      };
    });
  }

  /** 날짜순 정렬 + 같은 날짜 중복 제거(나중 행 우선). */
  function cleanHistory(rows) {
    var byDate = {};
    rows.forEach(function (r) { if (r.date) byDate[r.date] = r; });
    return Object.keys(byDate).sort().map(function (d) { return byDate[d]; });
  }

  /**
   * 진입 조건(추세 템플릿 V003 + 거래량 유입 해석).
   * hist: [{date, close, volume}] 날짜 오름차순, 마지막 행이 판정일.
   * opts: high52(GOOGLEFINANCE 값, 없으면 이력 250일 최고 종가), athManual, 문턱값들.
   * 결과 값: true / false / null(판정 불가).
   */
  function evalEntry(hist, opts) {
    opts = opts || {};
    var nearHigh = opts.nearHigh || 0.75, athMin = opts.athMin || 0.70;
    var rise = opts.riseLookback || 21, volMult = opts.volMult || 1.5, volN = opts.volLookback || 20;
    var closes = hist.map(function (r) { return toNum(r.close); });
    var vols = hist.map(function (r) { return toNum(r.volume); });
    var last = closes.length ? closes[closes.length - 1] : null;
    var checks = {}, notes = [];

    // ① 52주 고점 대비
    var h52 = toNum(opts.high52);
    if (h52 === null && closes.length >= 250) h52 = Math.max.apply(null, closes.slice(-250).filter(function (x) { return x !== null; }));
    checks.near52 = (last === null || h52 === null) ? null : last >= h52 * nearHigh;

    // ② 200일선 1개월 상승
    var s200 = smaAt(closes, 200, 0), s200prev = smaAt(closes, 200, rise);
    checks.sma200Rising = (s200 === null || s200prev === null) ? null : s200 > s200prev;

    // ③ 150일선 > 200일선
    var s150 = smaAt(closes, 150, 0);
    checks.sma150Above200 = (s150 === null || s200 === null) ? null : s150 > s200;

    // ④ 사상 최고가 대비. 수동 값이 없으면 보유 이력의 최고가를 쓰되, 부분 이력이라는 점을 반영한다:
    //    부분 이력 최고가 ≤ 실제 최고가이므로 '조건 미충족'은 확정이지만 '충족'은 확정할 수 없다.
    var athM = toNum(opts.athManual);
    if (last === null) checks.nearAth = null;
    else if (athM !== null) checks.nearAth = last >= Math.max(athM, last) * athMin;
    else {
      var known = closes.filter(function (x) { return x !== null; });
      var partialMax = known.length ? Math.max.apply(null, known) : null;
      if (partialMax === null) checks.nearAth = null;
      else if (last < partialMax * athMin) checks.nearAth = false;
      else { checks.nearAth = null; notes.push('사상 최고가 미확인(부분 이력)'); }
    }

    // ⑤ 거래량 유입
    var vToday = vols.length ? vols[vols.length - 1] : null;
    var vAvg = smaAt(vols, volN, 1);
    checks.volSurge = (vToday === null || vAvg === null || vAvg <= 0) ? null : vToday >= vAvg * volMult;

    var vals = Object.keys(checks).map(function (k) { return checks[k]; });
    var entry;
    if (vals.indexOf(false) >= 0) entry = false;
    else if (vals.indexOf(null) >= 0) entry = null;
    else entry = true;
    if (closes.length < 200 + rise) notes.push('이력 ' + closes.length + '일(200일선 판정에 ' + (200 + rise) + '일 필요)');
    return { entry: entry, checks: checks, notes: notes, last: last, sma200: s200, sma150: s150, high52: h52 };
  }

  /**
   * 재알림 규칙(G09). state: {everAlerted, offCount}.
   * 조건이 처음 켜지면 알림. 그 뒤에는 조건이 cooldown 거래일 이상 꺼져 있다가 다시 켜질 때만 알림.
   * 판정 불가(null)인 날은 꺼진 날로 세지 않는다.
   */
  function entryAlertDecision(state, entryNow, cooldown) {
    var s = { everAlerted: !!(state && state.everAlerted), offCount: (state && toNum(state.offCount)) || 0 };
    var wasOn = !!(state && state.entryNow === true);
    if (entryNow === true) {
      var alert = !wasOn && (!s.everAlerted || s.offCount >= cooldown);
      return { alert: alert, state: { everAlerted: s.everAlerted || alert, offCount: 0, entryNow: true } };
    }
    if (entryNow === false) return { alert: false, state: { everAlerted: s.everAlerted, offCount: s.offCount + 1, entryNow: false } };
    return { alert: false, state: { everAlerted: s.everAlerted, offCount: s.offCount, entryNow: null } };
  }

  function stopTouched(price, stop) {
    var p = toNum(price), s = toNum(stop);
    return p !== null && s !== null && s > 0 && p <= s;
  }

  /** "HH:mm" 문자열과 요일(1=월~7=일)로 장중 여부 판단. 휴장일은 시세 시각(tradetime)으로 따로 거른다. */
  function isSessionOpen(market, weekday, hhmm) {
    var sess = APP.SESSION[market];
    if (!sess || weekday >= 6) return false;
    return hhmm >= sess.open && hhmm <= sess.close;
  }

  // ---------- 점수(2단계에서 데이터와 연결) ----------

  /** 배당·자사주가 확인된 0이면 false(0점), 값이 없으면 null(N/A). 순이익이 0 이하이면 비율이 정의되지 않으므로 null. */
  function payoutRatioCond(totalPayout, netIncome, threshold) {
    var p = toNum(totalPayout), ni = toNum(netIncome);
    if (p === null) return null;
    if (p === 0) return false;
    if (ni === null || ni <= 0) return null;
    return p / ni >= threshold;
  }

  /** 최근 3년 연속 주주환원 유지·증가. series: 오래된 순 [y-3, y-2, y-1, y]. */
  function payoutSustainCond(series) {
    var s = (series || []).map(toNum);
    if (s.length < 4 || s.slice(-4).some(function (x) { return x === null; })) return null;
    s = s.slice(-4);
    if (s[3] === 0) return false;
    return s[1] >= s[0] && s[2] >= s[1] && s[3] >= s[2];
  }

  function quantile(sortedAsc, q) {
    var n = sortedAsc.length;
    if (!n) return null;
    var pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
  }

  /** 현재 배수가 자기 연도별 값 중 하위 q 이내인가. 음수·0 배수(적자)는 계산 불가 → null. */
  function lowInOwnHistoryCond(current, history, q, minN) {
    var c = toNum(current);
    if (c === null || c <= 0) return null;
    var h = (history || []).map(toNum).filter(function (x) { return x !== null && x > 0; }).sort(function (a, b) { return a - b; });
    if (h.length < (minN || 5)) return null;
    return c <= quantile(h, q);
  }

  /**
   * 분류별 점수. cats: {분류명: [true|false|null, ...]}.
   * 소계 = 충족 ÷ 판정 가능, 총점 = 판정 가능한 분류 소계의 평균 × 100.
   * 순위 자격: 모든 분류 1개 이상 판정 + 전체 판정 수 ≥ minJudged.
   */
  function scoreCategories(cats, minJudged) {
    var names = Object.keys(cats), sub = {}, judgedTotal = 0, condTotal = 0, okAll = true, subs = [];
    names.forEach(function (k) {
      var arr = cats[k], judged = 0, met = 0;
      arr.forEach(function (v) { condTotal++; if (v === true || v === false) { judged++; if (v) met++; } });
      judgedTotal += judged;
      if (judged === 0) { okAll = false; sub[k] = null; }
      else { sub[k] = met / judged; subs.push(sub[k]); }
    });
    var eligible = okAll && judgedTotal >= minJudged;
    var total = subs.length ? Math.round(mean(subs) * 1000) / 10 : null;
    return { subtotals: sub, total: total, judged: judgedTotal, conditions: condTotal, eligible: eligible };
  }

  /** 금융업 판정(X05). KR: KSIC 64~66, 단 지주회사(64992)는 금융지주회사 목록에 있을 때만. US: SIC 6000~6499. */
  function isFinancial(market, industryCode, isFinancialHolding) {
    var c = String(industryCode || '').trim();
    if (market === 'KR') {
      if (!/^6[456]/.test(c)) return false;
      if (c.indexOf('64992') === 0) return !!isFinancialHolding;
      return true;
    }
    var sic = toNum(c);
    return sic !== null && sic >= 6000 && sic <= 6499;
  }

  /** 한국 누적 보고(1분기, 반기 누적, 3분기 누적, 연간)를 분기 단독 값으로. */
  function krQuartersFromCumulative(q1, h1, m9, fy) {
    var a = [q1, h1, m9, fy].map(toNum);
    return {
      q1: a[0],
      q2: (a[1] === null || a[0] === null) ? null : a[1] - a[0],
      q3: (a[2] === null || a[1] === null) ? null : a[2] - a[1],
      q4: (a[3] === null || a[2] === null) ? null : a[3] - a[2]
    };
  }

  /** 미국 10-K에만 있는 4분기 = 연간 − 1~3분기. */
  function usQ4(fy, q1, q2, q3) {
    var a = [fy, q1, q2, q3].map(toNum);
    if (a.some(function (x) { return x === null; })) return null;
    return a[0] - a[1] - a[2] - a[3];
  }

  function ttm(last4) {
    var a = (last4 || []).map(toNum);
    if (a.length !== 4 || a.some(function (x) { return x === null; })) return null;
    return a[0] + a[1] + a[2] + a[3];
  }

  /** 섹터별 신고가 부근 비율(R031). rows: [{sector, near: true|false|null}] */
  function sectorRatios(rows, minSample) {
    var g = {};
    rows.forEach(function (r) {
      if (!r.sector || (r.near !== true && r.near !== false)) return;
      g[r.sector] = g[r.sector] || { n: 0, k: 0 };
      g[r.sector].n++; if (r.near) g[r.sector].k++;
    });
    var out = {};
    Object.keys(g).forEach(function (s) {
      out[s] = { n: g[s].n, k: g[s].k, ratio: g[s].n >= minSample ? g[s].k / g[s].n : null, sampleShort: g[s].n < minSample };
    });
    return out;
  }

  // ---------- 날짜 ----------
  function ymdToUTC(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function utcToYmd(t) { var d = new Date(t); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }
  function addDays(s, n) { return utcToYmd(ymdToUTC(s) + n * 86400000); }
  function nextBusinessDay(s) {
    var t = ymdToUTC(s);
    while ([0, 6].indexOf(new Date(t).getUTCDay()) >= 0) t += 86400000;
    return utcToYmd(t);
  }

  /** 12월 결산 기준 법정 기한과 갱신 시점(X03). year = 기한이 속한 해. */
  function reviewSchedule(year) {
    var ends = { annual: (year - 1) + '-12-31', q1: year + '-03-31', q2: year + '-06-30', q3: year + '-09-30' };
    var out = {};
    Object.keys(ends).forEach(function (k) {
      var e = ends[k], isA = k === 'annual';
      out[k] = {
        kr: nextBusinessDay(addDays(e, isA ? 90 : 45)),
        us1: nextBusinessDay(addDays(e, isA ? 75 : 40)),
        us2: addDays(nextBusinessDay(addDays(e, isA ? 90 : 45)), 7)
      };
    });
    return out;
  }

  // ---------- 외부 응답 해석 ----------
  /** 인증키 정리: 앞뒤·중간 공백과 줄바꿈 제거, Encoding 키(%가 있음)면 풀어서 원본으로. */
  function normalizeKey(k) {
    var s = String(k || '').replace(/\s+/g, '');
    if (s.indexOf('%') >= 0) { try { s = decodeURIComponent(s); } catch (e) { /* 그대로 둠 */ } }
    return s;
  }

  /** 화면에 보여 줄 키 요약(키 전체는 보이지 않음). */
  function describeKey(k) {
    var s = String(k || '');
    return {
      length: s.length,
      head: s.slice(0, 4), tail: s.slice(-4),
      hasPercent: s.indexOf('%') >= 0, hasSpace: /\s/.test(s),
      kind: /^[0-9a-f]+$/i.test(s) ? '영문·숫자만(16진수)' : (/^[A-Za-z0-9+\/=]+$/.test(s) ? 'Decoding 형식(+ / = 포함 가능)' : '그 밖의 문자 포함')
    };
  }

  /** 공공데이터포털 오류 응답을 쉬운 말로. */
  function explainPortalError(status, text) {
    var code = '', msg = '';
    try {
      var j = JSON.parse(text), h = j && j.OpenAPI_ServiceResponse && j.OpenAPI_ServiceResponse.cmmMsgHeader;
      if (h) { code = String(h.returnReasonCode || ''); msg = String(h.errMsg || ''); }
    } catch (e) {
      var m = String(text || '').match(/<returnReasonCode>(\d+)<\/returnReasonCode>/); if (m) code = m[1];
      var m2 = String(text || '').match(/<errMsg>([^<]+)<\/errMsg>/); if (m2) msg = m2[1];
    }
    var hint = {
      '30': '등록되지 않은 인증키예요. 개발계정 상세 화면의 "일반 인증키(Decoding)"를 다시 복사해 ②로 저장하고, 포털 미리보기에서도 같은 오류인지 확인해 주세요.',
      '20': '이 API에 대한 활용 승인이 없거나 접근이 거부됐어요. 활용신청 현황에서 "금융위원회_주식시세정보" 승인 여부를 확인해 주세요.',
      '22': '하루 호출 한도를 넘었어요. 내일 다시 실행해 주세요.',
      '12': 'API 주소가 바뀌었거나 없어졌어요. Claude에게 알려 주세요.',
      '10': '요청 형식 오류예요. Claude에게 알려 주세요.'
    }[code] || '포털 응답을 그대로 보여 드려요.';
    return { status: status, code: code, msg: msg, hint: hint };
  }

  /** 금융위원회 API 응답에서 행 배열 꺼내기(행이 1개면 객체로 오는 경우 대비). */
  function parseFscItems(json) {
    var body = json && json.response && json.response.body;
    var it = body && body.items && body.items.item;
    if (!it) return [];
    return Array.isArray(it) ? it : [it];
  }

  function fscItemToRow(it) {
    return {
      date: normDate(it.basDt), market: 'KR', code: normCode('KR', it.srtnCd),
      close: toNum(it.clpr), volume: toNum(it.trqu), high: toNum(it.hipr), low: toNum(it.lopr), source: 'FSC'
    };
  }

  // ---------- 종가 기준 손절(v0.2.0) ----------
  /** '추세형'/'가치형'(영문 trend/value도 허용) → 'trend'/'value', 그 밖은 null(미지정). */
  function normStopType(v) {
    var s = String(v || '').trim().toLowerCase();
    if (s === '가치형' || s === 'value') return 'value';
    if (s === '추세형' || s === 'trend') return 'trend';
    return null;
  }

  /**
   * state: {breachDate:'yyyy-MM-dd'|'', breachStop:number|null}
   * 결과 kind: BREACH(처음 충족) / REMINDER(충족 뒤 매도 기록 없음) / STOP_CHANGED(충족 뒤 손절가 변경) / null
   * 충족한 날 이후에는 종가가 회복돼도 규칙상 매도 대상이므로 계속 확인 알림을 보낸다.
   */
  function stopDecision(state, close, stop, today) {
    var bd = state && state.breachDate ? state.breachDate : '';
    var bs = state ? toNum(state.breachStop) : null;
    var st = toNum(stop), c = toNum(close);
    if (st === null || c === null) return { kind: null, state: { breachDate: bd, breachStop: bs } };
    if (bd && bs !== null && st !== bs) {
      var again = stopTouched(c, st);
      return { kind: 'STOP_CHANGED', prevStop: bs, retouched: again, state: { breachDate: again ? today : '', breachStop: again ? st : null } };
    }
    if (bd) {
      if (bd === today) return { kind: null, state: { breachDate: bd, breachStop: bs } };   // 같은 날 다시 실행
      return { kind: 'REMINDER', recovered: c > st, state: { breachDate: bd, breachStop: bs } };
    }
    if (stopTouched(c, st)) return { kind: 'BREACH', state: { breachDate: today, breachStop: st } };
    return { kind: null, state: { breachDate: '', breachStop: null } };
  }

  /** 가치 기준일 뒤에 정기 보고서 갱신 시점(한국 법정 기한, 미국 2차)이 지났으면 재계산 필요. */
  function valuationStale(market, asOf, today) {
    if (!asOf || !today) return true;
    var y0 = +asOf.slice(0, 4), y1 = +today.slice(0, 4);
    for (var y = y0; y <= y1 + 1; y++) {
      var sch = reviewSchedule(y);
      for (var k in sch) {
        var d = market === 'KR' ? sch[k].kr : sch[k].us2;
        if (d > asOf && d <= today) return true;
      }
    }
    return false;
  }

  // ---------- 손절가 자동 상향(v0.4.0) ----------
  /**
   * 단순 평균 ATR: 마지막 n개 진폭(TR)의 평균. TR = max(고가−저가, |고가−전일 종가|, |저가−전일 종가|).
   * 마지막 n+1행 모두에 고가·저가·종가가 있어야 계산한다(없으면 null). hist는 날짜 오름차순.
   */
  function atr(hist, n) {
    if (!hist || hist.length < n + 1) return null;
    var w = hist.slice(-(n + 1)), sum = 0;
    for (var i = 0; i < w.length; i++) {
      if (toNum(w[i].close) === null) return null;
      if (i > 0 && (toNum(w[i].high) === null || toNum(w[i].low) === null)) return null;
    }
    for (var j = 1; j < w.length; j++) {
      var h = toNum(w[j].high), l = toNum(w[j].low), pc = toNum(w[j - 1].close);
      sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
    return sum / n;
  }

  /** 한국거래소 호가 단위(2023-01-25 개편, 유가·코스닥 공통). */
  function krTick(p) {
    if (p < 2000) return 1;
    if (p < 5000) return 5;
    if (p < 20000) return 10;
    if (p < 50000) return 50;
    if (p < 200000) return 100;
    if (p < 500000) return 500;
    return 1000;
  }

  /** 손절가는 호가 단위로 내림(한국) 또는 센트 단위로 내림(미국). */
  function roundStop(market, x) {
    if (x === null || !isFinite(x)) return null;
    if (market === 'KR') { var t = krTick(x); return Math.floor(x / t + 1e-9) * t; }
    return Math.floor(x * 100 + 1e-6) / 100;
  }

  /**
   * 손절가 상향 판단. opts: {hist, today, stop, breachDate, market, n, mult}
   * 오늘 종가가 이력 마지막 행이고, 손절 조건 충족 상태가 아니며, 후보(종가 − mult×ATR)가 지금 손절가보다 높을 때만 올린다.
   */
  function raiseStopDecision(opts) {
    var hist = opts.hist || [], last = hist.length ? hist[hist.length - 1] : null;
    var stop = toNum(opts.stop), n = opts.n || 22, mult = opts.mult || 3;
    if (!last || last.date !== opts.today) return { raise: false, reason: '오늘 가격 없음' };
    if (opts.breachDate) return { raise: false, reason: '손절 조건 충족 상태' };
    if (stop === null) return { raise: false, reason: '손절가 없음' };
    var a = atr(hist, n);
    if (a === null) return { raise: false, reason: '고가·저가 이력 부족(ATR' + n + ' 계산 불가)' };
    var close = toNum(last.close), cand = roundStop(opts.market, close - mult * a);
    if (cand === null || cand <= stop) return { raise: false, reason: '후보 ' + cand + ' ≤ 지금 ' + stop, atr: a, candidate: cand };
    return { raise: true, newStop: cand, prevStop: stop, atr: a, close: close, candidate: cand };
  }

  /** 주소에 들어간 API 키 값을 가린다(로그·오류 메시지·메일 공통, G18). */
  function maskKeys(x) { return String(x === null || x === undefined ? '' : x).replace(/(crtfc_key|serviceKey|key)=[^&\s"']+/gi, '$1=***'); }

  /**
   * 분할·권리락 의심(G07): 전일 대비 하락률이 시장 한도를 넘으면 true.
   * 한국은 가격제한폭 ±30%라 종가끼리 30% 넘게 빠질 수 없으므로, 그 이상이면 기업행위 미입력으로 본다.
   * 미국은 제한폭이 없어 35% 이상 급락을 '확인 필요'로만 표시한다(판정은 그대로).
   */
  function suspectAction(market, prevClose, close) {
    var p = toNum(prevClose), c = toNum(close);
    if (p === null || c === null || p <= 0) return false;
    var chg = c / p - 1;
    return market === 'KR' ? chg < -0.30 - 1e-9 : chg <= -0.35;
  }

  /** 대상 전부가 같은 예전 날짜 시세면 휴장일로 본다. stale: [{code, date}] */
  function looksHoliday(stale, total) {
    if (!stale.length || stale.length !== total) return false;
    var d = stale[0].date;
    return !!d && stale.every(function (x) { return x.date === d; });
  }

  function pct(a, b) { return (a === null || b === null || !b) ? null : (a / b - 1) * 100; }
  function fmtPct(x) { return x === null ? 'N/A' : (x >= 0 ? '+' : '') + (Math.round(x * 10) / 10) + '%'; }
  function fmtNum(x) { return x === null || x === undefined ? 'N/A' : String(Math.round(x * 100) / 100); }

  /**
   * 손절 알림 문안. info: {kind, name, code, market, type('trend'|'value'|null), close, stop, breachDate,
   *   recovered, prevStop, retouched, sma200, high52, valuation:{base, currency, asOf}|null, stale}
   */
  function buildStopMessage(info) {
    var nm = (info.name || info.code) + ' (' + info.market + ':' + info.code + ')';
    var typeLabel = info.type === 'value' ? '가치형' : '추세형';
    var lines = [], subject;
    if (info.kind === 'BREACH') subject = '[손절 조건 충족 · ' + typeLabel + '] ' + nm + ' 종가 ' + fmtNum(info.close) + ' ≤ 손절가 ' + fmtNum(info.stop);
    else if (info.kind === 'REMINDER') subject = '[손절 미실행 확인 · ' + typeLabel + '] ' + nm + ' — ' + info.breachDate + ' 충족 후 매도 기록 없음';
    else if (info.kind === 'APPROACH') subject = '[손절선 접근 · ' + typeLabel + '] ' + nm + ' 종가 ' + fmtNum(info.close) + ' / 손절가 ' + fmtNum(info.stop);   // v0.9.0
    else subject = '[손절가 변경 감지] ' + nm + ' ' + fmtNum(info.prevStop) + ' → ' + fmtNum(info.stop);

    lines.push('■ 기술적 판단');
    lines.push('· 종가 ' + fmtNum(info.close) + ' / 손절가 ' + fmtNum(info.stop) + ' (손절가 대비 ' + fmtPct(pct(info.close, info.stop)) + ')');
    lines.push('· 200일선 대비 ' + fmtPct(pct(info.close, info.sma200)) + ' · 52주 고점 대비 ' + fmtPct(pct(info.close, info.high52)));
    if (info.kind === 'BREACH') lines.push('· 규칙: 다음 거래일 시가에 매도(매수 때 정한 규칙). 매도 후 holdings에 기록해 주세요.');
    if (info.kind === 'REMINDER') lines.push('· 손절 조건은 ' + info.breachDate + '에 충족됐어요.' + (info.recovered ? ' 오늘 종가는 손절가 위로 올라왔지만, 규칙상 매도 대상은 그대로예요.' : ''));
    if (info.kind === 'STOP_CHANGED') lines.push('· 손절 조건 충족 뒤 손절가가 바뀌었어요. 사후 변경으로 기록에 남깁니다.' + (info.retouched ? ' 새 손절가로도 조건 충족 상태예요.' : ''));
    if (info.kind === 'APPROACH') lines.push('· 손절가까지 ' + (info.atr ? fmtNum(info.atr) + '(ATR) 기준 ' + fmtNum(info.apprK) + '배 이내 — 하루 이틀 움직임으로 닿을 수 있는 거리예요. 증권사 예약 주문을 확인해 주세요.' : '거리 확인 필요'));
    if (info.firstOnly) lines.push('· 이 메일은 접근(또는 도달)이 처음 시작될 때 한 번만 와요. 이후 도달·미실행·손절가 변경·자동 상향은 대시보드 알림 기록에만 보여요.');
    if (!info.type) lines.push('· 손절 유형이 비어 있어 추세형으로 처리했어요. holdings의 stop_method를 골라 주세요.');

    if (info.type === 'value') {
      lines.push('');
      lines.push('■ 가치 참고 (판정에 쓰지 않음)');
      var v = info.valuation;
      if (!v || v.base === null) lines.push('· 가치 미산출 — Claude에게 "' + (info.name || info.code) + ' 가치형 등록"을 요청하면 기준값을 기록해요. 금융업은 가치평가를 지원하지 않아요.');
      else lines.push('· 기준값 ' + fmtNum(v.base) + (v.currency ? ' ' + v.currency : '') + ' (기준일 ' + v.asOf + ', 기준 시나리오이며 기대값 아님) → 현재가는 기준값 대비 ' + fmtPct(pct(info.close, v.base)) +
        (info.stale ? ' · 기준일 뒤 정기 실적이 나와 재계산이 필요해요' : ''));
    }
    lines.push('');
    lines.push('이 프로그램은 주문하지 않아요. 매매는 직접 해 주세요.');
    return { subject: subject, body: lines.join('\n') };
  }

  /** run_log 행(ts, job, status) 중 since(yyyy-MM-dd) 이후를 작업·상태별로 센다. */
  function summarizeRunLog(rows, since) {
    var by = {}, total = { OK: 0, ERROR: 0, SKIP: 0 }, lastOk = '';
    (rows || []).forEach(function (r) {
      var d = normDate(r.ts);
      if (!d || d < since) return;
      var st = String(r.status || ''), job = String(r.job || '');
      by[job] = by[job] || { OK: 0, ERROR: 0, SKIP: 0 };
      if (by[job][st] !== undefined) { by[job][st]++; total[st]++; }
      if (st === 'OK') {
        var ts = Object.prototype.toString.call(r.ts) === '[object Date]' ? d : String(r.ts);
        if (ts > lastOk) lastOk = ts;
      }
    });
    return { byJob: by, total: total, lastOk: lastOk, healthy: total.ERROR === 0 && total.OK > 0 };
  }

  return {
    normalizeKey: normalizeKey, describeKey: describeKey, explainPortalError: explainPortalError,
    summarizeRunLog: summarizeRunLog,
    normStopType: normStopType, stopDecision: stopDecision, valuationStale: valuationStale, buildStopMessage: buildStopMessage,
    toNum: toNum, normDate: normDate, normCode: normCode, gfSymbol: gfSymbol, smaAt: smaAt,
    adjustForActions: adjustForActions, cleanHistory: cleanHistory, evalEntry: evalEntry,
    entryAlertDecision: entryAlertDecision, stopTouched: stopTouched, isSessionOpen: isSessionOpen,
    payoutRatioCond: payoutRatioCond, payoutSustainCond: payoutSustainCond, quantile: quantile,
    lowInOwnHistoryCond: lowInOwnHistoryCond, scoreCategories: scoreCategories, isFinancial: isFinancial,
    krQuartersFromCumulative: krQuartersFromCumulative, usQ4: usQ4, ttm: ttm, sectorRatios: sectorRatios,
    addDays: addDays, nextBusinessDay: nextBusinessDay, reviewSchedule: reviewSchedule,
    parseFscItems: parseFscItems, fscItemToRow: fscItemToRow,
    atr: atr, krTick: krTick, roundStop: roundStop, raiseStopDecision: raiseStopDecision,
    maskKeys: maskKeys, suspectAction: suspectAction, looksHoliday: looksHoliday,
    isTrue: function (v) { return String(v).trim().toUpperCase() !== 'FALSE' && v !== false; }
  };
})();

// ============================================================
// 3. 시트 도우미
// ============================================================

function ss_() { return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(props_().getProperty('MAIN_ID')); }
function props_() { return PropertiesService.getScriptProperties(); }

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('시트가 없습니다: ' + name + ' — 메뉴에서 "초기 설정"을 먼저 실행하세요.');
  return sh;
}

/** 머리글 기준으로 행을 객체 배열로 읽는다. 각 객체에 _row(시트 행 번호)를 붙인다. */
function readTable_(name) {
  var sh = sheet_(name), values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var head = values[0].map(String);
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r.join('') === '') continue;
    var o = { _row: i + 1 };
    head.forEach(function (h, j) { o[h] = r[j]; });
    out.push(o);
  }
  return out;
}

function appendRows_(sheet, rows) {
  if (!rows.length) return;
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function getSetting_(key, def) {
  var rows = readTable_('settings');
  for (var i = 0; i < rows.length; i++) if (rows[i].key === key) {
    var v = rows[i].value;
    if (v === '' || v === null) return def;
    var n = Lib.toNum(v);
    return (typeof def === 'number' && n !== null) ? n : v;
  }
  return def;
}

function setSetting_(key, value) {
  var sh = sheet_('settings'), rows = readTable_('settings');
  for (var i = 0; i < rows.length; i++) if (rows[i].key === key) { sh.getRange(rows[i]._row, 2).setValue(value); return; }
  appendRows_(sh, [[key, value, '']]);
}

function nowLocal_(market, fmt) { return Utilities.formatDate(new Date(), APP.TZ[market], fmt); }
function todayLocal_(market) { return nowLocal_(market, 'yyyy-MM-dd'); }

function log_(job, status, detail, ms) {
  try {
    appendRows_(sheet_('run_log'), [[nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss'), job, status, Lib.maskKeys(detail).slice(0, 500), ms || '']]);
  } catch (e) { console.error('run_log 기록 실패', e); }
}

/** 작업 실행 + 기록. 실패하면 기록한 뒤 오류를 다시 던져 구글의 "실행 실패 알림 메일"이 오게 한다. */
function runJob_(job, fn, quiet) {
  var t0 = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) {                 // 다른 작업이 시트를 쓰는 중이면 겹치지 않게
    log_(job, 'SKIP', '다른 작업 실행 중이라 건너뜀');
    return '건너뜀(다른 작업 실행 중)';
  }
  try {
    var detail = fn();
    if (!quiet) log_(job, 'OK', detail, Date.now() - t0);
    setSetting_('LAST_SUCCESS', job + ' @ ' + nowLocal_('KR', 'yyyy-MM-dd HH:mm'));
    return detail;
  } catch (e) {
    log_(job, 'ERROR', e && e.stack ? e.stack : e, Date.now() - t0);
    throw new Error(Lib.maskKeys(e && e.message ? e.message : e));   // 구글 실패 메일에도 키가 안 남게(G18)
  } finally {
    lock.releaseLock();
  }
}

function historySheet_() {
  var id = props_().getProperty('HISTORY_ID');
  if (!id) throw new Error('가격 이력 파일이 없습니다 — "초기 설정"을 먼저 실행하세요.');
  return SpreadsheetApp.openById(id).getSheetByName(APP.HISTORY_SHEET);
}

// ============================================================
// 4. 메뉴·초기 설정·트리거
// ============================================================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('종목감시')
    .addItem('① 초기 설정(시트 만들기)', 'setup')
    .addItem('② 공공데이터 API 키 저장', 'saveDataGoKrKey')
    .addItem('②-1 공공데이터 키 점검(시험 호출 1회)', 'checkDataGoKrKey')
    .addItem('③ T3 자가진단(GOOGLEFINANCE 읽기)', 'selfTestGoogleFinance')
    .addItem('④ 한국 과거 가격 채우기', 'backfillKR')
    .addItem('⑤ 붙여 넣은 과거 가격 가져오기(backfill_inbox)', 'importBackfill')
    .addSeparator()
    .addItem('지금 한국 장 마감 판정 실행', 'dailyKR')
    .addItem('지금 미국 장 마감 판정 실행', 'dailyUS')
    .addItem('주간 정상 작동 메일 지금 보내기', 'weeklyHeartbeat')
    .addSeparator()
    .addItem('⑥ 자동 실행(트리거) 설치', 'installTriggers')
    .addToUi();
  SpreadsheetApp.getUi().createMenu('재무·점수')
    .addItem('⑦ DART 인증키 저장', 'saveDartKey')
    .addItem('⑦-1 SEC 연락 이메일 저장(미국 점검용, 선택)', 'saveSecEmail')
    .addItem('⑦-2 Gemini API 키 저장(AI 정성·요약용, 선택)', 'saveGeminiKey')
    .addItem('⑦-3 Gemini 연결 테스트', 'testGeminiKey')
    .addItem('⑧ 재무 연결 점검(T1 한국 · T2 미국)', 'checkFundConnections')
    .addItem('⑨ 한국 재무 수집·점수 시작', 'startFundKR')
    .addItem('⑩ 미국 점수 가져오기(GitHub)', 'importUSMenu')
    .addSeparator()
    .addItem('진행 상황 보기', 'showFundStatus')
    .addItem('점수만 다시 계산(문턱을 바꿨을 때)', 'rescoreKR')
    .addItem('한국 점수 스냅숏 지금 저장(scores_history)', 'snapshotScoresKRMenu')
    .addItem('수집 멈추기', 'stopFund')
    .addToUi();
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  props_().setProperty('MAIN_ID', ss.getId());
  Object.keys(APP.SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var head = APP.SHEETS[name];
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    (APP.TEXT_COLUMNS[name] || []).forEach(function (col) {
      var j = head.indexOf(col);
      if (j >= 0 && sh.getMaxRows() > 1) sh.getRange(2, j + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    });
  });
  // 손절 유형 드롭다운(보유 등록 때 고름)
  var hsh = ss.getSheetByName('holdings'), sj = APP.SHEETS.holdings.indexOf('stop_method') + 1;
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(APP.STOP_TYPES, true).setAllowInvalid(false).build();
  if (hsh.getMaxRows() > 1) hsh.getRange(2, sj, hsh.getMaxRows() - 1, 1).setDataValidation(rule);
  hsh.getRange(1, sj).setNote('보유 등록 때 고르세요.\n추세형: 손절 알림에 기술적 판단만\n가치형: 기술적 판단 + 기준값 참고 1줄(판정에는 쓰지 않음)\n둘 다 종가 ≤ 손절가면 다음 거래일 시가 매도가 규칙');
  // 기본 설정값(이미 있는 값은 건드리지 않음)
  var existing = readTable_('settings').map(function (r) { return r.key; });
  var add = APP.DEFAULT_SETTINGS.filter(function (r) { return existing.indexOf(r[0]) < 0; });
  appendRows_(sheet_('settings'), add);
  // 가격 이력은 별도 파일(시트 용량 분리, X11)
  if (!props_().getProperty('HISTORY_ID')) {
    var hist = SpreadsheetApp.create('종목감시_가격이력');
    var hs = hist.getSheets()[0];
    hs.setName(APP.HISTORY_SHEET);
    hs.getRange(1, 1, 1, APP.HISTORY_HEADER.length).setValues([APP.HISTORY_HEADER]).setFontWeight('bold');
    hs.setFrozenRows(1);
    hs.getRange('A:A').setNumberFormat('@');
    hs.getRange('C:C').setNumberFormat('@');
    props_().setProperty('HISTORY_ID', hist.getId());
  }
  var s1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  log_('setup', 'OK', 'v' + APP.VERSION + ' 이력 파일 ' + props_().getProperty('HISTORY_ID'));
  SpreadsheetApp.getUi().alert('초기 설정 완료 (v' + APP.VERSION + ').\n가격 이력 파일 "종목감시_가격이력"도 드라이브에 만들었어요.');
}

function saveDataGoKrKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('공공데이터포털 인증키', '공공데이터포털 마이페이지의 "일반 인증키(Decoding)"를 붙여 넣으세요.\n키는 시트가 아니라 이 스크립트의 비공개 속성에 저장돼요.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = Lib.normalizeKey(r.getResponseText());
  if (!key) return;
  props_().setProperty('DATA_GO_KR_KEY', key);
  var d = Lib.describeKey(key);
  ui.alert('저장했어요. (길이 ' + d.length + '자, 앞 ' + d.head + ' … 뒤 ' + d.tail + ')\n포털 화면의 키와 앞뒤 글자가 같은지 확인해 주세요.');
}

/** 금융위원회 시세 호출: V2 → 예전 주소 순서로, 키 미등록(30)일 때만 다음 주소를 시도한다. */
function fscFetch_(key, query) {
  var last = null;
  for (var i = 0; i < APP.FSC_PRICE_URLS.length; i++) {
    var url = APP.FSC_PRICE_URLS[i] + '?serviceKey=' + encodeURIComponent(key) + '&resultType=json&' + query;
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    last = { resp: resp, version: i === 0 ? 'V2' : 'V1' };
    if (resp.getResponseCode() === 200) return last;
    if (Lib.explainPortalError(resp.getResponseCode(), resp.getContentText()).code !== '30') return last;
  }
  return last;
}

/** 저장된 키를 요약해 보여 주고, 삼성전자 최근 10일로 시험 호출 1회를 한다. */
function checkDataGoKrKey() {
  var ui = SpreadsheetApp.getUi();
  var raw = props_().getProperty('DATA_GO_KR_KEY');
  if (!raw) { ui.alert('저장된 키가 없어요. 메뉴 ②로 먼저 저장해 주세요.'); return; }
  var key = Lib.normalizeKey(raw), d = Lib.describeKey(key);
  var end = todayLocal_('KR').replace(/-/g, ''), begin = Lib.addDays(todayLocal_('KR'), -10).replace(/-/g, '');
  var f = fscFetch_(key, 'numOfRows=3&pageNo=1&beginBasDt=' + begin + '&endBasDt=' + end + '&likeSrtnCd=005930');
  var resp = f.resp, code = resp.getResponseCode(), text = resp.getContentText();
  var lines = ['■ 저장된 키: 길이 ' + d.length + '자, 앞 ' + d.head + ' … 뒤 ' + d.tail + ', ' + d.kind + (d.hasPercent ? ', % 포함' : '') + (d.hasSpace ? ', 공백 포함' : ''),
    '  → 포털 화면의 키와 길이·앞뒤 4글자가 같은지 비교해 주세요.', ''];
  if (code === 200) {
    var n = 0, err = '';
    try { n = Lib.parseFscItems(JSON.parse(text)).length; } catch (e) { err = text.slice(0, 200); }
    lines.push(err ? '■ 응답이 JSON이 아니에요: ' + err : '■ 시험 호출 성공(' + f.version + ' 주소): 삼성전자 최근 ' + n + '일치 응답. 이제 ④를 실행하면 돼요.');
  } else {
    var ex = Lib.explainPortalError(code, text);
    lines.push('■ 시험 호출 실패(HTTP ' + code + (ex.code ? ', 코드 ' + ex.code + ' ' + ex.msg : '') + ')', '  → ' + ex.hint);
  }
  log_('checkKey', code === 200 ? 'OK' : 'ERROR', 'HTTP ' + code + ', 키 길이 ' + d.length);
  ui.alert(lines.join('\n'));
}

var TRIGGER_HANDLERS = ['intradayCheck', 'dailyKR', 'dailyUS', 'weeklyHeartbeat', 'watchdog', 'dailyRetryKR', 'dailyRetryUS'];   // intradayCheck는 v0.1.0 트리거를 지우기 위해 남김

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (TRIGGER_HANDLERS.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  // nearMinute는 ±15분 오차가 있다. 한국 16:05~16:35, 미국(동부) 16:25~16:55 사이에 실행된다.
  ScriptApp.newTrigger('dailyKR').timeBased().atHour(16).nearMinute(20).everyDays(1).inTimezone(APP.TZ.KR).create();
  ScriptApp.newTrigger('dailyUS').timeBased().atHour(16).nearMinute(40).everyDays(1).inTimezone(APP.TZ.US).create();
  ScriptApp.newTrigger('weeklyHeartbeat').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).nearMinute(20).inTimezone(APP.TZ.KR).create();
  ScriptApp.newTrigger('watchdog').timeBased().atHour(17).nearMinute(40).everyDays(1).inTimezone(APP.TZ.KR).create();   // v0.7 누락 감시(한국)
  ScriptApp.newTrigger('watchdog').timeBased().atHour(7).nearMinute(40).everyDays(1).inTimezone(APP.TZ.KR).create();    // v0.7 누락 감시(미국)
  log_('installTriggers', 'OK', '한국·미국 장 마감 후 1회씩 + 월요일 주간 메일 + 누락 감시 2회');
  SpreadsheetApp.getUi().alert('자동 실행을 설치했어요.\n\n꼭 해 주세요: Apps Script 편집기 왼쪽 "트리거"(시계 아이콘)에서 트리거 5개 각각의 "실패 알림 설정"을 "즉시 알림"으로 바꿔 주세요.');
}

// ============================================================
// 5. 가격 읽기(GOOGLEFINANCE 현재값) — T3
// ============================================================

/**
 * items: [{market, exchange, code}] → { 'KR:005930': {price, high52, ..., tradetime(Date|null)} }
 * quotes 시트에 GOOGLEFINANCE 현재값 수식을 쓰고, 계산이 끝나면 값을 읽는다.
 * 과거 데이터(GOOGLEFINANCE 날짜 범위)는 구글 정책상 Apps Script로 읽을 수 없으므로 쓰지 않는다.
 */
function readQuotes_(items) {
  var sh = sheet_('quotes'), attrs = APP.QUOTE_ATTRS;
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, attrs.length + 1).clearContent();
  if (!items.length) return {};
  var rows = items.map(function (it, i) {
    var sym = Lib.gfSymbol(it.market, it.exchange, it.code);
    return [sym].concat(attrs.map(function (a) { return '=GOOGLEFINANCE($A' + (i + 2) + ',"' + a + '")'; }));
  });
  sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  var values = null;
  for (var tryNo = 0; tryNo < 8; tryNo++) {
    SpreadsheetApp.flush();
    Utilities.sleep(tryNo === 0 ? 2000 : 3000);
    values = sh.getRange(2, 1, rows.length, rows[0].length).getValues();
    var pending = values.some(function (r) { return String(r[1]).indexOf('Loading') >= 0 || r[1] === ''; });
    if (!pending) break;
  }
  var out = {};
  items.forEach(function (it, i) {
    var r = values[i], q = {};
    attrs.forEach(function (a, j) {
      var v = r[j + 1];
      q[a] = (a === 'tradetime') ? (Object.prototype.toString.call(v) === '[object Date]' ? v : null) : Lib.toNum(v);
    });
    q.symbol = r[0];
    out[it.market + ':' + Lib.normCode(it.market, it.code)] = q;
  });
  return out;
}

function selfTestGoogleFinance() {
  var res = runJob_('T3_selfTest', function () {
    var q = readQuotes_([{ market: 'KR', exchange: 'KRX', code: '005930' }, { market: 'US', exchange: 'NASDAQ', code: 'AAPL' }]);
    var parts = Object.keys(q).map(function (k) {
      var x = q[k];
      var ok = x.price !== null && x.high52 !== null;
      return k + ' ' + (ok ? '성공' : '실패') + ' (price=' + x.price + ', high52=' + x.high52 + ', volumeavg=' + x.volumeavg + ', tradetime=' + (x.tradetime ? 'O' : 'X') + ')';
    });
    var allOk = Object.keys(q).every(function (k) { return q[k].price !== null && q[k].high52 !== null; });
    var line = (allOk ? 'PASS ' : 'FAIL ') + nowLocal_('KR', 'yyyy-MM-dd HH:mm') + ' | ' + parts.join(' / ');
    setSetting_('T3_RESULT', line);
    return line;
  });
  SpreadsheetApp.getUi().alert('T3 자가진단 결과\n\n' + res + '\n\n(실패면 이 화면을 캡처해 Claude에게 보여 주세요.)');
}

// ============================================================
// 6. 대상 종목·가격 이력
// ============================================================

/** 관심(active) + 보유(open) 종목, 시장별. 같은 종목은 하나로 합친다. */
function targets_(market) {
  var map = {};
  readTable_('watchlist').forEach(function (r) {
    if (r.market !== market || String(r.status || 'active') !== 'active') return;
    var code = Lib.normCode(market, r.code); if (!code) return;
    map[code] = map[code] || { market: market, code: code };
    map[code].exchange = map[code].exchange || r.exchange;
    map[code].name = map[code].name || r.name;
    map[code].athManual = r.ath_manual;
    map[code].watch = true;
  });
  readTable_('holdings').forEach(function (r) {
    if (r.market !== market || String(r.status || 'open') !== 'open') return;
    var code = Lib.normCode(market, r.code); if (!code) return;
    map[code] = map[code] || { market: market, code: code };
    map[code].exchange = map[code].exchange || r.exchange;
    map[code].name = map[code].name || r.name;
    map[code].holding = r;
  });
  return Object.keys(map).map(function (k) { return map[k]; });
}

/** 이력 파일 전체를 읽어 market:code별로 묶는다(1단계 규모 ~수십 종목 기준). */
function loadHistoryIndex_() {
  var sh = historySheet_(), v = sh.getDataRange().getValues(), idx = {}, keys = {};
  for (var i = 1; i < v.length; i++) {
    var d = Lib.normDate(v[i][0]), m = String(v[i][1]), c = Lib.normCode(m, v[i][2]);
    if (!d || !c) continue;
    var k = m + ':' + c;
    (idx[k] = idx[k] || []).push({ date: d, close: Lib.toNum(v[i][3]), volume: Lib.toNum(v[i][4]), high: Lib.toNum(v[i][5]), low: Lib.toNum(v[i][6]) });
    keys[d + '|' + k] = true;
  }
  return { idx: idx, keys: keys, sheet: sh };
}

/** 중복(같은 날짜·시장·종목)을 빼고 이력에 추가. 추가한 행 수를 돌려준다. */
function appendHistory_(rows, histIndex) {
  var h = histIndex || loadHistoryIndex_(), add = [];
  rows.forEach(function (r) {
    var k = r.date + '|' + r.market + ':' + r.code;
    if (!r.date || !r.code || r.close === null || h.keys[k]) return;
    h.keys[k] = true;
    var hi = Lib.toNum(r.high), lo = Lib.toNum(r.low);
    add.push([r.date, r.market, r.code, r.close, r.volume === null || r.volume === undefined ? '' : r.volume, hi === null ? '' : hi, lo === null ? '' : lo, r.source]);
    var kk = r.market + ':' + r.code;
    (h.idx[kk] = h.idx[kk] || []).push({ date: r.date, close: r.close, volume: r.volume, high: hi, low: lo });
  });
  appendRows_(h.sheet, add);
  return add.length;
}

/** 한국 과거 가격을 금융위원회 주식시세정보 API로 채운다(T4: 과거 범위·수정주가 여부는 이 실행으로 확인). */
function backfillKR() {
  var res = runJob_('backfillKR', function () {
    var key = Lib.normalizeKey(props_().getProperty('DATA_GO_KR_KEY'));
    if (!key) throw new Error('공공데이터포털 키가 없습니다 — 메뉴 ②로 먼저 저장하세요.');
    var days = getSetting_('BACKFILL_DAYS', 450);
    var end = todayLocal_('KR').replace(/-/g, ''), begin = Lib.addDays(todayLocal_('KR'), -days).replace(/-/g, '');
    var h = loadHistoryIndex_(), total = 0, notes = [];
    targets_('KR').forEach(function (t) {
      var rows = [], page = 1, got, rawLen;
      do {
        var resp = fscFetch_(key, 'numOfRows=500&pageNo=' + page + '&beginBasDt=' + begin + '&endBasDt=' + end + '&likeSrtnCd=' + t.code).resp;
        if (resp.getResponseCode() !== 200) {
          var ex = Lib.explainPortalError(resp.getResponseCode(), resp.getContentText());
          throw new Error('금융위원회 API 거부(HTTP ' + ex.status + (ex.code ? ', 코드 ' + ex.code : '') + '): ' + ex.hint);
        }
        var json;
        try { json = JSON.parse(resp.getContentText()); }
        catch (e) { throw new Error('금융위원회 API가 JSON이 아닌 응답(키 오류 가능): ' + resp.getContentText().slice(0, 200)); }
        var raw = Lib.parseFscItems(json); rawLen = raw.length;   // 다음 쪽 여부는 거르기 전 개수로 판단
        got = raw.map(Lib.fscItemToRow).filter(function (r) { return r.code === t.code; });
        rows = rows.concat(got);
        page++;
      } while (rawLen === 500 && page < 10);
      var n = appendHistory_(rows, h);
      total += n;
      var dates = rows.map(function (r) { return r.date; }).sort();
      notes.push(t.code + ' ' + rows.length + '일(' + (dates[0] || '-') + '~' + (dates[dates.length - 1] || '-') + ', 새로 ' + n + ')');
    });
    return '추가 ' + total + '행 | ' + notes.join(' / ');
  });
  SpreadsheetApp.getUi().alert('한국 과거 가격 채우기\n\n' + res);
}

/** backfill_inbox 행을 이력으로 옮긴다. 형식이 틀린 행은 남겨 둔다. {added, bad} */
function importInbox_(histIndex) {
  var sh = sheet_('backfill_inbox'), rows = readTable_('backfill_inbox');
  if (!rows.length) return { added: 0, bad: 0 };
  var conv = rows.map(function (r) {
    var m = String(r.market).toUpperCase();
    return { date: Lib.normDate(r.date), market: m, code: Lib.normCode(m, r.code), close: Lib.toNum(r.close), volume: Lib.toNum(r.volume), high: Lib.toNum(r.high), low: Lib.toNum(r.low), source: r.source || 'manual' };
  });
  var badRows = [];
  conv.forEach(function (r, i) {
    if (!r.date || !r.code || r.close === null) badRows.push(APP.SHEETS.backfill_inbox.map(function (h) { return rows[i][h] === undefined ? '' : rows[i][h]; }));
  });
  var n = appendHistory_(conv, histIndex);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, APP.SHEETS.backfill_inbox.length).clearContent();
  appendRows_(sh, badRows);                  // 형식이 틀린 행은 지우지 않고 남겨 둔다
  return { added: n, bad: badRows.length };
}

/** backfill_inbox에 붙여 넣은 과거 가격(Claude 검색 모드·직접 입력)을 이력으로 옮긴다. v0.4.0부터 장 마감 판정 때도 자동으로 한다. */
function importBackfill() {
  var res = runJob_('importBackfill', function () {
    var r = importInbox_();
    return '가져옴 ' + r.added + '행, 형식 오류로 남겨 둔 행 ' + r.bad;
  });
  SpreadsheetApp.getUi().alert(res);
}

/**
 * 한국 빈 날짜 자동 채움(v0.4.0): 금융위원회 API는 다음 영업일 13시 뒤에 전날 자료를 연다.
 * 장 마감 판정 때 최근 KR_GAPFILL_DAYS일을 다시 받아 이력에 없는 날짜만 더한다. 실패해도 판정은 계속한다.
 */
function fillRecentKR_(list, histIndex) {
  var key = Lib.normalizeKey(props_().getProperty('DATA_GO_KR_KEY') || '');
  if (!key) return { added: 0, note: '공공데이터 키 없음 — 빈 날짜 채움 건너뜀' };
  var today = todayLocal_('KR'), days = getSetting_('KR_GAPFILL_DAYS', 14);
  var begin = Lib.addDays(today, -days).replace(/-/g, ''), end = today.replace(/-/g, '');
  var added = 0, fails = [];
  list.forEach(function (t) {
    try {
      var resp = fscFetch_(key, 'numOfRows=100&pageNo=1&beginBasDt=' + begin + '&endBasDt=' + end + '&likeSrtnCd=' + t.code).resp;
      if (resp.getResponseCode() !== 200) { fails.push(t.code + '(HTTP ' + resp.getResponseCode() + ')'); return; }
      var rows = Lib.parseFscItems(JSON.parse(resp.getContentText())).map(Lib.fscItemToRow)
        .filter(function (r) { return r.code === t.code && r.date < today; });   // 오늘 값은 GOOGLEFINANCE 종가로 저장
      added += appendHistory_(rows, histIndex);
    } catch (e) { fails.push(t.code + '(' + String(e && e.message || e).slice(0, 60) + ')'); }
  });
  return { added: added, note: fails.length ? '빈 날짜 채움 실패 ' + fails.join(' ') : '' };
}

// ============================================================
// 7. 장 마감 판정
// ============================================================

function dailyKR() {
  var res = dailyRun_('KR');
  if (typeof refreshKrMcapAndRescore_ === 'function' && String(res || '').indexOf('휴장일') < 0) {
    try { refreshKrMcapAndRescore_(); } catch (e) { log_('dailyRescoreKR', 'ERROR', Lib.maskKeys(e && e.message ? e.message : e)); }
  }
  return res;
}
function dailyUS() { return dailyRun_('US'); }
/** 30분 뒤 1회 재시도(v0.7). 자기 트리거를 지운 뒤 같은 판정을 다시 한다. 이미 저장된 가격·알림은 중복되지 않는다. */
function dailyRetryKR() { removeOneShot_('dailyRetryKR'); return dailyRun_('KR'); }
function dailyRetryUS() { removeOneShot_('dailyRetryUS'); return dailyRun_('US'); }
function removeOneShot_(name) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === name) ScriptApp.deleteTrigger(t); });
}

/**
 * 자동 실행 누락 감시(v0.7 G16). 한국 17:40·07:40에 돈다.
 * 17:40: 오늘(평일) daily_KR 성공 기록이 없으면 경고. 07:40: 미국 직전 거래일(평일) daily_US 성공 기록이 18시간 안에 없으면 경고.
 */
function watchdog() {
  var hour = Number(nowLocal_('KR', 'H')), rows = readTable_('run_log'), now = new Date();
  var market = hour < 12 ? 'US' : 'KR';
  var refDay = market === 'KR' ? todayLocal_('KR') : Utilities.formatDate(new Date(now.getTime() - 12 * 3600000), APP.TZ.US, 'yyyy-MM-dd');
  var wd = Number(Utilities.formatDate(new Date(refDay + 'T12:00:00Z'), 'UTC', 'u'));
  if (wd >= 6) return;
  var cutoff = Utilities.formatDate(new Date(now.getTime() - 18 * 3600000), APP.TZ.KR, 'yyyy-MM-dd HH:mm:ss');
  var ok = rows.some(function (r) {
    var ts = String(r.ts instanceof Date ? Utilities.formatDate(r.ts, APP.TZ.KR, 'yyyy-MM-dd HH:mm:ss') : r.ts);
    return r.job === 'daily_' + market && r.status === 'OK' && (market === 'KR' ? ts.slice(0, 10) === refDay : ts >= cutoff);
  });
  if (ok) return;
  log_('watchdog', 'WARN', market + ' ' + refDay + ' 판정 기록 없음 → 실행 실패로 알림');
  // v0.9.0: 자체 메일 대신 실행 실패 → 구글 기본 실패 메일(트리거 알림 설정 "즉시" 권장)
  throw new Error(market + ' ' + refDay + ' 장 마감 판정 기록이 없어요. 휴장일이면 무시하고, 아니면 run_log와 보유 종목 종가를 확인해 주세요.');
}

function dailyRun_(market) {
  return runJob_('daily_' + market, function () {
    var weekday = Number(nowLocal_(market, 'u'));
    if (weekday >= 6) return '주말이라 건너뜀';
    var today = todayLocal_(market), list = targets_(market);
    if (!list.length) return '대상 종목 없음';

    var quotes = readQuotes_(list);
    var h = loadHistoryIndex_(), snap = [], stale = [], staleInfo = [], extra = [];
    var inbox = importInbox_(h);                                   // v0.4.0: 붙여 넣은 과거 가격 자동 반영
    if (inbox.added || inbox.bad) extra.push('inbox ' + inbox.added + '행' + (inbox.bad ? '(형식 오류 ' + inbox.bad + ')' : ''));
    if (market === 'KR') {                                          // v0.4.0: 한국 빈 날짜 자동 채움
      var gap = fillRecentKR_(list, h);
      if (gap.added) extra.push('빈 날짜 ' + gap.added + '행 채움');
      if (gap.note) extra.push(gap.note);
    }
    list.forEach(function (t) {
      var q = quotes[market + ':' + t.code];
      if (!q || q.price === null) { stale.push(t.code + '(시세 없음)'); staleInfo.push({ code: t.code, date: '' }); return; }
      var td = q.tradetime ? Utilities.formatDate(q.tradetime, APP.TZ[market], 'yyyy-MM-dd') : '';
      if (td && td !== today) { stale.push(t.code + '(시세 날짜 ' + td + ')'); staleInfo.push({ code: t.code, date: td }); return; }       // 휴장일·지연
      if (!td && !(q.volume > 0)) { stale.push(t.code + '(시세 시각·거래량 없음)'); staleInfo.push({ code: t.code, date: '' }); return; }  // 시각을 안 주는 종목은 당일 거래량으로 확인
      snap.push({ date: today, market: market, code: t.code, close: q.price, volume: q.volume, high: q.high, low: q.low, source: 'GF' });
    });
    var added = appendHistory_(snap, h);
    var holiday = Lib.looksHoliday(staleInfo, list.length);
    if (holiday) {
      // v0.7.4: 평일인데 휴장일 목록(HOLIDAYS_KR/US)에 없으면 시세 장애일 수 있으므로 확인 메일(휴장일이면 무시)
      var wdH = Number(Utilities.formatDate(new Date(today + 'T12:00:00Z'), 'UTC', 'u'));
      var hol = String(getSetting_('HOLIDAYS_' + market, '') || '');
      if (wdH <= 5 && hol.indexOf(today) < 0 && list.some(function (t) { return t.holding; })) {
        // v0.9.0: 자체 메일 대신 실행 실패로 → 구글 기본 실패 메일. 휴장일이면 settings HOLIDAYS_에 넣으면 다음부터 안 와요
        throw new Error(market + ' ' + today + ' 시세가 전부 ' + staleInfo[0].date + ' 날짜라 판정을 못 했어요. 휴장일이면 settings의 HOLIDAYS_' + market + '에 날짜를 넣어 주세요. 아니면 보유 종목 종가를 증권사 앱에서 확인해 주세요.');
      }
      return '휴장일로 보임(모든 시세 ' + staleInfo[0].date + ') — 판정 없음';
    }

    var states = readTable_('rule_state'), stateBy = {};
    states.forEach(function (r) { stateBy[r.key] = r; });
    var alerts = [], stamp = nowLocal_('KR', 'yyyy-MM-dd HH:mm');
    var opts = {
      nearHigh: getSetting_('NEAR_HIGH_52W', 0.75), athMin: getSetting_('ATH_MIN', 0.70),
      riseLookback: getSetting_('SMA_RISE_LOOKBACK', 21), volMult: getSetting_('VOL_MULT', 1.5), volLookback: getSetting_('VOL_LOOKBACK', 20)
    };
    var cooldown = getSetting_('COOLDOWN_DAYS', 5);
    var actionsAll = readTable_('corporate_actions');
    var valBy = {};
    readTable_('valuation').forEach(function (r) {
      var m = String(r.market).toUpperCase(), c = Lib.normCode(m, r.code);
      if (m === market && c) valBy[c] = { base: Lib.toNum(r.base_value), currency: r.currency, asOf: Lib.normDate(r.as_of) };
    });
    var mailParts = [], failMsg = '';
    var autoRaise = Lib.isTrue(getSetting_('STOP_AUTO_RAISE', 'TRUE'));
    var autoRaiseValue = Lib.isTrue(getSetting_('STOP_AUTO_RAISE_VALUE', 'TRUE'));
    var atrN = getSetting_('ATR_N', 22), atrMult = getSetting_('ATR_MULT', 3), raised = 0;
    var hsh = sheet_('holdings'), stopCol = APP.SHEETS.holdings.indexOf('stop_price') + 1, noteCol = APP.SHEETS.holdings.indexOf('note') + 1;

    list.forEach(function (t) {
      var key = market + ':' + t.code, q = quotes[key] || {};
      var acts = actionsAll.filter(function (r) { return r.market === market && Lib.normCode(market, r.code) === t.code; })
        .map(function (r) { return { date: Lib.normDate(r.date), ratio: r.ratio }; });
      var hist = Lib.adjustForActions(Lib.cleanHistory(h.idx[key] || []), acts);
      if (!hist.length || hist[hist.length - 1].date !== today) {
        stateBy[key] = mergeState_(stateBy[key], key, { last_eval: today, detail: '오늘 가격 없음 — 판정 보류' });
        return;
      }
      var ev = Lib.evalEntry(hist, Object.assign({ high52: q.high52, athManual: t.athManual }, opts));
      var prev = stateBy[key] || {};
      var dec = Lib.entryAlertDecision({ everAlerted: prev.ever_alerted === true || prev.ever_alerted === 'TRUE', offCount: prev.off_count, entryNow: prev.entry_now === true || prev.entry_now === 'TRUE' }, ev.entry, cooldown);
      if (!t.watch) dec.state.everAlerted = prev.ever_alerted === true || prev.ever_alerted === 'TRUE';  // 보유만 한 종목은 진입 알림 대상이 아님
      var detail = JSON.stringify(ev.checks) + (ev.notes.length ? ' | ' + ev.notes.join('; ') : '');
      var upd = { entry_now: dec.state.entryNow === null ? '' : dec.state.entryNow, ever_alerted: dec.state.everAlerted, off_count: dec.state.offCount, last_eval: today, detail: detail };
      if (t.watch && dec.alert && !t.holding) {   // v0.9.0: 진입 관측 메일은 관심 종목만(보유 종목 제외), 최초 1회(G09 재알림 규칙)
        upd.last_entry_alert = today;
        var em = (t.name || t.code) + ' 진입 조건 관측: 종가 ' + ev.last + ', 200일선 ' + round_(ev.sma200) + ', 52주 고점 ' + round_(ev.high52);
        alerts.push([stamp, market, t.code, 'ENTRY', em, 'pending', '']);
        mailParts.push({ order: 4, tag: 'record', subject: '[진입 조건 관측] ' + (t.name || t.code), body: em + '\n(관측일 뿐 매수 신호가 아니에요. 채널 실증상 진입 신호 단독 우위는 확인되지 않았어요. 조건이 ' + cooldown + '거래일 이상 꺼졌다가 다시 켜질 때만 다시 알려요.)' });
      }
      var hd = t.holding;
      if (hd) {
        var stop = Lib.toNum(hd.stop_price);
        if (stop === null) {
          var msg = (t.name || t.code) + ' 보유 중인데 손절가가 비어 있어요(X12).';
          alerts.push([stamp, market, t.code, 'STOP_MISSING', msg, 'screen', '']);   // v0.9.0: 메일 없이 화면만
        } else if (Lib.suspectAction(market, hist.length > 1 ? hist[hist.length - 2].close : null, ev.last) && market === 'KR') {
          // v0.7 G07: 한국에서 가격제한폭(30%)을 넘는 하락 = 분할·무상증자·권리락 미입력 → 손절 판정·상향 보류
          var gm = (t.name || t.code) + ' 전일 대비 ' + round_((ev.last / hist[hist.length - 2].close - 1) * 100) + '% — 가격제한폭(30%)을 넘어 분할·무상증자·권리락으로 보여요. 손절 판정을 보류했어요.\ncorporate_actions 탭에 날짜·비율을 넣으면 다음 판정부터 과거 가격을 맞춰 계산해요.';
          alerts.push([stamp, market, t.code, 'ACTION_SUSPECT', gm.split('\n')[0], 'screen', '']);   // v0.9.0: 메일 없이 화면만(접근 판정도 보류)
        } else {
          var usSuspect = Lib.suspectAction(market, hist.length > 1 ? hist[hist.length - 2].close : null, ev.last);
          var sd = Lib.stopDecision({ breachDate: Lib.normDate(prev.stop_alert_date), breachStop: prev.stop_at_breach }, ev.last, stop, today);
          upd.stop_alert_date = sd.state.breachDate;
          upd.stop_at_breach = sd.state.breachStop === null ? '' : sd.state.breachStop;
          if (sd.kind) {
            var val = valBy[t.code] || null;
            var m2 = Lib.buildStopMessage({
              kind: sd.kind, name: t.name, code: t.code, market: market, type: Lib.normStopType(hd.stop_method),
              close: ev.last, stop: stop, breachDate: sd.kind === 'REMINDER' ? Lib.normDate(prev.stop_alert_date) : today,
              recovered: sd.recovered, prevStop: sd.prevStop, retouched: sd.retouched, sma200: ev.sma200, high52: ev.high52,
              valuation: val, stale: val ? Lib.valuationStale(market, val.asOf, today) : false
            });
            if (usSuspect) m2.body = '※ 전일 대비 35% 이상 급락 — 분할·특별배당 미입력인지 먼저 확인해 주세요(corporate_actions).\n' + m2.body;
            alerts.push([stamp, market, t.code, 'STOP_' + sd.kind, m2.subject, 'screen', '']);   // v0.9.0: 도달·미실행·변경은 화면만(메일은 접근 최초 1회)
          }
          // v0.9.0 손절선 접근 메일(보유 종목만, 최초 1회): 종가 ≤ 손절가 + APPROACH_ATR × ATR. 재알림은 진입 관측과 같은 규칙(G09)
          if (!usSuspect) {
            var aAtr = Lib.atr(hist, atrN), aK = Lib.toNum(getSetting_('APPROACH_ATR', 1));
            var apprNow = (aAtr !== null && aAtr > 0 && aK !== null) ? ev.last <= stop + aK * aAtr : ev.last <= stop;   // ATR을 못 구하면(이력 부족) 도달만 판정
            var da = Lib.entryAlertDecision({ everAlerted: (prev.appr_ever === true || prev.appr_ever === 'TRUE'), offCount: prev.appr_off, entryNow: (prev.appr_now === true || prev.appr_now === 'TRUE') }, apprNow, cooldown);
            upd.appr_now = da.state.entryNow === null ? '' : da.state.entryNow; upd.appr_ever = da.state.everAlerted; upd.appr_off = da.state.offCount;
            if (da.alert) {
              var reached = ev.last <= stop, valA = valBy[t.code] || null;
              var mA = Lib.buildStopMessage({
                kind: reached ? 'BREACH' : 'APPROACH', name: t.name, code: t.code, market: market, type: Lib.normStopType(hd.stop_method),
                close: ev.last, stop: stop, breachDate: today, sma200: ev.sma200, high52: ev.high52, atr: aAtr, apprK: aK, firstOnly: true,
                valuation: valA, stale: valA ? Lib.valuationStale(market, valA.asOf, today) : false
              });
              alerts.push([stamp, market, t.code, reached ? 'STOP_FIRST_REACHED' : 'STOP_APPROACH', mA.subject, 'mailed', '']);
              mailParts.push({ order: reached ? 0 : 1, tag: reached ? 'urgent' : 'check', subject: mA.subject, body: mA.body });
            }
          }
          // v0.9.0 최근 52주 고점 대비 -20% 재점검 표시(화면만 · R019 매수가 앵커링 금지라 매수가가 아닌 고점 기준 · W010/B11)
          var ddNow = (ev.high52 && ev.high52 > 0) ? ev.last <= ev.high52 * 0.8 : null;
          var dd = Lib.entryAlertDecision({ everAlerted: (prev.dd_ever === true || prev.dd_ever === 'TRUE'), offCount: prev.dd_off, entryNow: (prev.dd_now === true || prev.dd_now === 'TRUE') }, ddNow, cooldown);
          upd.dd_now = dd.state.entryNow === null ? '' : dd.state.entryNow; upd.dd_ever = dd.state.everAlerted; upd.dd_off = dd.state.offCount;
          if (dd.alert) alerts.push([stamp, market, t.code, 'DRAWDOWN_20', (t.name || t.code) + ' 52주 고점 대비 ' + round_((ev.last / ev.high52 - 1) * 100) + '% — 현금흐름·할인율·가설 훼손 세 갈래로 다시 점검해 보세요', 'screen', '']);
          // v0.4.0 손절가 자동 상향: 오늘 판정은 기존 손절가로 끝낸 뒤, 다음 거래일부터 쓸 손절가를 올린다(내리지 않음).
          var typeOk = Lib.normStopType(hd.stop_method) !== 'value' || autoRaiseValue;
          if (autoRaise && typeOk && !usSuspect && hd._row) {
            var rs = Lib.raiseStopDecision({ hist: hist, today: today, stop: stop, breachDate: sd.state.breachDate, market: market, n: atrN, mult: atrMult });
            if (rs.raise) {
              var basis = '손절 자동 상향 ' + today + ': 종가 ' + rs.close + ' − ' + atrMult + '×ATR' + atrN + '(' + round_(rs.atr) + ') = ' + rs.newStop + ' (이전 ' + rs.prevStop + ')';
              hsh.getRange(hd._row, stopCol).setValue(rs.newStop);
              hsh.getRange(hd._row, noteCol).setValue(basis);
              raised++;
              var subj = '[손절가 상향] ' + (t.name || t.code) + ' ' + rs.prevStop + ' → ' + rs.newStop;
              alerts.push([stamp, market, t.code, 'STOP_RAISED', subj, 'screen', '']);   // v0.9.0: 화면만
            }
          }
        }
      }
      upd.state = hd ? 'holding' : (ev.entry === true ? 'entry_observed' : 'watching');
      stateBy[key] = mergeState_(stateBy[key], key, upd);
    });

    // v0.7 G08·G12: 일부 종목 시세가 지연·누락이면 30분 뒤 한 번만 다시 판정, 그래도 안 되면 경고
    if (stale.length) {
      var retryKey = 'RETRY_' + market, already = String(PropertiesService.getScriptProperties().getProperty(retryKey) || '') === today;
      if (!already) {
        PropertiesService.getScriptProperties().setProperty(retryKey, today);
        ScriptApp.newTrigger('dailyRetry' + market).timeBased().after(30 * 60 * 1000).create();
        extra.push('30분 뒤 재시도 예약');
      } else {
        var wm = '시세가 지연·누락된 종목: ' + stale.join(' ') + '\n이 종목들은 오늘 판정을 못 했어요. 증권사 앱에서 종가를 직접 확인해 주세요.';
        alerts.push([stamp, market, '', 'DATA_ERROR', wm.split('\n')[0], 'screen', '']);
        var staleHeld = stale.filter(function (x) { return list.some(function (t) { return t.holding && x.indexOf(t.code) === 0; }); });
        if (staleHeld.length) failMsg = market + ' 보유 종목 시세 누락으로 손절 판정을 못 했어요: ' + staleHeld.join(' ') + ' — 증권사 앱에서 종가를 확인해 주세요';
      }
    }
    writeStates_(stateBy);
    appendRows_(sheet_('alerts_log'), alerts);
    if (mailParts.length) sendDigest_(market, today, mailParts);
    if (failMsg) throw new Error(failMsg);   // v0.9.0: 자체 메일 대신 실행 실패 → 구글 기본 실패 메일(기록은 위에서 모두 저장)
    return '가격 저장 ' + added + ', 알림 ' + alerts.length + (raised ? ', 손절 상향 ' + raised : '') + (extra.length ? ', ' + extra.join(', ') : '') + (stale.length ? ', 보류 ' + stale.join(' ') : '');
  });
}

function round_(x) { return x === null || x === undefined ? 'N/A' : Math.round(x * 100) / 100; }

function mergeState_(old, key, upd) {
  var o = {};
  APP.SHEETS.rule_state.forEach(function (h) { o[h] = old && old[h] !== undefined ? old[h] : ''; });
  o.key = key;
  Object.keys(upd).forEach(function (k) { o[k] = upd[k]; });
  return o;
}

function writeStates_(stateBy) {
  var sh = sheet_('rule_state'), head = APP.SHEETS.rule_state;
  var rows = Object.keys(stateBy).sort().map(function (k) { return head.map(function (h) { return stateBy[k][h] === undefined ? '' : stateBy[k][h]; }); });
  sh.getRange(1, 1, 1, head.length).setValues([head]);   // v0.9.0: 뒤에 추가한 칸(appr_·dd_)의 머리글을 기존 시트에도 채움
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, head.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, head.length).setValues(rows);
}

// ============================================================
// 8. 알림 메일(장 마감 후 시장별 1통 · v0.9.0 진입 관측·손절선 접근 두 종류만)
// ============================================================

var MAIL_TAG_ = { urgent: '[긴급] 종목감시 · ', check: '[확인] 종목감시 · ', record: '[기록] 종목감시 · ' };

function sendDigest_(market, today, parts) {
  // v0.9.0: 메일은 진입 조건 관측(관심 종목·최초 1회)과 손절선 접근(보유 종목·최초 1회) 두 종류만. 시장당 하루 1통, 제목 등급 = 가장 높은 등급
  if (!parts.length) return;
  parts.sort(function (a, b) { return a.order - b.order; });
  var to = getSetting_('ALERT_EMAIL', '') || Session.getEffectiveUser().getEmail();
  var head = '[' + market + ' ' + today + ' 장 마감 판정 · 시세 최대 20분 지연]\n\n';
  var rank = { urgent: 0, check: 1, record: 2 }, top = 'record';
  parts.forEach(function (p) { var g = p.tag || 'record'; if (rank[g] < rank[top]) top = g; });
  var subject = MAIL_TAG_[top] + (parts.length === 1 ? parts[0].subject : parts[0].subject + ' 외 ' + (parts.length - 1) + '건');
  MailApp.sendEmail(to, subject, head + parts.map(function (p) { return '━━ ' + p.subject + '\n' + p.body; }).join('\n\n'));
}

// ============================================================
// 9. 주간 정상 작동 메일(X10) — 알림이 없던 주에도 "살아 있음"을 알린다
// ============================================================

/** v0.8.0: 정기보고서 마감 직후(4·5·8·11월) 첫 주간 점검 때 그 달 수집 기록이 없으면 한국 재무 수집을 자동 시작 */
/** v0.8.9: run_log의 ts가 날짜(Date)로 읽혀도 'yyyy-MM' 비교가 되게 문자열로 바꾼다. */
function ymOf_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, APP.TZ.KR, 'yyyy-MM');
  var m = String(v || '').match(/^(\d{4})-(\d{2})/);
  return m ? m[1] + '-' + m[2] : '';
}

/**
 * v0.8.9: 분기(4·5·8·11월) 한국 재무 자동 수집 판단(순수 함수 · 시험용).
 * 이번 달에 점수까지 끝난 기록이 있거나, 지금 수집이 진행·대기 중이면 시작하지 않는다.
 */
function quarterlyFundDue_(todayYmd, logRows, fundState) {
  var mm = String(todayYmd).slice(5, 7), ym = String(todayYmd).slice(0, 7);
  if (['04', '05', '08', '11'].indexOf(mm) < 0) return { due: false, why: '분기 수집 달 아님' };
  var st = fundState || null;
  if (st && ['universe', 'yearend', 'collect', 'score', 'paused'].indexOf(st.stage) >= 0) return { due: false, why: '수집 진행 중(' + st.stage + ')' };
  var done = (logRows || []).some(function (r) {
    return r.job === 'fund' && r.status === 'OK' && ymOf_(r.ts) === ym && String(r.detail || '').indexOf('점수 ') >= 0;
  });
  if (done) return { due: false, why: ym + ' 수집 완료 기록 있음' };
  return { due: true, why: ym + ' 분기 수집 시작' };
}

function maybeQuarterlyFundKR_() {
  var dec = quarterlyFundDue_(todayLocal_('KR'), readTable_('run_log'), typeof fundState_ === 'function' ? fundState_() : null);
  if (!dec.due) return dec.why;
  log_('quarterlyFund', 'OK', dec.why + ' (자동)');
  startFundKR_(true);   // 트리거 실행: 화면 알림(getUi) 없이 시작
  return dec.why;
}

function weeklyHeartbeat() {
  if (typeof importUS_ === 'function') try { importUS_(); } catch (e) { log_('importUS', 'ERROR', e && e.message ? e.message : e); }   // 미국 점수는 GitHub가 월요일 07:00에 갱신
  if (typeof snapshotScoresKR_ === 'function') try { snapshotScoresKR_(false); } catch (e) { log_('scoresSnapshot', 'ERROR', e && e.message ? e.message : e); }   // v0.7.5: 월 1회 한국 scores 스냅숏
  if (typeof startFundKR === 'function') try { maybeQuarterlyFundKR_(); } catch (e) { log_('quarterlyFund', 'ERROR', e && e.message ? e.message : e); }   // v0.8.0: 분기(4·5·8·11월) 첫 실행 자동 수집
  runJob_('weeklyHeartbeat', function () {
    var today = todayLocal_('KR'), since = Lib.addDays(today, -7);
    var sum = Lib.summarizeRunLog(readTable_('run_log'), since);
    var lines = ['[종목감시 v' + APP.VERSION + '] ' + since + ' ~ ' + today, ''];
    lines.push(sum.healthy ? '■ 상태: 정상' : (sum.total.ERROR ? '■ 상태: 실패 ' + sum.total.ERROR + '건 — run_log 탭을 확인해 주세요' : '■ 상태: 실행 기록 없음 — 트리거가 멈췄는지 확인해 주세요'));
    lines.push('· 성공 ' + sum.total.OK + ' / 실패 ' + sum.total.ERROR + ' / 건너뜀 ' + sum.total.SKIP);
    Object.keys(sum.byJob).sort().forEach(function (j) {
      var b = sum.byJob[j];
      lines.push('  - ' + j + ': 성공 ' + b.OK + ', 실패 ' + b.ERROR + ', 건너뜀 ' + b.SKIP);
    });
    lines.push('· 마지막 성공: ' + (getSetting_('LAST_SUCCESS', '') || '없음'));
    var usf = PropertiesService.getScriptProperties().getProperty('US_FRESHNESS');
    if (usf) lines.push('· 미국 점수: ' + usf);
    var held = readTable_('holdings').filter(function (r) { return String(r.status || 'open') === 'open'; });
    var noStop = held.filter(function (r) { return Lib.toNum(r.stop_price) === null; }).length;
    var noType = held.filter(function (r) { return !Lib.normStopType(r.stop_method); }).length;
    lines.push('· 보유 ' + held.length + '종목' + (noStop ? ', 손절가 빈칸 ' + noStop : '') + (noType ? ', 손절 유형 빈칸 ' + noType : ''));
    var maxH = getSetting_('MAX_HOLDINGS', null);
    if (Lib.toNum(maxH) !== null && held.length > Lib.toNum(maxH)) lines.push('· 안전장치: 보유 종목 수 ' + held.length + '개가 설정한 최대 ' + maxH + '개를 넘었어요');
    var raisedWeek = readTable_('alerts_log').filter(function (r) { return r.type === 'STOP_RAISED' && Lib.normDate(r.ts) >= since; }).length;
    if (raisedWeek) lines.push('· 지난 7일 손절가 자동 상향 ' + raisedWeek + '건(alerts_log 참고)');
    var vals = readTable_('valuation'), stale = [];
    held.forEach(function (r) {
      if (Lib.normStopType(r.stop_method) !== 'value') return;
      var m = String(r.market).toUpperCase(), c = Lib.normCode(m, r.code);
      var v = vals.filter(function (x) { return String(x.market).toUpperCase() === m && Lib.normCode(m, x.code) === c; })[0];
      if (!v || Lib.valuationStale(m, Lib.normDate(v.as_of), today)) stale.push(r.name || c);
    });
    if (stale.length) lines.push('· 기준값 기록·재계산 필요(가치형): ' + stale.join(', ') + ' — Claude에게 요청해 주세요');
    // v0.9.0: 주간 보고 메일 폐지 — 내용은 run_log(대시보드 실행 기록)에 남기고, 고장은 구글 기본 실패 메일로 알린다
    return (sum.healthy ? '정상' : '확인 필요') + ' | ' + lines.slice(2).join(' | ');
  });
}
