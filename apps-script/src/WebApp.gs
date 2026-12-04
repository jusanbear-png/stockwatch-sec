/**
 * 종목 감시 프로그램 — 웹 앱 백엔드 (v0.8.9)
 *
 * v0.8.6:
 *   - 글로벌 표준 GICS 11개 섹터 매핑(gicsSectorKR_ / gicsSectorUS_)으로 한·미 전 탭 통일
 *   - 보유 종목 삭제(매도 마감: closeHoldingRow, status='closed'·이력 보존) 추가
 *   - 최근 알림·실행 기록 날짜 포맷(yyyy-MM-dd HH:mm) 및 6자리 종목코드 정규화(모바일 짤림 해결)
 *   - Gemini API 공식 헤더(x-goog-api-key) 인증·모델 폴백(2.5-flash→2.0-flash)·상세 오류 진단 및 메뉴 연결 테스트(testGeminiKey)
 *   - 시장 탭 한·미 섹터 ETF 실시간 흐름(등락률·5일 추세·20일 평균 대비 거래량 배수·52주 위치·상대강도) 병렬 조회(getSectorFlow) 및 1클릭 AI 시장·섹터 브리핑(getMarketBriefingAI)
 *
 * 원칙(HANDOFF.md 1절):
 *   - 주문·매수/매도 추천·목표 비중·승률 제시 없음
 *   - API 키(Script Properties)는 서버 내부 호출에만 쓰고 절대 브라우저로 내려 보내지 않음
 *   - 손절가(stop_price)는 웹 앱에서 수정 불가(보기만)
 *   - 모르는 값은 0이 아니라 N/A(null)로 유지, na_filled·total_known 함께 전달
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('종목감시 대시보드 (v' + APP.VERSION + ')')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** 메뉴: Gemini API 키 저장(Script Properties에만 보관, 저장소·시트·브라우저 미노출) */
function saveGeminiKey() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt('Gemini API 키 저장', 'Google AI Studio에서 발급한 Gemini API 키를 붙여 넣어 주세요.\n(Script Properties에만 비공개 저장되며, 비우고 확인하면 삭제됩니다.)', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var k = String(res.getResponseText() || '').trim();
  if (k) {
    props_().setProperty('GEMINI_API_KEY', k);
    ui.alert('Gemini API 키를 저장했어요.\n바로 이어서 「⑦-3 Gemini 연결 테스트」로 정상 연결을 확인해 보세요.');
  } else {
    props_().deleteProperty('GEMINI_API_KEY');
    ui.alert('Gemini API 키를 삭제했어요.');
  }
}

/** 메뉴: 저장된 Gemini API 키 연결 테스트 */
function testGeminiKey() {
  var ui = SpreadsheetApp.getUi();
  var res = callGeminiJson_('Reply with only: OK', false);
  if (res.ok) {
    ui.alert('Gemini API 연결 성공! (사용 모델: ' + (res.model || 'gemini-2.5-flash') + ')\n이제 웹 앱에서 AI 정성 분석·이슈 요약·시장 브리핑을 바로 쓸 수 있어요.');
  } else {
    ui.alert('Gemini API 연결 실패:\n' + (res.message || '알 수 없는 오류'));
  }
}

/** 날짜/시간 값을 깔끔한 yyyy-MM-dd HH:mm(KST) 문자열로 통일 */
function fmtTs_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && isFinite(v.getTime())) {
    try { return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd HH:mm'); } catch (e) {}
  }
  var s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}([\sT]\d{2}:\d{2})?/.test(s)) return s.replace('T', ' ').slice(0, 16);
  var d = new Date(s);
  if (isFinite(d.getTime())) {
    try { return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd HH:mm'); } catch (e) {}
  }
  return s.slice(0, 16);
}

function fmtDate_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && isFinite(v.getTime())) {
    try { return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd'); } catch (e) {}
  }
  var s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var d = new Date(s);
  if (isFinite(d.getTime())) {
    try { return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd'); } catch (e) {}
  }
  return s.slice(0, 10);
}

/** 글로벌 표준 GICS 11개 섹터 — 한국 KSIC 2자리 + 대표 종목 보정 */
function gicsSectorKR_(ksic, code, name) {
  var c = Lib.normCode('KR', code || '');
  var nm = String(name || '');
  var krOverride = {
    '005930': '정보기술(IT)', '000660': '정보기술(IT)', '042700': '정보기술(IT)', '009150': '정보기술(IT)', '011070': '정보기술(IT)', '018260': '정보기술(IT)', '064400': '정보기술(IT)',
    '035420': '커뮤니케이션 서비스', '035720': '커뮤니케이션 서비스', '017670': '커뮤니케이션 서비스', '030200': '커뮤니케이션 서비스', '032640': '커뮤니케이션 서비스',
    '035900': '커뮤니케이션 서비스', '041510': '커뮤니케이션 서비스', '122870': '커뮤니케이션 서비스', '352820': '커뮤니케이션 서비스', '259960': '커뮤니케이션 서비스', '036570': '커뮤니케이션 서비스', '251270': '커뮤니케이션 서비스',
    '005380': '자유소비재', '000270': '자유소비재', '012330': '자유소비재', '066570': '자유소비재',
    '051910': '소재', '005490': '소재', '010130': '소재', '373220': '산업재', '006400': '정보기술(IT)',
    '096770': '에너지', '010950': '에너지', '078930': '에너지',
    '015760': '유틸리티', '036460': '유틸리티'
  };
  if (krOverride[c]) return krOverride[c];
  if (/리츠|REIT/i.test(nm)) return '부동산';
  var p2 = String(ksic || '').slice(0, 2);
  if (/^(26|62)$/.test(p2)) return '정보기술(IT)';
  if (/^(58|59|60|61|63|71)$/.test(p2)) return '커뮤니케이션 서비스';
  if (/^(13|14|15|30|47|55|56|75|90|91|96)$/.test(p2)) return '자유소비재';
  if (/^(10|11|12)$/.test(p2)) return '필수소비재';
  if (/^(21|27|86)$/.test(p2)) return '헬스케어';
  if (/^(64|65|66)$/.test(p2)) return '금융';
  if (/^(25|28|29|31|32|33|41|42|46|49|50|51|52|72|73)$/.test(p2)) return '산업재';
  if (/^(16|17|20|22|23|24)$/.test(p2)) return '소재';
  if (/^(05|06|07|19)$/.test(p2)) return '에너지';
  if (/^(35|36)$/.test(p2)) return '유틸리티';
  if (/^(68)$/.test(p2)) return '부동산';
  return '산업재';
}

/** 글로벌 표준 GICS 11개 섹터 — 미국 SEC SIC 코드 + 대표 종목 보정 */
function gicsSectorUS_(sic, code, name) {
  var c = Lib.normCode('US', code || '');
  var nm = String(name || '');
  var usOverride = {
    'GOOG': '커뮤니케이션 서비스', 'GOOGL': '커뮤니케이션 서비스', 'META': '커뮤니케이션 서비스', 'NFLX': '커뮤니케이션 서비스',
    'DIS': '커뮤니케이션 서비스', 'CMCSA': '커뮤니케이션 서비스', 'TMUS': '커뮤니케이션 서비스', 'VZ': '커뮤니케이션 서비스', 'T': '커뮤니케이션 서비스',
    'EA': '커뮤니케이션 서비스', 'TTWO': '커뮤니케이션 서비스', 'SPOT': '커뮤니케이션 서비스', 'RBLX': '커뮤니케이션 서비스',
    'AAPL': '정보기술(IT)', 'MSFT': '정보기술(IT)', 'NVDA': '정보기술(IT)', 'AVGO': '정보기술(IT)', 'ORCL': '정보기술(IT)',
    'ADBE': '정보기술(IT)', 'CRM': '정보기술(IT)', 'AMD': '정보기술(IT)', 'QCOM': '정보기술(IT)', 'TXN': '정보기술(IT)',
    'AMAT': '정보기술(IT)', 'LRCX': '정보기술(IT)', 'KLAC': '정보기술(IT)', 'INTC': '정보기술(IT)', 'MU': '정보기술(IT)',
    'INTU': '정보기술(IT)', 'CSCO': '정보기술(IT)', 'IBM': '정보기술(IT)', 'NOW': '정보기술(IT)', 'SNPS': '정보기술(IT)', 'CDNS': '정보기술(IT)', 'ASML': '정보기술(IT)', 'TSM': '정보기술(IT)',
    'AMZN': '자유소비재', 'TSLA': '자유소비재', 'HD': '자유소비재', 'MCD': '자유소비재', 'NKE': '자유소비재', 'SBUX': '자유소비재', 'LOW': '자유소비재', 'BKNG': '자유소비재', 'TJX': '자유소비재',
    'WMT': '필수소비재', 'COST': '필수소비재', 'PG': '필수소비재', 'KO': '필수소비재', 'PEP': '필수소비재', 'PM': '필수소비재', 'MO': '필수소비재', 'CL': '필수소비재',
    'LLY': '헬스케어', 'UNH': '헬스케어', 'JNJ': '헬스케어', 'ABBV': '헬스케어', 'MRK': '헬스케어', 'TMO': '헬스케어', 'ABT': '헬스케어', 'ISRG': '헬스케어', 'AMGN': '헬스케어', 'PFE': '헬스케어',
    'BRK-B': '금융', 'JPM': '금융', 'V': '금융', 'MA': '금융', 'BAC': '금융', 'WFC': '금융', 'GS': '금융', 'MS': '금융', 'BLK': '금융', 'AXP': '금융', 'SPGI': '금융', 'SCHW': '금융',
    'XOM': '에너지', 'CVX': '에너지', 'COP': '에너지', 'SLB': '에너지', 'EOG': '에너지',
    'LIN': '소재', 'SHW': '소재', 'FCX': '소재', 'NEM': '소재', 'ECL': '소재',
    'NEE': '유틸리티', 'SO': '유틸리티', 'DUK': '유틸리티', 'CEG': '유틸리티',
    'PLD': '부동산', 'AMT': '부동산', 'EQIX': '부동산', 'SPG': '부동산', 'O': '부동산'
  };
  var cDash = c.replace(/\./g, '-');
  if (usOverride[c]) return usOverride[c];
  if (usOverride[cDash]) return usOverride[cDash];   // v0.8.9e: BRK.B처럼 점으로 적은 티커
  if (/REIT|REAL ESTATE|REALTY|PROPERTIES/i.test(nm)) return '부동산';
  var s4 = String(sic || '').slice(0, 4);
  var p2 = s4.slice(0, 2);
  if (!s4) return '기타';   // v0.8.9e: 업종 코드가 없으면 산업재로 단정하지 않음(3분해·섹터 비중 오표시 방지)
  if (/^(357|366|367|737)/.test(s4) || p2 === '36') return '정보기술(IT)';
  if (/^(48|78|79|27)/.test(p2) || s4 === '7311') return '커뮤니케이션 서비스';
  if (/^(283|384|382|80)/.test(s4) || p2 === '80') return '헬스케어';
  if (/^(20|21|54)/.test(p2) || s4 === '2844') return '필수소비재';
  if (/^(23|25|30|31|371|39|52|53|55|56|57|58|59|70|72)/.test(s4) || /^(23|53|56|57|58|59|70)$/.test(p2)) return '자유소비재';
  if (/^(65|6798)/.test(s4) || p2 === '65') return '부동산';
  if (/^(60|61|62|63|64|67)$/.test(p2)) return '금융';
  if (/^(13|29)$/.test(p2) || s4 === '1220') return '에너지';
  if (/^(49)$/.test(p2)) return '유틸리티';
  if (/^(10|14|24|26|28|32|33)$/.test(p2)) return '소재';
  if (/^(15|16|17|34|35|37|38|40|42|44|45|47|50|51|73|87)$/.test(p2)) return '산업재';
  return '산업재';
}

function safeTable_(name) {
  try {
    var sh = ss_().getSheetByName(name);
    if (!sh) return [];
    return readTable_(name);
  } catch (e) {
    return [];
  }
}

function ensureSheetLocal_(name) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh && APP.SHEETS[name]) {
    var head = APP.SHEETS[name];
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    (APP.TEXT_COLUMNS[name] || []).forEach(function (col) {
      var j = head.indexOf(col);
      if (j >= 0 && sh.getMaxRows() > 1) sh.getRange(2, j + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    });
  }
  return sh;
}

function numOrNull_(v) {
  if (v === null || v === undefined || v === '' || v === 'N/A') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}

function compactScoreRow_(r, market) {
  var mkt = String(r.market || market || '').toUpperCase();
  var code = Lib.normCode(mkt, r.code);
  var sec = String(r.sector || '');
  var nm = String(r.name || '');
  var major = mkt === 'KR' ? gicsSectorKR_(sec, code, nm) : gicsSectorUS_(sec, code, nm);
  var naStr = String(r.na_filled || '').trim();
  var naList = naStr ? naStr.split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [];
  var sKeys = ['P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2', 'S1', 'S2', 'F1', 'F2', 'F3', 'F4'];
  var sMap = {};
  sKeys.forEach(function (k) { sMap[k] = numOrNull_(r['s_' + k]); });
  return {
    key: mkt + ':' + code, market: mkt, code: code, name: nm,
    sector: sec, major: major,
    type: String(r.type || '일반'), status: String(r.status || ''),
    total: numOrNull_(r.total), total_known: numOrNull_(r.total_known), total_max: numOrNull_(r.total_max),
    rank_pct: numOrNull_(r.rank_pct), sector_rank: String(r.sector_rank || ''),
    sub_profit: numOrNull_(r.sub_profit), sub_quality: numOrNull_(r.sub_quality),
    sub_growth: numOrNull_(r.sub_growth), sub_value: numOrNull_(r.sub_value), sub_return: numOrNull_(r.sub_return),
    judged: String(r.judged || ''), na_filled: naList, s: sMap,
    roe: numOrNull_(r.roe), per_now: numOrNull_(r.per_now), pbr_now: numOrNull_(r.pbr_now),
    per_pct: numOrNull_(r.per_pct), pbr_pct: numOrNull_(r.pbr_pct),
    netdebt_ebitda: numOrNull_(r.netdebt_ebitda), shr: numOrNull_(r.shr),
    rev_ttm: numOrNull_(r.rev_ttm), ni_ttm: numOrNull_(r.ni_ttm),
    fs_div: String(r.fs_div || ''), latest_report: String(r.latest_report || ''),
    mcap_asof: fmtDate_(r.mcap_asof), badge: String(r.badge || ''), note: String(r.note || ''),
    // v0.8.9i: EV/EBIT·체감 PER·ROA·점검 배지(영업외이익·이익정점의심·레버리지ROE·추정점수)
    ev_ebit: numOrNull_(r.ev_ebit), div_per: numOrNull_(r.div_per), roa: numOrNull_(r.roa),
    flags: String(r.flags || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean)
  };
}

function buildSectorStats_(scores) {
  var byM = {};
  scores.forEach(function (r) {
    if (r.type !== '일반' || r.status !== '순위' || r.total === null) return;
    var m = r.major || '산업재';
    if (!byM[m]) byM[m] = { major: m, count: 0, sum: 0, highCnt: 0, pers: [], pbrs: [], roes: [], tops: [] };
    byM[m].count++;
    byM[m].sum += r.total;
    if (r.total >= 7.0) byM[m].highCnt++;
    if (r.per_now !== null && r.per_now > 0 && r.per_now < 300) byM[m].pers.push(r.per_now);
    if (r.pbr_now !== null && r.pbr_now > 0 && r.pbr_now < 100) byM[m].pbrs.push(r.pbr_now);
    if (r.roe !== null && r.roe > -1 && r.roe < 3) byM[m].roes.push(r.roe);
    byM[m].tops.push({ name: r.name, code: r.code, market: r.market, total: r.total });
  });
  var med = function (arr) {
    if (!arr.length) return null;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  return Object.keys(byM).map(function (k) {
    var x = byM[k];
    x.tops.sort(function (a, b) { return b.total - a.total; });
    var top1 = x.tops[0] || { name: '', code: '', market: '', total: null };
    var top2 = x.tops[1] || null;
    return {
      major: x.major, count: x.count,
      avg: Math.round((x.sum / x.count) * 10) / 10,
      high_pct: Math.round((x.highCnt / x.count) * 100),
      med_per: med(x.pers) !== null ? Math.round(med(x.pers) * 10) / 10 : null,
      med_pbr: med(x.pbrs) !== null ? Math.round(med(x.pbrs) * 100) / 100 : null,
      med_roe: med(x.roes) !== null ? Math.round(med(x.roes) * 1000) / 10 : null,
      top_name: top1.name, top_code: top1.code, top_market: top1.market, top_score: top1.total,
      top2_name: top2 ? top2.name : '', top2_code: top2 ? top2.code : '', top2_score: top2 ? top2.total : null
    };
  }).sort(function (a, b) { return b.avg - a.avg; });
}

/**
 * 보유 종목별 최신 ATR(n). v0.8.9c(Claude): 예전 코드는 존재하지 않는 historySS_()·prices_kr/us 탭을 읽어 항상 빈 값이었다.
 * 1순위 가격 이력 파일(prices_daily: date·market·code·close·volume·high·low) — 머리글 이름으로 읽음
 * 2순위 이력이 n+1일 미만인 종목(미국 등)은 야후 1년 일봉. 결과는 6시간 캐시. 표시용이며 손절 판정(Code.gs)과는 무관.
 */
function computeHoldingAtrMap_(openKeys, atrN) {
  var out = {};
  if (!openKeys || !openKeys.length) return out;
  var cacheKey = 'atr_map_v2_' + atrN + '_' + openKeys.slice().sort().join(',');
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}
  var need = {};
  openKeys.forEach(function (k) { need[k] = true; });
  var byKey = {};
  try {
    var sh = historySheet_();
    if (sh && sh.getLastRow() >= 2) {
      var vals = sh.getDataRange().getValues();
      var head = vals[0].map(function (h) { return String(h || '').trim(); });
      var iD = head.indexOf('date'), iM = head.indexOf('market'), iC = head.indexOf('code'), iCl = head.indexOf('close'), iH = head.indexOf('high'), iL = head.indexOf('low');
      if (iD >= 0 && iM >= 0 && iC >= 0 && iCl >= 0) {
        for (var i = 1; i < vals.length; i++) {
          var r = vals[i];
          var mk = String(r[iM] || '').toUpperCase();
          var k = mk + ':' + Lib.normCode(mk, r[iC]);
          if (!need[k]) continue;
          var close = Number(r[iCl]);
          if (!isFinite(close) || close <= 0) continue;
          var hi = iH >= 0 ? Number(r[iH]) : NaN, lo = iL >= 0 ? Number(r[iL]) : NaN;
          (byKey[k] = byKey[k] || []).push({ date: fmtDate_(r[iD]), high: isFinite(hi) && hi > 0 ? hi : null, low: isFinite(lo) && lo > 0 ? lo : null, close: close });   // 고가·저가가 없으면 손절 엔진(Lib.atr)처럼 계산하지 않고 야후로 넘김
        }
      }
    }
  } catch (e) {}
  var yahooNeed = [];
  openKeys.forEach(function (k) {
    var bars = byKey[k] || [];
    bars.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    var a = bars.length >= atrN + 1 ? Lib.atr(bars.slice(-(atrN + 15)), atrN) : null;
    if (a && isFinite(a) && a > 0) out[k] = a;
    else yahooNeed.push(k);
  });
  if (yahooNeed.length) {
    try {
      var reqs = yahooNeed.map(function (k) {
        var p = k.split(':'), sym = p[0] === 'KR' ? p[1] + '.KS' : p[1].replace(/\./g, '-');
        return { url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?range=3mo&interval=1d', muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } };
      });
      var resps = UrlFetchApp.fetchAll ? UrlFetchApp.fetchAll(reqs) : reqs.map(function (rq) { return UrlFetchApp.fetch(rq.url, rq); });
      yahooNeed.forEach(function (k, idx) {
        try {
          var rsp = resps[idx];
          if (!rsp || (rsp.getResponseCode && rsp.getResponseCode() >= 400)) return;
          var res = JSON.parse(rsp.getContentText()).chart.result[0], q = res.indicators.quote[0], bars = [];
          for (var j = 0; j < res.timestamp.length; j++) {
            var cl = q.close && q.close[j];
            if (!(cl > 0)) continue;
            bars.push({ high: q.high && q.high[j] > 0 ? q.high[j] : cl, low: q.low && q.low[j] > 0 ? q.low[j] : cl, close: cl });
          }
          var a = bars.length >= atrN + 1 ? Lib.atr(bars.slice(-(atrN + 15)), atrN) : null;
          if (a && isFinite(a) && a > 0) out[k] = a;
        } catch (e2) {}
      });
    } catch (e) {}
  }
  try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(out), 21600); } catch (e) {}
  return out;
}

/** 보유 종목의 GICS 11개 섹터 매핑 조회(6시간 캐시) */
function lookupMajorMap_(openKeys) {
  var out = {};
  if (!openKeys || !openKeys.length) return out;
  var cacheKey = 'major_map_gics_v1_' + openKeys.slice().sort().join(',');
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}
  try {
    var need = {};
    openKeys.forEach(function (k) { need[k] = true; });
    [['KR', 'scores'], ['US', 'scores_us']].forEach(function (pair) {
      var m = pair[0], tab = pair[1];
      var sh = ss_().getSheetByName(tab);
      if (!sh || sh.getLastRow() < 2) return;
      var vals = sh.getRange(1, 1, sh.getLastRow(), 4).getValues();
      for (var i = 1; i < vals.length; i++) {
        var c = Lib.normCode(m, vals[i][1]);
        var k = m + ':' + c;
        if (!need[k]) continue;
        var nm = String(vals[i][2] || '');
        var sec = String(vals[i][3] || '');
        out[k] = m === 'KR' ? gicsSectorKR_(sec, c, nm) : gicsSectorUS_(sec, c, nm);
      }
    });
    openKeys.forEach(function (k) {
      if (out[k]) return;
      var parts = k.split(':');
      out[k] = parts[0] === 'KR' ? gicsSectorKR_('', parts[1], '') : gicsSectorUS_('', parts[1], '');
    });
    try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(out), 21600); } catch (e) {}
  } catch (e) {}
  return out;
}

/**
 * 1단계 고속 로딩: 홈·관심·내 자산·시장·기록에 필요한 가벼운 탭만 즉시 반환
 */
function getFastData() {
  var safeKeys = [
    'ATR_N', 'ATR_MULT', 'STOP_STYLE', 'ENTRY_STYLE',
    'CASH_KRW', 'CASH_USD', 'MAX_POSITION_KRW', 'MAX_HOLDINGS', 'MAX_HIT_PCT',
    'T1_RESULT', 'T2_RESULT', 'T3_RESULT', 'LAST_SUCCESS'
  ];
  var settings = {};
  safeKeys.forEach(function (k) { settings[k] = getSetting_(k, ''); });

  var dqRows = safeTable_('dash_quotes');
  var quotesByKey = {};
  var markets = [];
  var fx = 1350;
  dqRows.forEach(function (r) {
    var k = String(r.key || '').trim();
    if (!k) return;
    var item = {
      key: k, name: String(r.name || ''),
      price: numOrNull_(r.price), high52: numOrNull_(r.high52), low52: numOrNull_(r.low52),
      changepct: numOrNull_(r.changepct), closeyest: numOrNull_(r.closeyest),
      tradetime: fmtTs_(r.tradetime), symbol: String(r.symbol || '')
    };
    quotesByKey[k] = item;
    if (k === 'MKT:USDKRW' && item.price && item.price > 0) fx = item.price;
    if (k.indexOf('MKT:') === 0) markets.push(item);
  });

  var rsByKey = {};
  safeTable_('rule_state').forEach(function (r) { if (r.key) rsByKey[String(r.key)] = r; });

  var valByKey = {};
  safeTable_('valuation').forEach(function (r) {
    var m = String(r.market || '').toUpperCase();
    var c = Lib.normCode(m, r.code);
    if (!m || !c) return;
    valByKey[m + ':' + c] = {
      market: m, code: c, name: String(r.name || ''),
      base_value: numOrNull_(r.base_value), low_value: numOrNull_(r.low_value), high_value: numOrNull_(r.high_value),
      currency: String(r.currency || ''), as_of: fmtDate_(r.as_of), method: String(r.method || ''), note: String(r.note || '')
    };
  });

  var qualByKey = {};
  safeTable_('qual').forEach(function (r) {
    var m = String(r.market || '').toUpperCase();
    var c = Lib.normCode(m, r.code);
    if (!m || !c) return;
    qualByKey[m + ':' + c] = {
      updated_at: fmtTs_(r.updated_at), rev_mix: String(r.rev_mix || ''),
      moat_level: String(r.moat_level || ''), moat_tags: String(r.moat_tags || ''),
      swot_s: String(r.swot_s || ''), swot_w: String(r.swot_w || ''),
      swot_o: String(r.swot_o || ''), swot_t: String(r.swot_t || ''),
      pre_mortem: String(r.pre_mortem || ''), source: String(r.source || '')
    };
  });

  var openHoldRows = safeTable_('holdings')
    .filter(function (r) { return String(r.status || 'open').toLowerCase() === 'open' && r.code; });
  var openKeys = openHoldRows.map(function (r) {
    var m = String(r.market || '').toUpperCase();
    return m + ':' + Lib.normCode(m, r.code);
  });
  var atrMap = computeHoldingAtrMap_(openKeys, numOrNull_(settings.ATR_N) || 22);
  var majorMap = lookupMajorMap_(openKeys);

  var holdings = openHoldRows.map(function (r) {
    var m = String(r.market || '').toUpperCase();
    var c = Lib.normCode(m, r.code);
    var k = m + ':' + c;
    var q = quotesByKey[k] || {};
    var v = valByKey[k] || null;
    var rs = rsByKey[k] || {};
    var curPrice = q.price !== null && q.price !== undefined ? q.price : null;
    var stopPrice = numOrNull_(r.stop_price);
    var buyPrice = numOrNull_(r.buy_price);
    var qty = numOrNull_(r.qty) || 0;
    var gapPct = (curPrice !== null && curPrice > 0 && stopPrice !== null)
      ? ((curPrice - stopPrice) / curPrice) * 100 : null;
    var atrVal = atrMap[k] || null;
    if (!atrVal) {
      var m1 = String(rs.detail || '').match(/ATR\d*[\s=:(]+([\d,.]+)/i) || String(r.note || '').match(/ATR\d*\(([\d,.]+)/i);
      if (m1) atrVal = numOrNull_(m1[1].replace(/,/g, ''));
    }
    var atrMult = (curPrice !== null && stopPrice !== null && atrVal && atrVal > 0)
      ? Math.round(((curPrice - stopPrice) / atrVal) * 10) / 10 : null;
    var noteStr = String(r.note || '');
    var buyReason = String(r.buy_reason || '');
    if (!buyReason && noteStr && noteStr.indexOf('손절') !== 0) buyReason = noteStr;
    return {
      key: k, market: m, exchange: String(r.exchange || ''), code: c, name: String(r.name || ''),
      major: majorMap[k] || (m === 'KR' ? gicsSectorKR_('', c, r.name) : gicsSectorUS_('', c, r.name)),
      method: String(r.stop_method || '가치형'),
      buy_date: /^\d{4}-\d{2}-\d{2}$/.test(fmtDate_(r.buy_date)) ? fmtDate_(r.buy_date) : '',
      qty: qty, buy_price: buyPrice, price: curPrice, tradetime: q.tradetime || '',
      stop_price: stopPrice,
      gap_pct: (gapPct !== null && isFinite(gapPct)) ? Math.round(gapPct * 10) / 10 : null,
      atr_mult: (atrMult !== null && isFinite(atrMult)) ? atrMult : null,
      base_value: v ? v.base_value : null,
      buy_reason: buyReason,
      note: noteStr,
      rule_state: String(rs.state || ''),
      rule_detail: String(rs.detail || '')
    };
  });

  var watchlist = safeTable_('watchlist')
    .filter(function (r) { return String(r.status || 'active').toLowerCase() === 'active' && r.code; })
    .map(function (r) {
      var m = String(r.market || '').toUpperCase();
      var c = Lib.normCode(m, r.code);
      var k = m + ':' + c;
      var rs = rsByKey[k] || {};
      var q = quotesByKey[k] || {};
      return {
        key: k, market: m, exchange: String(r.exchange || ''), code: c, name: String(r.name || ''),
        added_date: fmtTs_(r.added_date).slice(0, 10), reason: String(r.reason || ''),
        price: q.price !== undefined ? q.price : null,
        entry_now: String(rs.entry_now || ''), state: String(rs.state || ''),
        detail: String(rs.detail || ''), last_eval: fmtTs_(rs.last_eval)
      };
    });

  var alerts = safeTable_('alerts_log').slice(-20).reverse().map(function (r) {
    var m = String(r.market || '').toUpperCase();
    return {
      ts: fmtTs_(r.ts),
      market: m,
      code: m ? Lib.normCode(m, r.code) : String(r.code || ''),
      type: String(r.type || ''),
      message: String(r.message || '')
    };
  });
  var runLog = safeTable_('run_log').slice(-30).reverse().map(function (r) {
    return {
      ts: fmtTs_(r.ts),
      job: String(r.job || ''),
      status: String(r.status || ''),
      detail: Lib.maskKeys(r.detail || ''),
      duration_ms: numOrNull_(r.duration_ms)
    };
  });

  var usFreshness = '', hasGeminiKey = false;
  try {
    usFreshness = String(props_().getProperty('US_FRESHNESS') || '');
    hasGeminiKey = Boolean(String(props_().getProperty('GEMINI_API_KEY') || '').trim());
  } catch (e) {}

  return {
    version: APP.VERSION,
    generatedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss'),
    fx: fx,
    hasGeminiKey: hasGeminiKey,
    settings: settings,
    holdings: holdings,
    watchlist: watchlist,
    markets: markets,
    valuations: valByKey,
    quals: qualByKey,
    alerts: alerts,
    runLog: runLog,
    usFreshness: usFreshness
  };
}

function getScoresData() {
  var scoresKR = safeTable_('scores').filter(function (r) { return r.code; }).map(function (r) { return compactScoreRow_(r, 'KR'); });
  var scoresUS = safeTable_('scores_us').filter(function (r) { return r.code; }).map(function (r) { return compactScoreRow_(r, 'US'); });
  return {
    scoresKR: scoresKR,
    scoresUS: scoresUS,
    sectorStatsKR: buildSectorStats_(scoresKR),
    sectorStatsUS: buildSectorStats_(scoresUS)
  };
}

function getDashboardData() {
  var fast = getFastData();
  var sc = getScoresData();
  fast.scoresKR = sc.scoresKR;
  fast.scoresUS = sc.scoresUS;
  fast.sectorStatsKR = sc.sectorStatsKR;
  fast.sectorStatsUS = sc.sectorStatsUS;
  return fast;
}

/**
 * 보유 현금(KRW/USD) 및 안전장치(종목당 최대 금액·최대 보유 수·손절 타격 한도) 저장.
 */
function saveCashAndGuards(payload) {
  var p = payload || {};
  var map = [
    ['cashKrw', 'CASH_KRW', '보유 원화 현금(원)', true],
    ['cashUsd', 'CASH_USD', '보유 달러 현금($)', false],
    ['maxPosKrw', 'MAX_POSITION_KRW', '종목당 최대 금액 한도(원)', true],
    ['maxHoldings', 'MAX_HOLDINGS', '최대 보유 종목 수 한도', true],
    ['maxHitPct', 'MAX_HIT_PCT', '1종목 손절 시 최대 총자산 타격 한도(%)', false]
  ];
  map.forEach(function (spec) {
    if (p[spec[0]] === undefined) return;
    var raw = String(p[spec[0]]).replace(/,/g, '').trim();
    if (raw === '') {
      setSetting_(spec[1], '', spec[2]);
    } else {
      var n = Number(raw);
      if (isFinite(n) && n >= 0) {
        var val = spec[3] ? Math.round(n) : Math.round(n * 100) / 100;
        setSetting_(spec[1], val, spec[2]);
      }
    }
  });
  return { ok: true, savedAt: nowLocal_('KR', 'HH:mm:ss') };
}

/** v0.8.9d: 보유 종목 칸 위치는 머리글 이름으로 찾는다(빈 칸은 APP 기본 순서로 보충). */
function holdingsHeadMap_(sh) {
  var head = APP.SHEETS.holdings;
  var lastCol = Math.max(sh.getLastColumn ? sh.getLastColumn() : head.length, head.length);
  var cur = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
  var map = {};
  head.forEach(function (h, i) {
    var j = cur.indexOf(h);
    if (j < 0 && !cur[i]) { sh.getRange(1, i + 1).setValue(h).setFontWeight('bold'); j = i; cur[i] = h; }
    map[h] = j >= 0 ? j + 1 : 0;
  });
  map._width = Math.max(lastCol, head.length);
  return map;
}

/** v0.8.9d: 열린(open) 보유 행 번호를 찾는다. 없으면 0. */
function findOpenHoldingRow_(sh, hm, m, c) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var vals = sh.getRange(2, 1, last - 1, hm._width).getValues();
  for (var i = 0; i < vals.length; i++) {
    var rm = String(vals[i][hm.market - 1] || '').toUpperCase();
    var rc = Lib.normCode(rm, vals[i][hm.code - 1]);
    var st = String(vals[i][hm.status - 1] || 'open').toLowerCase();
    if (rm === m && rc === c && st === 'open') return i + 2;
  }
  return 0;
}

/** v0.8.9d: 날짜 문자열 검사(yyyy-MM-dd, 실제 있는 날짜, 오늘 이후 금지). 통과하면 문자열, 아니면 null. */
function validYmd_(v, todayYmd) {
  var s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  var d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  if (todayYmd && s > todayYmd) return null;
  return s;
}

/**
 * v0.8.9e: 매도 마감·새 보유 추가 때 그 종목의 지난 손절 충족 상태(stop_alert_date·stop_at_breach)를 지운다.
 * 지우지 않으면 같은 종목을 다시 샀을 때 예전 충족일로 "[긴급 손절] 손절 미실행 확인" 메일이 매일 온다(시나리오 시험에서 확인).
 * 진입 관측 상태(ever_alerted 등)는 건드리지 않는다.
 */
function resetStopState_(key) {
  var sh = ss_().getSheetByName('rule_state');
  if (!sh || sh.getLastRow() < 2) return false;
  var head = sh.getRange(1, 1, 1, sh.getLastColumn ? sh.getLastColumn() : APP.SHEETS.rule_state.length).getValues()[0].map(String);
  var jk = head.indexOf('key'), jd = head.indexOf('stop_alert_date'), jb = head.indexOf('stop_at_breach');
  if (jk < 0 || jd < 0) return false;
  var vals = sh.getRange(2, jk + 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === key) {
      sh.getRange(i + 2, jd + 1).setValue('');
      if (jb >= 0) sh.getRange(i + 2, jb + 1).setValue('');
      ['appr_now', 'appr_ever', 'appr_off', 'dd_now', 'dd_ever', 'dd_off'].forEach(function (h) { var j = head.indexOf(h); if (j >= 0) sh.getRange(i + 2, j + 1).setValue(''); });   // v0.9.0 새 보유는 접근·하락 알림도 처음부터
      return true;
    }
  }
  return false;
}

/**
 * v0.8.9e: 보유 추가 전에 GOOGLEFINANCE가 그 거래소:코드로 현재가를 주는지 확인한다(전용 탭 quote_check · 엔진의 quotes 탭과 분리).
 * 거래소를 잘못 고르면 현재가가 비고 손절 판정이 매일 "시세 없음"으로 보류되므로, 값이 나오는 거래소를 먼저 고르게 한다.
 */
function checkGfExchanges_(m, c, exchanges) {
  var out = [];
  try {
    var sh = ss_().getSheetByName('quote_check') || ss_().insertSheet('quote_check');
    try { if (sh.hideSheet) sh.hideSheet(); } catch (e0) {}
    var last = sh.getLastRow();
    if (last > 0) sh.getRange(1, 1, last, 2).clearContent();
    var rows = exchanges.map(function (ex, i) { return [ex + ':' + c, '=IFERROR(GOOGLEFINANCE($A' + (i + 1) + ',"price"),"")']; });
    sh.getRange(1, 1, rows.length, 2).setValues(rows);
    var vals = null;
    for (var t = 0; t < 4; t++) {
      SpreadsheetApp.flush();
      Utilities.sleep(t === 0 ? 1500 : 2000);
      vals = sh.getRange(1, 1, rows.length, 2).getValues();
      if (!vals.some(function (r) { return String(r[1]).indexOf('Loading') >= 0; })) break;
    }
    exchanges.forEach(function (ex, i) {
      var p = vals ? numOrNull_(vals[i][1]) : null;
      out.push({ exchange: ex, price: (p !== null && p > 0) ? p : null });
    });
  } catch (e) {}
  return out;
}

function clearSplit3Cache_(m, c) {
  try { CacheService.getScriptCache().remove('split3_v1_' + m + '_' + c); } catch (e) {}
}

/**
 * 보유 종목의 수량(qty)·평단가(buy_price)·손절유형(stop_method)·매수이유(buy_reason)·매수일(buy_date)만 수정.
 * 손절가(stop_price)와 손절 자동 기록(note)은 실수 방지를 위해 절대 수정하지 않음.
 * v0.8.9d: 매수일 추가, 칸 위치를 머리글 이름으로 찾음, 잠금 사용.
 */
function updateHoldingRow(market, code, qty, buyPrice, stopMethod, buyReason, buyDate) {
  var m = String(market || '').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = ss_().getSheetByName('holdings');
  if (!sh || sh.getLastRow() < 2) return { ok: false, message: 'holdings 시트가 없습니다.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, message: '다른 작업이 진행 중이에요. 잠시 뒤 다시 눌러 주세요.' };
  try {
    var hm = holdingsHeadMap_(sh);
    var rowIdx = findOpenHoldingRow_(sh, hm, m, c);
    if (!rowIdx) return { ok: false, message: '보유 중인 종목을 찾지 못했습니다.' };
    var today = nowLocal_('KR', 'yyyy-MM-dd');
    if (buyDate !== undefined && buyDate !== null && String(buyDate).trim() !== '') {
      var bd = validYmd_(buyDate, today);
      if (!bd) return { ok: false, message: '매수일은 오늘 이전 날짜(예: 2026-11-03)로 넣어 주세요.' };
      sh.getRange(rowIdx, hm.buy_date).setValue(bd);
    }
    if (qty !== undefined && qty !== '' && isFinite(Number(qty)) && Number(qty) === 0) {
      return { ok: false, message: '수량 0은 저장하지 않아요. 전부 팔았으면 [삭제]를 눌러 매도 마감으로 기록해 주세요(손절 감시도 그때 멈춰요).' };
    }
    if (qty !== undefined && qty !== '' && isFinite(Number(qty)) && Number(qty) > 0) {
      sh.getRange(rowIdx, hm.qty).setValue(Number(qty));
    }
    if (buyPrice !== undefined && buyPrice !== '' && isFinite(Number(buyPrice)) && Number(buyPrice) >= 0) {
      sh.getRange(rowIdx, hm.buy_price).setValue(Number(buyPrice));
    }
    if (stopMethod === '가치형' || stopMethod === '추세형') {
      sh.getRange(rowIdx, hm.stop_method).setValue(stopMethod);
    }
    if (buyReason !== undefined && hm.buy_reason) {
      sh.getRange(rowIdx, hm.buy_reason).setValue(String(buyReason).slice(0, 200));
    }
    clearSplit3Cache_(m, c);
    return { ok: true, savedAt: nowLocal_('KR', 'HH:mm:ss') };
  } finally {
    lock.releaseLock();
  }
}

/**
 * v0.8.9d: 보유 종목 매도 마감. status='closed', 매도일(sell_date)·매도가(sell_price, 선택)를 기록하고 행은 이력으로 남긴다.
 * (v0.8.6~0.8.9c은 없는 'exit_date' 칸을 찾느라 매도일이 기록되지 않던 문제 수정)
 */
function closeHoldingRow(market, code, sellDate, sellPrice) {
  var m = String(market || '').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = ss_().getSheetByName('holdings');
  if (!sh || sh.getLastRow() < 2) return { ok: false, message: 'holdings 시트가 없습니다.' };
  var today = nowLocal_('KR', 'yyyy-MM-dd');
  var sd = (sellDate === undefined || sellDate === null || String(sellDate).trim() === '') ? today : validYmd_(sellDate, today);
  if (!sd) return { ok: false, message: '매도일은 오늘 이전 날짜로 넣어 주세요.' };
  var sp = null;
  if (sellPrice !== undefined && sellPrice !== null && String(sellPrice).trim() !== '') {
    sp = Number(sellPrice);
    if (!isFinite(sp) || sp <= 0) return { ok: false, message: '매도가는 0보다 큰 숫자로 넣거나 비워 두세요.' };
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, message: '다른 작업이 진행 중이에요. 잠시 뒤 다시 눌러 주세요.' };
  try {
    var hm = holdingsHeadMap_(sh);
    var rowIdx = findOpenHoldingRow_(sh, hm, m, c);
    if (!rowIdx) return { ok: false, message: '보유 중인 종목을 찾지 못했습니다.' };
    var bdOld = hm.buy_date ? fmtDate_(sh.getRange(rowIdx, hm.buy_date).getValue()) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(bdOld) && sd < bdOld) return { ok: false, message: '매도일(' + sd + ')이 매수일(' + bdOld + ')보다 앞이에요. 날짜를 확인해 주세요.' };
    sh.getRange(rowIdx, hm.status).setValue('closed');
    if (hm.sell_date) sh.getRange(rowIdx, hm.sell_date).setValue(sd);
    resetStopState_(m + ':' + c);
    if (hm.sell_price && sp !== null) sh.getRange(rowIdx, hm.sell_price).setValue(sp);
    clearSplit3Cache_(m, c);
    return { ok: true, closedAt: nowLocal_('KR', 'HH:mm:ss'), sellDate: sd };
  } finally {
    lock.releaseLock();
  }
}

/**
 * v0.8.9d: 보유 추가 화면용 조회(읽기 전용). 이름·거래소·이미 보유 여부·ATR(참고 손절가 계산용)을 돌려준다.
 * 금액(수량·평단가)은 돌려주지 않는다.
 */
function lookupHoldingCandidate(market, code) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  if (!c || (m !== 'KR' && m !== 'US')) return { ok: false, message: '시장과 종목 코드를 확인해 주세요.' };
  if (m === 'KR' && !/^[0-9A-Z]{6}$/.test(c)) return { ok: false, message: '한국 종목 코드는 6자리예요(예: 005930, 신규 상장은 영문 섞임 가능).' };
  if (m === 'US' && !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(c)) return { ok: false, message: '미국 티커를 확인해 주세요(예: AAPL, BRK.B).' };
  var name = '', exchange = '', found = false;
  if (m === 'KR') {
    safeTable_('universe').forEach(function (u) {
      if (found || Lib.normCode('KR', u.code) !== c) return;
      found = true; name = String(u.name || '');
      exchange = /KOSDAQ/i.test(String(u.mkt || '')) ? 'KOSDAQ' : 'KRX';
    });
  } else {
    safeTable_('scores_us').forEach(function (r) {
      if (!name && Lib.normCode('US', r.code) === c) name = String(r.name || '');
    });
    exchange = lookupUsExchange_(c);
    found = !!(name || exchange);
  }
  var sh = ss_().getSheetByName('holdings');
  var already = false;
  if (sh && sh.getLastRow() >= 2) already = !!findOpenHoldingRow_(sh, holdingsHeadMap_(sh), m, c);
  var atrN = numOrNull_(getSetting_('ATR_N', 22)) || 22;
  var atrMult = numOrNull_(getSetting_('ATR_MULT', 3)) || 3;
  var atr = null;
  try { atr = computeHoldingAtrMap_([m + ':' + c], atrN)[m + ':' + c] || null; } catch (e) { atr = null; }
  var cands = m === 'KR' ? ['KRX', 'KOSDAQ'] : ['NASDAQ', 'NYSE', 'NYSEARCA', 'NYSEAMERICAN'];
  if (exchange) cands = [exchange].concat(cands.filter(function (x) { return x !== exchange; }));
  var listed = exchange;
  var qc = checkGfExchanges_(m, c, cands);
  var working = qc.filter(function (q) { return q.price !== null; });
  var quoteExchange = working.length ? working[0].exchange : '';
  var lastPrice = working.length ? working[0].price : null;
  return { ok: true, market: m, code: c, name: name, exchange: quoteExchange || exchange || (m === 'KR' ? 'KRX' : ''), listedExchange: listed, quoteOk: !!working.length, lastPrice: lastPrice, quoteChecked: qc.length > 0, found: found, alreadyOpen: already, atr: atr, atrN: atrN, atrMult: atrMult };
}

/**
 * v0.8.9d: 보유 종목 추가(매수 기록). 손절가는 처음 한 번 여기서만 넣는다(이후 수정 화면에서는 보호).
 * 같은 종목이 이미 보유 중이면 merge=true일 때만 추가 매수로 합친다
 * (수량 합산·평단가 가중평균, 매수일·손절가·손절 기록은 그대로).
 * p: {market, code, name, exchange, buyDate, buyPrice, qty, stopPrice, stopMethod, buyReason, merge}
 */
function addHoldingRow(p) {
  p = p || {};
  var m = String(p.market || '').toUpperCase();
  if (m !== 'KR' && m !== 'US') return { ok: false, message: '시장(한국/미국)을 골라 주세요.' };
  var c = Lib.normCode(m, p.code);
  if (!c) return { ok: false, message: '종목 코드를 넣어 주세요.' };
  if (m === 'KR' && !/^[0-9A-Z]{6}$/.test(c)) return { ok: false, message: '한국 종목 코드는 6자리예요(예: 005930, 신규 상장은 영문 섞임 가능).' };
  if (m === 'US' && !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(c)) return { ok: false, message: '미국 티커를 확인해 주세요(예: AAPL, BRK.B).' };
  var today = nowLocal_('KR', 'yyyy-MM-dd');
  var bd = validYmd_(p.buyDate, today);
  if (!bd) return { ok: false, message: '매수일은 오늘 이전 날짜(예: 2026-11-03)로 넣어 주세요.' };
  var qty = Number(p.qty), bp = Number(p.buyPrice);
  if (!isFinite(qty) || qty <= 0) return { ok: false, message: '수량은 0보다 큰 숫자로 넣어 주세요.' };
  if (!isFinite(bp) || bp <= 0) return { ok: false, message: '평단가(매수가)는 0보다 큰 숫자로 넣어 주세요.' };
  var method = (p.stopMethod === '가치형' || p.stopMethod === '추세형') ? p.stopMethod : '';
  if (!method) return { ok: false, message: '손절 유형(가치형/추세형)을 골라 주세요.' };
  var ex = String(p.exchange || '').trim().toUpperCase();
  if (m === 'KR' && ex !== 'KOSDAQ') ex = 'KRX';
  if (m === 'US' && !/^(NASDAQ|NYSE|NYSEARCA|NYSEAMERICAN|BATS)$/.test(ex)) return { ok: false, message: '미국 종목은 거래소(NASDAQ/NYSE 등)를 골라 주세요. 현재가를 불러오는 데 필요해요.' };

  var sh = ensureSheetLocal_('holdings');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, message: '다른 작업이 진행 중이에요. 잠시 뒤 다시 눌러 주세요.' };
  try {
    var hm = holdingsHeadMap_(sh);
    var exist = findOpenHoldingRow_(sh, hm, m, c);
    if (exist) {
      if (p.merge !== true) return { ok: false, exists: true, message: '이미 보유 중인 종목이에요.' };
      var oldQty = Number(sh.getRange(exist, hm.qty).getValue()) || 0;
      var oldBp = Number(sh.getRange(exist, hm.buy_price).getValue()) || 0;
      if (!(oldQty > 0) || !(oldBp > 0)) return { ok: false, message: '기존 보유 행의 수량이나 평단가가 비어 있어 평단가를 합쳐 계산할 수 없어요. 표에서 기존 수량·평단가를 먼저 저장해 주세요.' };
      var newQty = oldQty + qty;
      var avg = (oldQty * oldBp + qty * bp) / newQty;
      avg = m === 'KR' ? Math.round(avg) : Math.round(avg * 100) / 100;
      sh.getRange(exist, hm.qty).setValue(newQty);
      sh.getRange(exist, hm.buy_price).setValue(avg);
      if (hm.exchange && ex && String(sh.getRange(exist, hm.exchange).getValue() || '').toUpperCase() !== ex) sh.getRange(exist, hm.exchange).setValue(ex);   // 확인된 거래소로 바로잡기
      clearSplit3Cache_(m, c);
      return { ok: true, merged: true, savedAt: nowLocal_('KR', 'HH:mm:ss') };
    }
    var stop = Number(p.stopPrice);
    if (!isFinite(stop) || stop <= 0) return { ok: false, message: '처음 손절가를 넣어 주세요. 비워 두면 매일 "손절가 누락" 알림이 가요.' };
    var rec = {
      market: m, exchange: ex, code: c, name: String(p.name || c).slice(0, 60),
      buy_date: bd, buy_price: bp, qty: qty, stop_price: stop, stop_method: method,
      status: 'open', sell_date: '', sell_price: '', note: '', buy_reason: String(p.buyReason || '').slice(0, 200)
    };
    var row = [];
    for (var j = 0; j < hm._width; j++) row.push('');
    APP.SHEETS.holdings.forEach(function (h) { if (hm[h]) row[hm[h] - 1] = rec[h]; });
    var nextRow = Math.max(2, sh.getLastRow() + 1);
    sh.getRange(nextRow, hm.code).setNumberFormat('@');
    sh.getRange(nextRow, 1, 1, hm._width).setValues([row]);
    resetStopState_(m + ':' + c);
    var dq = ensureDashQuoteRows_(nextRow);
    clearSplit3Cache_(m, c);
    return { ok: true, added: true, row: nextRow, quoteRowsOk: dq.ok, quoteMsg: dq.message || '', savedAt: nowLocal_('KR', 'HH:mm:ss') };
  } finally {
    lock.releaseLock();
  }
}

/**
 * v0.8.9e: 보유 종목 현재가가 비면 거래소를 다시 확인해 현재가가 나오는 거래소로 바로잡는다(코드·수량·손절가는 그대로).
 */
function fixHoldingExchange(market, code) {
  var m = String(market || '').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = ss_().getSheetByName('holdings');
  if (!sh || sh.getLastRow() < 2) return { ok: false, message: 'holdings 시트가 없습니다.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, message: '다른 작업이 진행 중이에요. 잠시 뒤 다시 눌러 주세요.' };
  try {
    var hm = holdingsHeadMap_(sh);
    var rowIdx = findOpenHoldingRow_(sh, hm, m, c);
    if (!rowIdx) return { ok: false, message: '보유 중인 종목을 찾지 못했습니다.' };
    var cur = String(sh.getRange(rowIdx, hm.exchange).getValue() || '').trim().toUpperCase();
    var cands = m === 'KR' ? ['KRX', 'KOSDAQ'] : ['NASDAQ', 'NYSE', 'NYSEARCA', 'NYSEAMERICAN'];
    if (cur) cands = [cur].concat(cands.filter(function (x) { return x !== cur; }));
    var qc = checkGfExchanges_(m, c, cands).filter(function (q) { return q.price !== null; });
    if (!qc.length) return { ok: false, message: '어느 거래소로도 현재가가 나오지 않아요. 종목 코드가 맞는지 확인해 주세요.' };
    if (qc[0].exchange === cur) return { ok: true, changed: false, exchange: cur, message: '거래소(' + cur + ')는 맞아요. 시세가 잠시 늦는 것 같아요. 1~2분 뒤 새로고침해 주세요.' };
    sh.getRange(rowIdx, hm.exchange).setValue(qc[0].exchange);
    return { ok: true, changed: true, exchange: qc[0].exchange, from: cur, message: '거래소를 ' + (cur || '빈 값') + ' → ' + qc[0].exchange + '로 바로잡았어요. 1~2분 뒤 새로고침하면 현재가가 보여요.' };
  } finally {
    lock.releaseLock();
  }
}

/** dash_quotes 한 줄(보유 행 r과 같은 줄)의 수식. 매도 마감(closed) 행은 비워 GOOGLEFINANCE 호출을 줄인다. */
function dashQuoteFormulas_(r, hm) {
  var L = function (h) { var n = hm[h], s = ''; while (n > 0) { var k = (n - 1) % 26; s = String.fromCharCode(65 + k) + s; n = Math.floor((n - 1) / 26); } return 'holdings!' + s + r; };
  var gf = function (attr) { return '=IF(A' + r + '="","",IFERROR(GOOGLEFINANCE(I' + r + ',"' + attr + '"),""))'; };
  return [
    '=IF(OR(' + L('code') + '="",' + L('status') + '="closed"),"",' + L('market') + '&":"&IF(' + L('market') + '="KR",TEXT(' + L('code') + ',"000000"),UPPER(' + L('code') + ')))',
    '=IF(A' + r + '="","",' + L('name') + ')',
    gf('price'), gf('high52'), gf('low52'), gf('changepct'), gf('closeyest'),
    '=IF(A' + r + '="","",IFERROR(TEXT(GOOGLEFINANCE(I' + r + ',"tradetime"),"yyyy-mm-dd hh:mm"),""))',
    '=IF(A' + r + '="","",' + L('exchange') + '&":"&MID(A' + r + ',4,20))'
  ];
}

/**
 * v0.8.9d: dash_quotes는 holdings와 같은 줄 번호로 짝지어진 수식 줄(2~19행, 18칸)이라 보유 행이 늘면 현재가가 비었다.
 * 보유 마지막 줄 + 여유 5줄까지 수식 줄이 있도록 시장 지수(MKT:) 줄 앞에 줄을 끼워 넣고, 수식 줄 전체를 같은 식으로 다시 쓴다.
 * 시장 지수 줄(MKT:)은 건드리지 않는다. 구조를 못 알아보면 쓰지 않고 이유만 돌려준다.
 */
function ensureDashQuoteRows_(holdLastRow) {
  var dq = ss_().getSheetByName('dash_quotes');
  var hs = ss_().getSheetByName('holdings');
  if (!dq || !hs) return { ok: false, message: 'dash_quotes 탭이 없어요.' };
  var last = dq.getLastRow();
  if (last < 2) return { ok: false, message: 'dash_quotes 구조를 알아보지 못했어요.' };
  var colA = dq.getRange(1, 1, last, 1);
  var f = colA.getFormulas(), v = colA.getValues();
  var mirrorEnd = 1, firstMkt = 0;
  for (var i = 1; i < last; i++) {
    var fx = String(f[i][0] || ''), vx = String(v[i][0] || '');
    if (!firstMkt && /^MKT:/.test(vx) && !fx) { firstMkt = i + 1; break; }
    if (/holdings!/i.test(fx)) mirrorEnd = i + 1;
  }
  if (mirrorEnd < 2 || !firstMkt) return { ok: false, message: 'dash_quotes 구조를 알아보지 못했어요.' };
  var hm = holdingsHeadMap_(hs);
  var need = Math.max(holdLastRow || hs.getLastRow(), hs.getLastRow()) + 5;
  if (need > mirrorEnd) {
    var add = need - mirrorEnd;
    var gap = firstMkt - mirrorEnd - 1;   // 수식 줄과 MKT 줄 사이 빈 줄
    if (add > gap) dq.insertRowsBefore(firstMkt, add - gap);
    mirrorEnd = need;
  }
  var rows = [];
  for (var r = 2; r <= mirrorEnd; r++) rows.push(dashQuoteFormulas_(r, hm));
  dq.getRange(2, 1, rows.length, 9).setFormulas(rows);
  return { ok: true, rows: mirrorEnd - 1 };
}

/** v0.8.9: 미국 종목 거래소는 universe_us 탭에서 찾고, 없으면 비워 둔다(GOOGLEFINANCE가 티커만으로 찾음). NASDAQ 고정 금지. */
function lookupUsExchange_(code) {
  var c = Lib.normCode('US', code);
  var rows = safeTable_('universe_us');
  for (var i = 0; i < rows.length; i++) {
    if (Lib.normCode('US', rows[i].code) === c) return String(rows[i].exchange || '').trim().toUpperCase();
  }
  return '';
}

/**
 * 관심 종목 켜기/끄기. v0.8.9: 머리글 이름으로 칸 위치를 찾고, 새 행은 머리글 칸 수(11칸)에 맞춰 쓴다.
 * 한국 코드는 앞자리 0이 지워지지 않게 쓰기 전에 텍스트 서식을 먼저 적용한다.
 */
function toggleWatchlistItem(market, code, name, exchange, reason) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  if (!c) return { ok: false, error: '종목 코드가 비어 있어요.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, error: '다른 작업이 진행 중이에요. 잠시 뒤 다시 눌러 주세요.' };
  try {
    var sh = ensureSheetLocal_('watchlist');
    var head = APP.SHEETS.watchlist;
    var col = function (h) { return head.indexOf(h) + 1; };
    var today = nowLocal_('KR', 'yyyy-MM-dd');
    var lastRow = sh.getLastRow();
    if (lastRow >= 2) {
      var vals = sh.getRange(2, 1, lastRow - 1, head.length).getValues();
      for (var i = 0; i < vals.length; i++) {
        var rm = String(vals[i][col('market') - 1] || '').toUpperCase();
        var rc = Lib.normCode(rm, vals[i][col('code') - 1]);
        if (rm === m && rc === c) {
          var r = i + 2;
          var curActive = String(vals[i][col('status') - 1] || 'active').toLowerCase() === 'active';
          if (curActive) {
            sh.getRange(r, col('status')).setValue('removed');
            sh.getRange(r, col('removed_date')).setValue(today);
            sh.getRange(r, col('removed_reason')).setValue('웹 앱에서 해제');
          } else {
            sh.getRange(r, col('status')).setValue('active');
            sh.getRange(r, col('added_date')).setValue(today);
            sh.getRange(r, col('removed_date')).setValue('');
            sh.getRange(r, col('removed_reason')).setValue('');
            if (reason) sh.getRange(r, col('reason')).setValue(String(reason).slice(0, 200));
          }
          return { ok: true, watched: !curActive };
        }
      }
    }
    var ex = String(exchange || '').trim().toUpperCase() || (m === 'KR' ? 'KRX' : lookupUsExchange_(c));
    var rec = { market: m, exchange: ex, code: c, name: String(name || c), added_date: today, reason: String(reason || '').slice(0, 200), status: 'active' };
    var row = head.map(function (h) { return rec.hasOwnProperty(h) ? rec[h] : ''; });
    var nextRow = Math.max(2, lastRow + 1);
    sh.getRange(nextRow, col('code')).setNumberFormat('@');
    sh.getRange(nextRow, 1, 1, head.length).setValues([row]);
    return { ok: true, watched: true };
  } finally {
    lock.releaseLock();
  }
}

function updateWatchReason(market, code, reason) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = ss_().getSheetByName('watchlist');
  if (!sh || sh.getLastRow() < 2) return { ok: false };
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, APP.SHEETS.watchlist.length).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || '').toUpperCase() === m && Lib.normCode(m, vals[i][2]) === c) {
      sh.getRange(i + 2, 6).setValue(String(reason || '').slice(0, 200));
      return { ok: true, savedAt: nowLocal_('KR', 'HH:mm:ss') };
    }
  }
  return { ok: false };
}

/** v0.8.9: qual.source 값. ai_fast·ai_deep(웹 앱 AI)과 빈 값(예전 AI 저장분)만 AI가 덮어쓸 수 있다. 그 밖의 값(manual·gemini_app 등)은 보호. */
var QUAL_AI_SOURCES_ = ['', 'ai_fast', 'ai_deep'];
function qualIsProtected_(src) { return QUAL_AI_SOURCES_.indexOf(String(src || '').trim().toLowerCase()) < 0; }

/** 정성 분석 저장. 반환 {saved, updated_at, source}. 직접 작성 등 보호된 행은 덮어쓰지 않는다(saved:false). */
function saveQualNote_(market, code, name, fields, source) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var f = fields || {};
  var src = String(source || 'ai_fast');
  var sh = ensureSheetLocal_('qual');
  var head = APP.SHEETS.qual;
  var srcCol = head.indexOf('source') + 1;
  if (String(sh.getRange(1, srcCol).getValue() || '') !== 'source') sh.getRange(1, srcCol).setValue('source');   // 예전 12칸 시트 자동 보강
  var today = nowLocal_('KR', 'yyyy-MM-dd');
  var rec = {
    market: m, code: c, name: String(name || c), updated_at: today,
    rev_mix: String(f.rev_mix || '').slice(0, 300),
    moat_level: String(f.moat_level || '').slice(0, 40),
    moat_tags: String(f.moat_tags || '').slice(0, 200),
    swot_s: String(f.swot_s || '').slice(0, 300),
    swot_w: String(f.swot_w || '').slice(0, 300),
    swot_o: String(f.swot_o || '').slice(0, 300),
    swot_t: String(f.swot_t || '').slice(0, 300),
    pre_mortem: String(f.pre_mortem || '').slice(0, 300),
    source: src
  };
  var row = head.map(function (h) { return rec.hasOwnProperty(h) ? rec[h] : ''; });
  var lastRow = sh.getLastRow();
  var target = 0;
  if (lastRow >= 2) {
    var vals = sh.getRange(2, 1, lastRow - 1, head.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').toUpperCase() === m && Lib.normCode(m, vals[i][1]) === c) {
        var cur = vals[i][srcCol - 1];
        if (qualIsProtected_(cur) && !qualIsProtected_(src)) return { saved: false, updated_at: String(vals[i][3] || ''), source: String(cur) };
        target = i + 2;
        break;
      }
    }
  }
  if (!target) target = Math.max(2, lastRow + 1);
  if (m === 'KR') sh.getRange(target, 2).setNumberFormat('@');
  sh.getRange(target, 1, 1, head.length).setValues([row]);
  return { saved: true, updated_at: today, source: src };
}

function refreshSingleStock(market, code) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var tabName = m === 'US' ? 'scores_us' : 'scores';
  var row = safeTable_(tabName).filter(function (r) { return Lib.normCode(m, r.code) === c; })[0];
  if (!row) return { ok: false, message: '점수 표에서 종목을 찾지 못했습니다.' };

  var exch = m === 'KR' ? 'KRX' : 'NASDAQ';
  if (m === 'US') {
    var dqHit = safeTable_('dash_quotes').filter(function (d) { return d.key === m + ':' + c; })[0];
    if (dqHit && dqHit.symbol && String(dqHit.symbol).indexOf(':') > 0) exch = String(dqHit.symbol).split(':')[0];
  }
  var quotes = {};
  try { quotes = readQuotes_([{ market: m, exchange: exch, code: c, name: row.name }]); } catch (e) {}
  var q = quotes[m + ':' + c];
  if (!q || !(q.price > 0)) {
    if (m === 'US' && exch === 'NASDAQ') {
      try { quotes = readQuotes_([{ market: m, exchange: 'NYSE', code: c, name: row.name }]); q = quotes[m + ':' + c]; } catch (e) {}
    }
  }
  if (!q || !(q.price > 0)) return { ok: false, message: '실시간 시세를 불러오지 못했습니다. (장외·휴장 또는 종목 코드 확인)' };

  var ni = numOrNull_(row.ni_ttm);
  var mcapLive = (q.marketcap && q.marketcap > 0) ? q.marketcap : null;
  var perOld = numOrNull_(row.per_now);
  var pbrOld = numOrNull_(row.pbr_now);
  var perLive = (mcapLive && ni && ni > 0) ? Math.round((mcapLive / ni) * 10) / 10 : null;
  var pbrLive = (perLive && perOld && perOld > 0 && pbrOld && pbrOld > 0)
    ? Math.round((pbrOld * (perLive / perOld)) * 100) / 100 : null;

  return {
    ok: true, key: m + ':' + c, price: q.price, high52: q.high52 || null,
    marketcap: mcapLive, per_live: perLive, pbr_live: pbrLive,
    tradetime: fmtTs_(q.tradetime),
    refreshedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss')
  };
}

/** 주요 경제지 우선 + 일반 최신 RSS 폴백(엔비디아 등 최신 이슈 누락 방지) */
function fetchMajorNews_(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var q = m === 'KR' ? (name + ' 주가 OR 실적 OR 공시') : (name + ' OR ' + code + ' stock');
  var url = m === 'KR'
    ? 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=ko&gl=KR&ceid=KR:ko'
    : 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=en-US&gl=US&ceid=US:en';
  var allow = m === 'KR'
    ? /(한국경제|한경|매일경제|매경|서울경제|파이낸셜뉴스|머니투데이|이데일리|조선비즈|연합뉴스|연합인포맥스|아시아경제|헤럴드경제|비즈니스워치)/i
    : /(Reuters|Bloomberg|Wall Street Journal|WSJ|Financial Times|CNBC|Barron|MarketWatch|Yahoo Finance|Seeking Alpha|Investor's Business Daily|AP News)/i;
  var majorList = [], otherList = [];
  try {
    var xml = UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText();
    var doc = XmlService.parse(xml);
    var ch = doc.getRootElement().getChild('channel');
    if (!ch) return [];
    var items = ch.getChildren('item');
    for (var i = 0; i < items.length && (majorList.length < 5 || otherList.length < 5); i++) {
      var title = String(items[i].getChildText('title') || '');
      var link = String(items[i].getChildText('link') || '');
      var pub = fmtTs_(items[i].getChildText('pubDate') || '').slice(0, 10);
      var srcEl = items[i].getChild('source');
      var src = srcEl ? String(srcEl.getText() || '') : '';
      var rec = { title: title.replace(/\s*-\s*[^-]+$/, '').slice(0, 110), source: src || '뉴스', date: pub, url: link };
      if (allow.test(src) || allow.test(title)) {
        if (majorList.length < 5) majorList.push(rec);
      } else if (otherList.length < 5) {
        otherList.push(rec);
      }
    }
  } catch (e) {}
  return majorList.concat(otherList).slice(0, 5);
}

function getStockExtras(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var filings = [];

  if (m === 'KR') {
    var dartKey = '';
    try { dartKey = String(props_().getProperty('DART_KEY') || '').trim(); } catch (e) {}
    var uni = safeTable_('universe').filter(function (u) { return Lib.normCode('KR', u.code) === c; })[0];
    var corpCode = uni && uni.corp_code ? String(uni.corp_code).padStart(8, '0') : '';
    if (dartKey && corpCode) {
      try {
        var bgn = Utilities.formatDate(new Date(Date.now() - 180 * 86400000), 'Asia/Seoul', 'yyyyMMdd');
        var u = 'https://opendart.fss.or.kr/api/list.json?crtfc_key=' + encodeURIComponent(dartKey) +
          '&corp_code=' + encodeURIComponent(corpCode) + '&bgn_de=' + bgn + '&page_count=5';
        var res = JSON.parse(UrlFetchApp.fetch(u, { muteHttpExceptions: true }).getContentText());
        if (res && res.status === '000' && res.list) {
          filings = res.list.slice(0, 5).map(function (x) {
            return {
              date: String(x.rcept_dt || '').replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'),
              title: String(x.report_nm || ''),
              url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + encodeURIComponent(x.rcept_no || '')
            };
          });
        }
      } catch (e) {}
    }
  } else {
    filings.push({
      date: 'SEC EDGAR',
      title: nm + ' 공식 10-K / 10-Q / 8-K 공시 바로가기',
      url: 'https://www.sec.gov/edgar/search/#/q=' + encodeURIComponent(c)
    });
  }

  var news = fetchMajorNews_(m, c, nm);
  var communityLinks = m === 'KR' ? [
    { label: '네이버 금융 종목토론실 (참고용)', url: 'https://finance.naver.com/item/board.naver?code=' + encodeURIComponent(c) },
    { label: 'DART 전자공시 검색', url: 'https://dart.fss.or.kr/dsab007/main.do?option=corp&textCrpNm=' + encodeURIComponent(nm) }
  ] : [
    { label: 'Yahoo Finance Conversations (참고용)', url: 'https://finance.yahoo.com/quote/' + encodeURIComponent(c) + '/community/' },
    { label: 'SEC EDGAR 공식 공시', url: 'https://www.sec.gov/edgar/search/#/q=' + encodeURIComponent(c) }
  ];

  return { filings: filings, news: news, communityLinks: communityLinks };
}

/** v0.8.9c G6: 공통 시스템 프롬프트(1장 금지 원칙·근거 인용·미확인 표기) */
var GEMINI_SYS_PROMPT_ = [
  '원칙: 매수·매도 추천, 고정 등급, 관문 통과 라벨, 목표 주가, 목표 비중, 승률·하프 켈리 제시는 절대 금지한다.',
  '제공된 근거 목록([1], [2] 등)을 우선 인용하고, 확인되지 않은 사실이나 숫자는 지어내지 말고 "미확인" 또는 "추정"이라고 적는다.'
].join('\n');

/** v0.8.9c G2: 모델별 일일 사용량·한도 관리(PropertiesService) */
function geminiUseKey_(model) {
  return 'GEMINI_USE_' + nowLocal_('KR', 'yyyyMMdd') + '_' + String(model || '');
}
function geminiModelLimit_(model) {
  var isLite = /-lite/i.test(String(model || ''));
  var defLim = isLite ? 450 : 18;
  var settingKey = isLite ? 'GEMINI_LIMIT_LITE' : 'GEMINI_LIMIT_FLASH';
  var v = numOrNull_(getSetting_(settingKey, defLim));
  return (v !== null && v > 0) ? v : defLim;
}
function geminiUseCount_(model) {
  try {
    var n = Number(props_().getProperty(geminiUseKey_(model)) || 0);
    return isFinite(n) ? n : 0;
  } catch (e) { return 0; }
}
function geminiBumpUse_(model) {
  try { props_().setProperty(geminiUseKey_(model), String(geminiUseCount_(model) + 1)); } catch (e) {}
}
function geminiMarkExhausted_(model) {
  try { props_().setProperty(geminiUseKey_(model), String(geminiModelLimit_(model))); } catch (e) {}
}

/** v0.8.9c G7: 살아 있는 Gemini 모델 목록 1일 1회 캐시 조회(조회 실패 시 null로 열어 둠) */
function getAliveGeminiModels_(key) {
  var cKey = 'gemini_alive_models_v1';
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var cached = cache.get(cKey);
    if (cached) return cached === '__OPEN__' ? null : JSON.parse(cached);
  } catch (e) {}
  try {
    var resp = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {   // Claude: 기본 50개 쪽 나눔이라 뒤쪽 모델이 빠지지 않게
      method: 'get',
      headers: { 'x-goog-api-key': key },
      muteHttpExceptions: true
    });
    if (!resp || (resp.getResponseCode && resp.getResponseCode() >= 400)) {
      if (cache) { try { cache.put(cKey, '__OPEN__', 3600); } catch (e3) {} }
      return null;
    }
    var j = JSON.parse(resp.getContentText());
    if (!j || !Array.isArray(j.models) || !j.models.length) {
      if (cache) { try { cache.put(cKey, '__OPEN__', 3600); } catch (e4) {} }
      return null;
    }
    var map = {};
    j.models.forEach(function (m) {
      if (m && m.name) map[String(m.name).replace(/^models\//, '')] = true;
    });
    if (!Object.keys(map).length) {
      if (cache) { try { cache.put(cKey, '__OPEN__', 3600); } catch (e5) {} }
      return null;
    }
    if (cache) { try { cache.put(cKey, JSON.stringify(map), 86400); } catch (e2) {} }
    return map;
  } catch (e) {
    if (cache) { try { cache.put(cKey, '__OPEN__', 3600); } catch (e6) {} }
    return null;
  }
}

/** v0.8.7: x-goog-api-key 공식 헤더 인증 + 최신 gemini-3.8-flash 사고 깊이(low/high) + Google Search Grounding + 모델 폴백 */
function callGeminiJson_(prompt, asJson, opts) {
  opts = opts || {};
  var key = String(props_().getProperty('GEMINI_API_KEY') || '').trim();
  if (!key) return { ok: false, needKey: true, message: '시트 메뉴 「종목 감시 → ⑦-2 Gemini API 키 저장」에 키를 먼저 등록해 주세요.' };
  var deep = Boolean(opts.deep);
  // v0.8.9a: 무료 등급은 Gemini 3 계열의 Google 검색 연결을 지원하지 않아(공식 가격표 'Not available') 매번 실패만 하고 시간·한도를 썼다.
  //          유료 전환 뒤 스크립트 속성 GEMINI_SEARCH=TRUE로 켤 때만 검색을 시도한다.
  var useSearch = Boolean(opts.useSearch) && String(props_().getProperty('GEMINI_SEARCH') || '').toUpperCase() === 'TRUE';
  var t0 = Date.now(), BUDGET_MS = 45000;   // 이 시간을 넘기면 남은 무거운 모델을 건너뛰고 마지막(가벼운) 모델로 간다
  var label = String(opts.label || (deep ? 'qual_deep' : 'ai'));
  var attempts = opts.liteFirst
    ? [
        { model: 'gemini-3.5-flash-lite', think: null, search: false },
        { model: 'gemini-3.6-flash', think: 'LOW', search: false },
        { model: 'gemini-3.8-flash', think: 'LOW', search: false }
      ]
    : (deep
      ? [
          { model: 'gemini-3.8-flash', think: 'HIGH', search: useSearch },
          { model: 'gemini-3.6-flash', think: 'HIGH', search: false },
          { model: 'gemini-3.5-flash-lite', think: null, search: false }
        ]
      : [
          { model: 'gemini-3.8-flash', think: 'LOW', search: false },
          { model: 'gemini-3.6-flash', think: 'LOW', search: false },
          { model: 'gemini-3.5-flash-lite', think: null, search: false }
        ]);

  var aliveModels = getAliveGeminiModels_(key);
  // Claude: 목록에 이번 순서의 모델이 하나도 없으면(이름 변경·응답 이상) 거르지 않고 그대로 시도한다
  if (aliveModels && !attempts.some(function (a) { return aliveModels[a.model]; })) aliveModels = null;
  var lastErr = '알 수 없는 오류';
  for (var i = 0; i < attempts.length; i++) {
    if (i > 0 && i < attempts.length - 1 && Date.now() - t0 > BUDGET_MS) continue;   // 시간 상한: 바로 마지막 모델로
    var at = attempts[i];
    // v0.8.9c G7: 목록 조회 성공 시 목록에 없는 모델은 건너뜀
    if (aliveModels && !aliveModels[at.model]) {
      lastErr = '사용 불가 모델 건너뜀(' + at.model + ')';
      continue;
    }
    // v0.8.9c G2: 일일 사용량 한도 도달 시 다음 모델로 건너뜀
    if (geminiUseCount_(at.model) >= geminiModelLimit_(at.model)) {
      lastErr = '오늘 무료 한도 도달(' + at.model + ')';
      continue;
    }
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + at.model + ':generateContent';
    var genCfg = {};
    if (asJson && !at.search) genCfg.responseMimeType = 'application/json';
    if (at.think) genCfg.thinkingConfig = { thinkingLevel: at.think };
    else genCfg.temperature = 0.3;
    var sysTxt = GEMINI_SYS_PROMPT_ + (asJson ? '\n반드시 순수 JSON 객체만 반환해라(마크다운·설명 금지).' : '');
    var body = {
      systemInstruction: { parts: [{ text: sysTxt }] },
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: genCfg
    };
    if (at.search) body.tools = [{ google_search: {} }];
    try {
      var resp = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-goog-api-key': key },
        payload: JSON.stringify(body),
        muteHttpExceptions: true
      });
      var code = resp.getResponseCode ? resp.getResponseCode() : 200;
      var txt = resp.getContentText();
      if (code >= 400) {
        if (code === 429) geminiMarkExhausted_(at.model);
        var detail = '';
        try {
          var ej = JSON.parse(txt);
          detail = ej && ej.error && ej.error.message ? String(ej.error.message) : '';
        } catch (e2) {}
        lastErr = 'Gemini API 오류(' + code + ', ' + at.model + '): ' + Lib.maskKeys(detail || '키·할당량을 확인해 주세요.');
        if (i + 1 < attempts.length && (code === 400 || code === 404 || code === 429 || code >= 500 || (at.search && code === 403))) continue;
        aiLog_(label, 'AI_FAIL', lastErr);
        return { ok: false, message: lastErr };
      }
      var parsed = JSON.parse(txt);
      var cand = parsed && parsed.candidates && parsed.candidates[0];
      var parts = cand && cand.content && cand.content.parts ? cand.content.parts : [];
      var out = '';
      for (var pi = 0; pi < parts.length; pi++) {
        if (parts[pi] && parts[pi].text && !parts[pi].thought) out += String(parts[pi].text);
      }
      if (!out && parts[0] && parts[0].text) out = String(parts[0].text);
      if (!out) { lastErr = 'AI 응답이 비어 있어요.'; continue; }
      var sources = [];
      try {
        var chunks = cand && cand.groundingMetadata && cand.groundingMetadata.groundingChunks ? cand.groundingMetadata.groundingChunks : [];
        chunks.forEach(function (ch) {
          if (ch && ch.web && ch.web.uri && sources.length < 4) {
            sources.push({ title: String(ch.web.title || '참고 출처').slice(0, 60), url: String(ch.web.uri) });
          }
        });
      } catch (e3) {}
      geminiBumpUse_(at.model);
      var sec = Math.round((Date.now() - t0) / 1000);
      aiLog_(label, 'OK', at.model + ' · ' + sec + '초' + (i > 0 ? ' · 대체 모델' : '') + (at.search ? ' · 검색' : ''));
      return { ok: true, text: out, model: at.model, usedSearch: at.search, sources: sources, elapsedSec: sec, fellBack: i > 0 };
    } catch (e) {
      lastErr = 'AI 호출 실패: ' + Lib.maskKeys(e && e.message ? e.message : e);
    }
  }
  aiLog_(label, 'AI_FAIL', Math.round((Date.now() - t0) / 1000) + '초 · ' + lastErr);
  return { ok: false, message: lastErr };
}

/** v0.8.9a: AI 호출 기록. 상태 OK / AI_FAIL(주간 보고의 '실패'에 섞이지 않게 ERROR를 쓰지 않음). 키는 log_ 안에서 가려진다. */
function aiLog_(label, status, detail) {
  try { if (typeof log_ === 'function') log_('gemini_' + label, status, String(detail || '').slice(0, 300)); } catch (e) {}
}

/** v0.8.7: 2단 AI 정성 분석(mode='fast' 빠른 분석 / mode='deep' 심층+실시간 검색+B11 3분법·A4·R4) → qual 탭 자동 저장 */
function generateQualAI(market, code, name, mode) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var isDeep = String(mode || 'fast') === 'deep';
  var ex = getStockExtras(m, c, nm);
  var tabName = m === 'US' ? 'scores_us' : 'scores';
  var row = safeTable_(tabName).filter(function (r) { return Lib.normCode(m, r.code) === c; })[0] || {};
  var evList = [
    '[1] 정량 점수: 총점 ' + (row.total || 'N/A') + ' (수익성 ' + (row.sub_profit || 'N/A') + ', 이익의 질 ' + (row.sub_quality || 'N/A') + ', 성장성 ' + (row.sub_growth || 'N/A') + ', 저평가 ' + (row.sub_value || 'N/A') + ', 주주환원 ' + (row.sub_return || 'N/A') + ', 채움: ' + (row.na_filled || '없음') + ')',
    '[2] 핵심 지표: 보고서 ' + (row.latest_report || 'N/A') + ', ROE ' + (row.roe || 'N/A') + ', PER ' + (row.per_now || 'N/A') + '(과거 위치 ' + (row.per_pct || 'N/A') + '), PBR ' + (row.pbr_now || 'N/A') + '(과거 위치 ' + (row.pbr_pct || 'N/A') + '), 순차입금/EBITDA ' + (row.netdebt_ebitda || 'N/A') + ', 주주환원율 ' + (row.shr || 'N/A')
  ];
  var evIdx = 3;
  (ex.filings || []).slice(0, 5).forEach(function (f) {
    evList.push('[' + (evIdx++) + '] 공시(' + (f.date || '') + '): ' + (f.title || ''));
  });
  (ex.news || []).slice(0, 5).forEach(function (n) {
    evList.push('[' + (evIdx++) + '] 뉴스(' + (n.source || '') + '): ' + (n.title || ''));
  });
  var ctxLines = '종목: ' + nm + ' (' + m + ':' + c + ', 업종코드 ' + (row.sector || 'N/A') + ')\n[근거 목록]\n' + evList.join('\n');

  var prompt = [
    '너는 개인 투자자의 종목 감시 도구를 돕는 객관적 기업 분석가다. 존댓말 해요체로 간결하고 명확하게 작성해라.',
    '원칙: 매수·매도 추천, 고정 등급, 목표 주가, 목표 비중, 승률·수익 확률 제시는 절대 금지한다. 아래 근거 목록의 번호([1], [2] 등)를 문장 안에 인용하고, 근거에 없는 내용은 "미확인"이라고 적어라.',
    isDeep
      ? '심층 분석 모드: 최신 분기 실적·사업부 동향·지배구조/주주환원(말과 숫자·밸류트랩 사실)·3분법(좋은 회사/좋은 가격/좋은 타이밍 중 확인된 사실)을 반영해 각 항목을 근거 번호 포함 2문장으로 깊이 있게 작성해라.'
      : '빠른 분석 모드: 정량 강점·감점 근거와 공시·뉴스를 바탕으로 핵심만 근거 번호 포함 1문장씩 명확히 요약해라.',
    '반드시 순수 JSON 객체만 반환해라(마크다운 설명 금지). 키 목록:',
    'summary_line (상단 1줄 객관적 종합 요약: 해자·핵심 강점·반드시 점검할 리스크 1줄),',
    'rev_mix (주요 사업부 매출 구성과 이익 동인),',
    'moat_level ("넓음" 또는 "보통" 또는 "좁음"),',
    'moat_tags (경제적 해자 핵심 키워드 2~3개, 쉼표 구분),',
    'swot_s (강점 · 정량 근거 포함), swot_w (약점 · 감점/밸류트랩/말과 숫자 점검 포함), swot_o (기회 · 촉매), swot_t (위협 · 약세 최강 논거),',
    'pre_mortem (사전 부검: 1~3년 뒤 판단이 틀렸다면 먼저 무너질 착시 지표 1개와 조기 경보 지표 1~2개).',
    '', ctxLines
  ].join('\n');

  var res = callGeminiJson_(prompt, true, { deep: isDeep, liteFirst: !isDeep, useSearch: isDeep, label: isDeep ? 'qual_deep' : 'qual_fast' });
  if (!res.ok) return res;
  var q;
  try {
    var raw = String(res.text || '').replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/, '').trim();
    var mObj = raw.match(/\{[\s\S]*\}/);
    q = JSON.parse(mObj ? mObj[0] : raw);
  } catch (e) {
    return { ok: false, message: 'AI JSON 파싱 실패: 다시 시도해 주세요.' };
  }
  var sv;
  try {
    sv = saveQualNote_(m, c, nm, q, isDeep ? 'ai_deep' : 'ai_fast');
  } catch (e2) {
    return { ok: false, message: 'qual 탭 저장 실패: ' + Lib.maskKeys(String(e2 && e2.message || e2)) };   // v0.8.9: 파싱 실패와 저장 실패를 구분
  }
  q.updated_at = sv.saved ? sv.updated_at : nowLocal_('KR', 'yyyy-MM-dd');
  q.saved = sv.saved;
  q.source = sv.saved ? sv.source : (isDeep ? 'ai_deep' : 'ai_fast');
  if (!sv.saved) q.protectedSource = sv.source;   // 직접 작성 메모가 있어 시트에는 저장하지 않음
  q.mode = isDeep ? 'deep' : 'fast';
  q.model = res.model || '';
  q.usedSearch = Boolean(res.usedSearch);
  q.elapsedSec = typeof res.elapsedSec === 'number' ? res.elapsedSec : null;
  q.fellBack = Boolean(res.fellBack);
  q.sources = res.sources || [];
  return { ok: true, qual: q };
}

/** v0.8.9c G5: 무료 Gemini 앱에서 만든 심층 분석 JSON 붙여 넣기 → 반드시 saveQualNote_(..., 'gemini_app') 호출 */
function saveQualFromApp(market, code, name, jsonText) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var raw = String(jsonText || '').replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/, '').trim();
  if (!raw) return { ok: false, message: '붙여 넣은 JSON 내용이 비어 있어요.' };
  var q;
  try {
    var mObj = raw.match(/\{[\s\S]*\}/);
    q = JSON.parse(mObj ? mObj[0] : raw);
  } catch (e) {
    return { ok: false, message: 'JSON 형식이 올바르지 않아요. 중괄호({ ... }) 전체를 복사해 붙여 넣어 주세요.' };
  }
  if (!q || typeof q !== 'object' || Array.isArray(q)) {
    return { ok: false, message: 'JSON 객체({ ... }) 형식만 저장할 수 있어요.' };
  }
  var hasAny = ['rev_mix', 'moat_level', 'moat_tags', 'swot_s', 'swot_w', 'swot_o', 'swot_t', 'pre_mortem'].some(function (k) {
    return q[k] !== undefined && String(q[k] || '').trim() !== '';
  });
  if (!hasAny) return { ok: false, message: '정성 분석 항목(rev_mix·moat_level·swot_s 등)이 하나도 없어요.' };
  var sv;
  try {
    sv = saveQualNote_(m, c, nm, q, 'gemini_app');
  } catch (e2) {
    return { ok: false, message: 'qual 탭 저장 실패: ' + Lib.maskKeys(String(e2 && e2.message || e2)) };
  }
  q.updated_at = sv.saved ? sv.updated_at : nowLocal_('KR', 'yyyy-MM-dd');
  q.saved = sv.saved;
  q.source = sv.saved ? sv.source : 'gemini_app';
  if (!sv.saved) q.protectedSource = sv.source;
  return { ok: true, qual: q };
}

/** 종목 상세 숨김 아코디언 펼칠 때만 1종목 공시·뉴스·커뮤니티 이슈 AI 요약 (v0.8.9c G1 Flash-Lite 우선 · G3 6시간 캐시) */
function getCommunitySummary(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var cKey = 'comm_v1_' + m + '_' + c;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get(cKey);
    if (hit) return JSON.parse(hit);
  } catch (e) {}

  var ex = getStockExtras(m, c, nm);
  var newsTxt = (ex.news || []).map(function (n) { return '- [' + n.source + '] ' + n.title; }).join('\n');
  var filTxt = (ex.filings || []).map(function (f) { return '- [' + f.date + '] ' + f.title; }).join('\n');

  var key = String(props_().getProperty('GEMINI_API_KEY') || '').trim();
  if (!key) {
    return {
      ok: true, hasAI: false,
      summary: '시트 메뉴 「종목 감시 → ⑦-2 Gemini API 키 저장」에 키를 등록하면 최근 공시·뉴스·시장 논점 3~4줄 AI 요약이 여기에 표시돼요.',
      communityLinks: ex.communityLinks
    };
  }
  var prompt = [
    '종목 ' + nm + ' (' + m + ':' + c + ')의 최근 공시와 뉴스 헤드라인을 보고 투자자가 체크할 핵심 논점을 한국어 3~4줄 불릿(- )으로 중립 요약해라.',
    '원칙: 매수·매도 추천이나 가격 예측 금지. 시장의 긍정 시각과 우려/리스크 시각을 균형 있게 정리.',
    '[공시]\n' + (filTxt || '없음'),
    '[뉴스]\n' + (newsTxt || '없음')
  ].join('\n\n');
  var res = callGeminiJson_(prompt, false, { deep: false, liteFirst: true, useSearch: false, label: 'community' });
  var out = {
    ok: true, hasAI: res.ok,
    summary: res.ok ? res.text : res.message,
    communityLinks: ex.communityLinks
  };
  if (res.ok && cache) {
    try { cache.put(cKey, JSON.stringify(out), 21600); } catch (e2) {}
  }
  return out;
}

/** v0.8.7: 종목 상세 접이식 기술적 분석 (B10 차트·변동성 + Code.gs evalEntry + 엉드루 윌리엄스%R·상대강도, 15분 캐시) */
function calcSmaSeries_(arr, n) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    if (i + 1 < n) { out.push(null); continue; }
    var sum = 0;
    for (var j = i - n + 1; j <= i; j++) sum += arr[j];
    out.push(sum / n);
  }
  return out;
}
function calcEmaSeries_(arr, n) {
  var out = [];
  if (!arr.length) return out;
  var k = 2 / (n + 1);
  var prev = arr[0];
  out.push(prev);
  for (var i = 1; i < arr.length; i++) {
    prev = arr[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}
function calcAnnVol_(closes, n) {
  if (closes.length < n + 1) return null;
  var slice = closes.slice(-(n + 1));
  var rets = [];
  for (var i = 1; i < slice.length; i++) {
    if (slice[i - 1] > 0 && slice[i] > 0) rets.push(Math.log(slice[i] / slice[i - 1]));
  }
  if (rets.length < 2) return null;
  var mean = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
  var variance = rets.reduce(function (a, b) { return a + Math.pow(b - mean, 2); }, 0) / (rets.length - 1);
  return Math.round(Math.sqrt(variance * 252) * 1000) / 10;
}

function getStockTechnical(market, code) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var cacheKey = 'tech_v1_' + m + '_' + c;
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  var benchSym = m === 'KR' ? '069500.KS' : 'SPY';
  var syms = [];
  if (m === 'KR') {
    var uni = safeTable_('universe').filter(function (u) { return Lib.normCode('KR', u.code) === c; })[0];
    var isKq = uni && /KOSDAQ/i.test(String(uni.market_div || ''));
    syms = isKq ? [c + '.KQ', c + '.KS'] : [c + '.KS', c + '.KQ'];
  } else {
    syms = [c.replace(/\./g, '-')];
  }

  var fetchChart = function (symList) {
    var reqs = symList.map(function (sym) {
      return { url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?range=1y&interval=1d', muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } };
    });
    return UrlFetchApp.fetchAll ? UrlFetchApp.fetchAll(reqs) : reqs.map(function (rq) { return UrlFetchApp.fetch(rq.url, rq); });
  };

  var resps = [];
  try { resps = fetchChart([syms[0], benchSym]); } catch (e) { return { ok: false, message: '일봉 데이터를 불러오지 못했어요.' }; }

  var parseBars = function (resp) {
    try {
      if (!resp || (resp.getResponseCode && resp.getResponseCode() >= 400)) return null;
      var j = JSON.parse(resp.getContentText());
      var res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res || !res.timestamp || !res.indicators || !res.indicators.quote || !res.indicators.quote[0]) return null;
      var ts = res.timestamp, q = res.indicators.quote[0];
      var bars = [];
      for (var i = 0; i < ts.length; i++) {
        var cl = q.close && q.close[i];
        if (cl === null || cl === undefined || !isFinite(cl) || cl <= 0) continue;
        bars.push({
          date: fmtTs_(new Date(ts[i] * 1000)).slice(0, 10),
          high: (q.high && isFinite(q.high[i]) && q.high[i] > 0) ? q.high[i] : cl,
          low: (q.low && isFinite(q.low[i]) && q.low[i] > 0) ? q.low[i] : cl,
          close: cl,
          volume: (q.volume && isFinite(q.volume[i]) && q.volume[i] >= 0) ? q.volume[i] : 0
        });
      }
      return bars.length >= 25 ? bars : null;
    } catch (e) { return null; }
  };

  var bars = parseBars(resps[0]);
  if (!bars && syms.length > 1) {
    try { bars = parseBars(fetchChart([syms[1]])[0]); } catch (e) {}
  }
  if (!bars) return { ok: false, message: '1년 일봉 데이터를 찾지 못했어요 (상장 기간 부족 또는 시세 미지원).' };
  var benchBars = parseBars(resps[1]);

  var n = bars.length;
  var closes = bars.map(function (b) { return b.close; });
  var highs = bars.map(function (b) { return b.high; });
  var lows = bars.map(function (b) { return b.low; });
  var vols = bars.map(function (b) { return b.volume; });
  var price = closes[n - 1];

  var s5Arr = calcSmaSeries_(closes, 5), s20Arr = calcSmaSeries_(closes, 20), s60Arr = calcSmaSeries_(closes, 60);
  var s150Arr = calcSmaSeries_(closes, 150), s200Arr = calcSmaSeries_(closes, 200);
  var s5 = s5Arr[n - 1], s20 = s20Arr[n - 1], s60 = s60Arr[n - 1], s150 = s150Arr[n - 1], s200 = s200Arr[n - 1];
  var s20Prev5 = n >= 6 ? s20Arr[n - 6] : null;
  var s20Dir = (s20 && s20Prev5) ? (s20 > s20Prev5 * 1.001 ? '상승' : (s20 < s20Prev5 * 0.999 ? '하락' : '보합')) : 'N/A';
  var s200Prev21 = n >= 22 ? s200Arr[n - 22] : null;
  var s200Rising = (s200 && s200Prev21) ? (s200 > s200Prev21) : null;
  var align52060 = (s5 && s20 && s60) ? (s5 > s20 && s20 > s60 ? '정배열' : (s5 < s20 && s20 < s60 ? '역배열' : '혼조')) : 'N/A';
  var align150200 = (s150 && s200) ? (s150 > s200 ? 'PASS' : 'FAIL') : 'N/A';
  var gap200Pct = (s200 && s200 > 0) ? Math.round(((price - s200) / s200) * 1000) / 10 : null;

  // 볼린저밴드 (20, 2σ)
  var bbUpper = [], bbLower = [];
  for (var i = 0; i < n; i++) {
    if (i < 19) { bbUpper.push(null); bbLower.push(null); continue; }
    var avg = s20Arr[i], sq = 0;
    for (var j = i - 19; j <= i; j++) sq += Math.pow(closes[j] - avg, 2);
    var sd = Math.sqrt(sq / 20);
    bbUpper.push(avg + 2 * sd);
    bbLower.push(avg - 2 * sd);
  }
  var bbU = bbUpper[n - 1], bbL = bbLower[n - 1], bbM = s20;
  var bbPctB = (bbU && bbL && bbU > bbL) ? Math.round(((price - bbL) / (bbU - bbL)) * 100) : null;
  var bbWidth = (bbU && bbL && bbM > 0) ? Math.round(((bbU - bbL) / bbM) * 1000) / 10 : null;

  // RSI(14) & Williams %R(14) & MACD(12,26,9)
  var rsi14 = null;
  if (n >= 15) {
    var gains = 0, losses = 0;
    for (var r = n - 14; r < n; r++) {
      var diff = closes[r] - closes[r - 1];
      if (diff > 0) gains += diff; else losses -= diff;
    }
    var avgG = gains / 14, avgL = losses / 14;
    rsi14 = avgL === 0 ? 100 : Math.round((100 - (100 / (1 + avgG / avgL))) * 10) / 10;
  }
  var willR14 = null;
  if (n >= 14) {
    var hi14 = Math.max.apply(null, highs.slice(-14));
    var lo14 = Math.min.apply(null, lows.slice(-14));
    if (hi14 > lo14) willR14 = Math.round(((hi14 - price) / (hi14 - lo14)) * -1000) / 10;
  }
  var ema12 = calcEmaSeries_(closes, 12), ema26 = calcEmaSeries_(closes, 26);
  var macdLine = closes.map(function (_, idx) { return ema12[idx] - ema26[idx]; });
  var sigLine = calcEmaSeries_(macdLine, 9);
  var macdVal = Math.round(macdLine[n - 1] * 100) / 100;
  var macdSig = Math.round(sigLine[n - 1] * 100) / 100;
  var macdHist = Math.round((macdVal - macdSig) * 100) / 100;

  // ATR(14) · ATR(22) · 연율 변동성 σ20 / σ60
  var atr14 = Lib.atr(bars.slice(-30), 14);
  var atr22 = Lib.atr(bars.slice(-40), 22);
  var atrMult = numOrNull_(getSetting_('ATR_MULT', 3)) || 3;
  var estStop = (atr22 && atr22 > 0) ? Math.max(0, price - atrMult * atr22) : null;
  if (estStop !== null) estStop = m === 'KR' ? Math.round(estStop) : Math.round(estStop * 100) / 100;
  var estStopGapPct = (estStop !== null && price > 0) ? Math.round(((price - estStop) / price) * 1000) / 10 : null;
  var vol20 = calcAnnVol_(closes, 20), vol60 = calcAnnVol_(closes, 60);
  var volRatio2060 = (vol20 && vol60 && vol60 > 0) ? Math.round((vol20 / vol60) * 100) / 100 : null;

  // 52주 위치 · MDD · 20일 거래량 배수 · 지수 대비 상대강도(1M/3M/6M)
  var hi52 = Math.max.apply(null, highs), lo52 = Math.min.apply(null, lows);
  var pos52 = hi52 > lo52 ? Math.round(((price - lo52) / (hi52 - lo52)) * 100) : null;
  var mdd52 = hi52 > 0 ? Math.round(((price - hi52) / hi52) * 1000) / 10 : null;
  var volAvg20 = n >= 21 ? (vols.slice(-21, -1).reduce(function (a, b) { return a + b; }, 0) / 20) : null;
  var volRatio20d = (volAvg20 && volAvg20 > 0) ? Math.round((vols[n - 1] / volAvg20) * 100) / 100 : null;

  var relRet = function (days) {
    if (!benchBars || n <= days || benchBars.length <= days) return null;
    var rStock = (price / closes[n - 1 - days] - 1) * 100;
    var bNow = benchBars[benchBars.length - 1].close, bPrev = benchBars[benchBars.length - 1 - days].close;
    if (!(bPrev > 0)) return null;
    return Math.round((rStock - (bNow / bPrev - 1) * 100) * 10) / 10;
  };
  var rs1m = relRet(21), rs3m = relRet(63), rs6m = relRet(126);

  var above200 = (s200 && price >= s200);
  var isUp = align52060 === '정배열' && (above200 || s200 === null);
  var isDown = align52060 === '역배열' && (!above200 || s200 === null);
  var isHot = (rsi14 !== null && rsi14 >= 70) || (bbPctB !== null && bbPctB >= 85);
  var isCold = (rsi14 !== null && rsi14 <= 30) || (bbPctB !== null && bbPctB <= 15);
  var isVolHi = volRatio2060 !== null && volRatio2060 >= 1.3;
  var volNote = isVolHi ? (' 최근 변동성이 평소보다 커진 상태(×' + volRatio2060 + ')예요.') : '';
  var rsiStr = rsi14 !== null ? String(rsi14) : 'N/A';
  var oneLine = '';
  if (isUp && isHot) {
    oneLine = '정배열' + (s200 ? '이고 200일선 위' : '') + '예요. RSI ' + rsiStr + '·볼린저 상단 부근으로 단기 과열 경향이에요.' + volNote + ' 20일선 지지 여부가 관찰 포인트예요.';
  } else if (isUp && !isCold) {
    oneLine = '정배열' + (s200 ? '이고 200일선 위' : '') + '이며 RSI ' + rsiStr + '로 상승 흐름이 이어지고 있어요.' + volNote + ' 20일선 유지 여부와 예상 손절선' + (estStopGapPct !== null ? '(−' + estStopGapPct + '%)' : '') + '이 관찰 포인트예요.';
  } else if (isDown && isCold) {
    oneLine = '하락 추세(역배열) 속에서 RSI ' + rsiStr + '로 단기 침체 구간이에요.' + volNote + ' 20일선 위로 올라오는지와 거래량 변화가 관찰 포인트예요.';
  } else if (isDown) {
    oneLine = '역배열' + (s200 ? '이고 200일선 아래' : '') + '예요.' + volNote + ' 20일선 위로 올라오는지·거래량이 평소의 1.5배를 넘는지가 관찰 포인트예요.';
  } else if (isHot) {
    oneLine = '이평선이 혼조세인 가운데 RSI ' + rsiStr + '·볼린저 상단 부근으로 단기 과열 경향이에요.' + volNote + ' 상단 안착과 거래량 변화가 관찰 포인트예요.';
  } else if (isCold) {
    oneLine = '이평선이 혼조세인 가운데 RSI ' + rsiStr + '·볼린저 하단 부근으로 단기 침체 구간이에요.' + volNote + ' 하단 지지와 거래량 변화가 관찰 포인트예요.';
  } else {
    oneLine = '이평선이 혼조세인 횡보 구간(RSI ' + rsiStr + ')이에요.' + volNote + ' 볼린저 상·하단 이탈과 거래량 평소의 1.5배 이상 여부가 관찰 포인트예요.';
  }

  var win = Math.min(n, 120);
  var out = {
    ok: true, asOf: bars[n - 1].date, price: price, oneLine: oneLine,
    sma5: s5, sma20: s20, sma20Dir: s20Dir, sma60: s60, sma150: s150, sma200: s200,
    sma200Rising: s200Rising, align52060: align52060, align150200: align150200, gap200Pct: gap200Pct,
    bbUpper: bbU, bbMid: bbM, bbLower: bbL, bbPctB: bbPctB, bbWidth: bbWidth,
    rsi14: rsi14, willR14: willR14, macd: macdVal, macdSig: macdSig, macdHist: macdHist,
    atr14: atr14 ? Math.round(atr14 * 100) / 100 : null,
    atr22: atr22 ? Math.round(atr22 * 100) / 100 : null,
    atrMult: atrMult, estStop: estStop, estStopGapPct: estStopGapPct,
    vol20: vol20, vol60: vol60, volRatio2060: volRatio2060,
    pos52: pos52, mdd52: mdd52, volRatio20d: volRatio20d,
    rs1m: rs1m, rs3m: rs3m, rs6m: rs6m,
    chart: {
      dates: bars.slice(-win).map(function (b) { return b.date; }),
      closes: closes.slice(-win),
      sma20: s20Arr.slice(-win),
      sma200: s200Arr.slice(-win),
      bbU: bbUpper.slice(-win),
      bbL: bbLower.slice(-win)
    }
  };
  try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(out), 900); } catch (e) {}
  return out;
}

/** v0.8.7: 한·미 섹터 ETF 실시간 흐름 + 지수 200일선 이격률 + 52주 신고가 근접(-15% 이내) 배지(15분 캐시) */
function fetchEtfMetricsBatch_(items) {
  var reqs = items.map(function (it) {
    return {
      url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(it.sym) + '?range=1y&interval=1d',
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    };
  });
  var resps = [];
  try {
    if (UrlFetchApp.fetchAll) resps = UrlFetchApp.fetchAll(reqs);
    else resps = reqs.map(function (rq) { return UrlFetchApp.fetch(rq.url, rq); });
  } catch (e) {
    return items.map(function (it) { return { sector: it.sector, sym: it.sym, label: it.label, ok: false }; });
  }
  return items.map(function (it, idx) {
    try {
      var r = resps[idx];
      if (!r || (r.getResponseCode && r.getResponseCode() >= 400)) return { sector: it.sector, sym: it.sym, label: it.label, ok: false };
      var j = JSON.parse(r.getContentText());
      var res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) return { sector: it.sector, sym: it.sym, label: it.label, ok: false };
      var meta = res.meta || {};
      var q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
      var closes = (q.close || []).filter(function (v) { return v !== null && isFinite(v) && v > 0; });
      var vols = (q.volume || []).filter(function (v) { return v !== null && isFinite(v) && v >= 0; });
      var highs = (q.high || []).filter(function (v) { return v !== null && isFinite(v) && v > 0; });
      var lows = (q.low || []).filter(function (v) { return v !== null && isFinite(v) && v > 0; });
      var price = numOrNull_(meta.regularMarketPrice) || (closes.length ? closes[closes.length - 1] : null);
      var prev1 = closes.length >= 2 ? closes[closes.length - 2] : numOrNull_(meta.chartPreviousClose);
      var prev5 = closes.length >= 6 ? closes[closes.length - 6] : (closes.length ? closes[0] : null);
      var chg1d = (price && prev1 > 0) ? Math.round(((price - prev1) / prev1) * 1000) / 10 : null;
      var chg5d = (price && prev5 > 0) ? Math.round(((price - prev5) / prev5) * 1000) / 10 : null;
      var hi52 = numOrNull_(meta.fiftyTwoWeekHigh) || (highs.length ? Math.max.apply(null, highs) : null);
      var lo52 = numOrNull_(meta.fiftyTwoWeekLow) || (lows.length ? Math.min.apply(null, lows) : null);
      var pos52 = (price && hi52 && lo52 && hi52 > lo52) ? Math.round(((price - lo52) / (hi52 - lo52)) * 100) : null;
      var fromHighPct = (price && hi52 > 0) ? Math.round(((price - hi52) / hi52) * 1000) / 10 : null;
      var nearHigh52 = fromHighPct !== null && fromHighPct >= -15;
      var sma200 = closes.length >= 200 ? (closes.slice(-200).reduce(function (a, b) { return a + b; }, 0) / 200) : null;
      var gap200Pct = (price && sma200 > 0) ? Math.round(((price - sma200) / sma200) * 1000) / 10 : null;
      var volNow = vols.length ? vols[vols.length - 1] : null;
      var volHist = vols.slice(-21, -1);
      var volAvg = volHist.length ? (volHist.reduce(function (a, b) { return a + b; }, 0) / volHist.length) : null;
      var volRatio = (volNow !== null && volAvg && volAvg > 0) ? Math.round((volNow / volAvg) * 100) / 100 : null;
      return {
        sector: it.sector, sym: it.sym, label: it.label, ok: true,
        price: price, chg1d: chg1d, chg5d: chg5d, pos52: pos52, fromHighPct: fromHighPct, nearHigh52: nearHigh52,
        gap200Pct: gap200Pct, volRatio: volRatio
      };
    } catch (e) {
      return { sector: it.sector, sym: it.sym, label: it.label, ok: false };
    }
  });
}

function getSectorFlow() {
  var cacheKey = 'sector_flow_v2';
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  var usSpecs = [
    { sector: '__BENCH__', sym: 'SPY', label: 'S&P 500' },
    { sector: '정보기술(IT)', sym: 'XLK', label: 'XLK' },
    { sector: '커뮤니케이션 서비스', sym: 'XLC', label: 'XLC' },
    { sector: '자유소비재', sym: 'XLY', label: 'XLY' },
    { sector: '필수소비재', sym: 'XLP', label: 'XLP' },
    { sector: '헬스케어', sym: 'XLV', label: 'XLV' },
    { sector: '금융', sym: 'XLF', label: 'XLF' },
    { sector: '산업재', sym: 'XLI', label: 'XLI' },
    { sector: '소재', sym: 'XLB', label: 'XLB' },
    { sector: '에너지', sym: 'XLE', label: 'XLE' },
    { sector: '유틸리티', sym: 'XLU', label: 'XLU' },
    { sector: '부동산', sym: 'XLRE', label: 'XLRE' }
  ];
  var krSpecs = [
    { sector: '__BENCH__', sym: '069500.KS', label: 'KODEX 200' },
    { sector: '정보기술(IT)', sym: '091160.KS', label: 'KODEX 반도체' },
    { sector: '커뮤니케이션 서비스', sym: '266360.KS', label: 'KODEX 미디어&엔터' },
    { sector: '자유소비재', sym: '091180.KS', label: 'KODEX 자동차' },
    { sector: '필수소비재', sym: '266410.KS', label: 'KODEX 필수소비재' },
    { sector: '헬스케어', sym: '244580.KS', label: 'KODEX 바이오' },
    { sector: '금융', sym: '091170.KS', label: 'KODEX 은행' },
    { sector: '산업재', sym: '117700.KS', label: 'KODEX 건설' },
    { sector: '소재', sym: '117680.KS', label: 'KODEX 철강' },
    { sector: '에너지', sym: '117460.KS', label: 'KODEX 에너지화학' },
    { sector: '부동산', sym: '329200.KS', label: 'TIGER 리츠부동산' }
  ];

  var usAll = fetchEtfMetricsBatch_(usSpecs);
  var krAll = fetchEtfMetricsBatch_(krSpecs);
  var attachRel = function (rows) {
    var bench = rows[0] || {};
    return rows.slice(1).map(function (r) {
      r.rel1d = (r.chg1d !== null && bench.chg1d !== null && bench.chg1d !== undefined)
        ? Math.round((r.chg1d - bench.chg1d) * 10) / 10 : null;
      r.rel5d = (r.chg5d !== null && bench.chg5d !== null && bench.chg5d !== undefined)
        ? Math.round((r.chg5d - bench.chg5d) * 10) / 10 : null;
      return r;
    }).sort(function (a, b) { return (b.chg1d !== null ? b.chg1d : -999) - (a.chg1d !== null ? a.chg1d : -999); });
  };

  var dayKey = nowLocal_('KR', 'yyyyMMdd');
  var readBrief = function (mkt) {
    try {
      var raw = CacheService.getScriptCache().get('brief_' + mkt + '_' + dayKey);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  };
  var out = {
    ok: true,
    updatedAt: nowLocal_('KR', 'HH:mm'),
    benchUS: usAll[0] || {},
    benchKR: krAll[0] || {},
    us: attachRel(usAll),
    kr: attachRel(krAll),
    briefUS: readBrief('US'),
    briefKR: readBrief('KR')
  };
  try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(out), 900); } catch (e) {}
  return out;
}

/** 1클릭 시장별(US/KR) 섹터 흐름 AI 요약 (시장별 캐시 · Flash-Lite 우선) */
function getMarketBriefingAI(market) {
  var mkt = String(market || 'US').toUpperCase() === 'KR' ? 'KR' : 'US';
  var dayKey = nowLocal_('KR', 'yyyyMMdd');
  var cacheKey = 'brief_' + mkt + '_' + dayKey;
  try {
    var cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) {
      var cObj = JSON.parse(cached);
      cObj.cached = true;
      return cObj;
    }
  } catch (e) {}

  var flow = getSectorFlow();
  var mktRows = safeTable_('dash_quotes').filter(function (r) { return String(r.key || '').indexOf('MKT:') === 0; });
  var mktTxt = mktRows.map(function (r) {
    var p = r.key === 'MKT:TNX' && numOrNull_(r.price) !== null ? (numOrNull_(r.price) / 10).toFixed(2) + '%' : String(r.price || '');
    return r.name + ': ' + p + ' (' + (r.changepct || 0) + '%)';
  }).join(', ');
  var fmtFlow = function (arr) {
    return (arr || []).filter(function (x) { return x.ok; }).map(function (x) {
      return x.sector + '(' + x.label + '): 1일 ' + (x.chg1d > 0 ? '+' : '') + x.chg1d + '%, 5일 ' + (x.chg5d > 0 ? '+' : '') + x.chg5d + '%, 거래량 평소의 ' + (x.volRatio || 'N/A') + '배';
    }).join(' | ');
  };
  var targetLabel = mkt === 'KR' ? '한국 대표 섹터 ETF' : '미국 GICS 11개 섹터 ETF';
  var targetRows = mkt === 'KR' ? flow.kr : flow.us;
  var prompt = [
    '아래 거시 지표와 ' + targetLabel + ' 흐름(1일·5일 등락률·평소 대비 거래량 배수)을 보고, ' + (mkt === 'KR' ? '한국' : '미국') + ' 시장에서 거래가 평소보다 많거나 등락이 두드러진 섹터 특징을 한국어 해요체 3~4줄 불릿(- )으로 객관적·중립적으로 요약해라.',
    '원칙: 매수·매도 추천, 목표 주가, 수익률 예측, 투자 조언은 절대 금지한다.',
    '[거시 지표] ' + (mktTxt || '없음'),
    '[' + targetLabel + '] ' + (fmtFlow(targetRows) || '없음')
  ].join('\n\n');
  var res = callGeminiJson_(prompt, false, { deep: false, useSearch: false, liteFirst: true, label: 'briefing_' + mkt });
  var out = { ok: res.ok, market: mkt, summary: res.ok ? res.text : res.message, model: res.model || '', updatedAt: nowLocal_('KR', 'HH:mm'), cached: false };
  if (res.ok) {
    try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(out), 21600); } catch (e) {}
  }
  return out;
}

/** v0.8.9b H: 종목 한 줄 소개 저장(머리글 이름 기준, 한국 코드 텍스트 서식 선적용, manual 보호) */
function saveCompanyBrief_(market, code, name, brief, source) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var src = String(source || 'ai');
  var lock = LockService.getScriptLock();
  var locked = false;
  try { locked = lock.tryLock(10000); } catch (e) {}
  try {
    var sh = ensureSheetLocal_('company_brief');
    var head = APP.SHEETS.company_brief;
    var lastCol = Math.max(sh.getLastColumn(), head.length);
    var hdr = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (x) { return String(x || '').trim(); });
    if (hdr.indexOf('brief') < 0) {
      sh.getRange(1, 1, 1, head.length).setValues([head]);
      hdr = head.slice();
    }
    var colOf = function (k) { return hdr.indexOf(k); };
    var iM = colOf('market'), iC = colOf('code'), iSrc = colOf('source'), iBr = colOf('brief'), iUp = colOf('updated_at');
    var today = nowLocal_('KR', 'yyyy-MM-dd');
    var target = 0;
    var lastRow = sh.getLastRow();
    if (lastRow >= 2) {
      var vals = sh.getRange(2, 1, lastRow - 1, hdr.length).getValues();
      for (var i = 0; i < vals.length; i++) {
        if (String(vals[i][iM] || '').toUpperCase() === m && Lib.normCode(m, vals[i][iC]) === c) {
          if (String(vals[i][iSrc] || '').toLowerCase() === 'manual' && src !== 'manual') {
            return {
              ok: true, protected: true, key: m + ':' + c,
              brief: String(vals[i][iBr] || ''), source: 'manual',
              updated_at: fmtDate_(vals[i][iUp])
            };
          }
          target = i + 2;
          break;
        }
      }
    }
    var rec = {
      market: m, code: c, name: String(name || c),
      brief: String(brief || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120),
      source: src, updated_at: today
    };
    var row = hdr.map(function (h) { return rec.hasOwnProperty(h) ? rec[h] : ''; });
    var rIdx = target || (lastRow + 1);
    if (m === 'KR' && iC >= 0) {
      sh.getRange(rIdx, iC + 1, 1, 1).setNumberFormat('@');
    }
    sh.getRange(rIdx, 1, 1, hdr.length).setValues([row]);
    return { ok: true, key: m + ':' + c, brief: rec.brief, source: src, updated_at: today };
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (e) {} }
  }
}

/** v0.8.9b H: 종목 상세 — 어떤 회사인지 한 줄 소개 조회·생성(180일 갱신·manual 보호·실패 시 업종명 대체) */
function getCompanyBrief(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var key = m + ':' + c;

  var rows = safeTable_('company_brief');
  var existing = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].market || '').toUpperCase() === m && Lib.normCode(m, rows[i].code) === c) {
      existing = rows[i];
      break;
    }
  }
  if (existing && String(existing.brief || '').trim()) {
    var exSrc = String(existing.source || 'ai').toLowerCase();
    var exUp = fmtDate_(existing.updated_at);
    if (exSrc === 'manual') {
      return { ok: true, key: key, brief: String(existing.brief).trim(), source: 'manual', updated_at: exUp };
    }
    var ageDays = 999;
    if (/^\d{4}-\d{2}-\d{2}$/.test(exUp)) {
      var dt = new Date(exUp + 'T00:00:00Z');
      if (isFinite(dt.getTime())) ageDays = Math.floor((Date.now() - dt.getTime()) / 86400000);
    }
    if (ageDays < 180) {
      return { ok: true, key: key, brief: String(existing.brief).trim(), source: exSrc || 'ai', updated_at: exUp };
    }
  }

  var tabName = m === 'US' ? 'scores_us' : 'scores';
  var scRow = safeTable_(tabName).filter(function (r) { return Lib.normCode(m, r.code) === c; })[0] || {};
  var major = m === 'KR'
    ? gicsSectorKR_(String(scRow.sector || ''), c, nm)
    : gicsSectorUS_(String(scRow.sector || ''), c, nm);
  var qualRow = safeTable_('qual').filter(function (r) {
    return String(r.market || '').toUpperCase() === m && Lib.normCode(m, r.code) === c;
  })[0] || {};
  var revMix = String(qualRow.rev_mix || '').trim();

  var fallback = { ok: true, key: key, brief: major || '업종 정보 확인 중', source: 'sector', updated_at: '' };
  var hasKey = Boolean(String(props_().getProperty('GEMINI_API_KEY') || '').trim());
  if (!hasKey) return fallback;

  var promptLines = [
    '아래 회사가 무엇을 팔고 어떻게 돈을 버는지 사실만 한국어 해요체 1문장(80자 안팎)으로 설명해라.',
    '규칙: 좋다·나쁘다·싸다·유망하다·저평가·추천·매수·매도 같은 평가나 주가·전망 표현은 절대 넣지 마라. 따옴표나 마크다운 없이 문장 하나만 반환해라.',
    '종목명: ' + nm + ' (' + m + ':' + c + ')',
    '업종: ' + (major || '미상')
  ];
  if (revMix) promptLines.push('참고 사업 구성: ' + revMix.slice(0, 180));

  var res = callGeminiJson_(promptLines.join('\n'), false, { deep: false, useSearch: false, liteFirst: true, label: 'brief_co' });
  if (!res || !res.ok || !res.text) return fallback;
  var txt = String(res.text).replace(/^["'「『\s]+|["'」』\s]+$/g, '').replace(/[\r\n]+/g, ' ').trim();
  if (!txt || /유망|저평가|매수|매도|추천/.test(txt)) return fallback;
  return saveCompanyBrief_(m, c, nm, txt, 'ai');
}

/** v0.8.9b I: 관심 종목 주가 흐름 5그룹 분류 순수 함수 */
function watchTrendGroup_(checks, entryNow) {
  var c = checks || {};
  var isEntryTrue = (entryNow === true || String(entryNow || '').toUpperCase() === 'TRUE');
  var all5True = (c.near52 === true && c.sma200Rising === true && c.sma150Above200 === true && c.nearAth === true && c.volSurge === true);
  // ④ 사상 최고가 조건이 미확인(null/undefined)이면 ⚡로 올리지 않고 상승 흐름에 둔다
  if (all5True || (isEntryTrue && c.nearAth === true)) return 'obs';
  var core = [c.near52, c.sma200Rising, c.sma150Above200];
  for (var i = 0; i < core.length; i++) {
    if (typeof core[i] !== 'boolean') return 'wait';
  }
  var yesCnt = core.filter(function (x) { return x === true; }).length;
  if (yesCnt === 3) return 'up';
  if (yesCnt >= 1) return 'mid';
  return 'down';
}

/** v0.8.9b I: 활성 관심 종목별 주가 흐름 판정(1순위 rule_state.detail, 2순위 야후 1년 일봉 + 6시간 캐시) */
function getWatchTrends() {
  var wlRows = safeTable_('watchlist').filter(function (r) {
    return String(r.status || 'active').toLowerCase() === 'active' && r.code;
  });
  if (!wlRows.length) return { ok: true, items: {}, updatedAt: nowLocal_('KR', 'HH:mm') };

  var rsByKey = {};
  safeTable_('rule_state').forEach(function (r) { if (r.key) rsByKey[String(r.key)] = r; });
  var uniByCode = {};
  safeTable_('universe').forEach(function (u) {
    if (u.code) uniByCode[Lib.normCode('KR', u.code)] = u;
  });

  var opts = {
    nearHigh: numOrNull_(getSetting_('NEAR_HIGH_52W', 0.75)) || 0.75,
    athMin: numOrNull_(getSetting_('ATH_MIN', 0.70)) || 0.70,
    riseLookback: numOrNull_(getSetting_('SMA_RISE_LOOKBACK', 21)) || 21,
    volMult: numOrNull_(getSetting_('VOL_MULT', 1.5)) || 1.5,
    volLookback: numOrNull_(getSetting_('VOL_LOOKBACK', 20)) || 20
  };

  var items = {};
  var needYahoo = [];
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) {}

  wlRows.forEach(function (r) {
    var m = String(r.market || 'KR').toUpperCase();
    var c = Lib.normCode(m, r.code);
    var key = m + ':' + c;
    var rs = rsByKey[key] || {};
    var parsed = null;
    try {
      var raw = String(rs.detail || '').split(' | ')[0].trim();
      if (raw && raw.charAt(0) === '{') parsed = JSON.parse(raw);
    } catch (e) {}

    if (parsed && typeof parsed.near52 === 'boolean' && typeof parsed.sma200Rising === 'boolean' && typeof parsed.sma150Above200 === 'boolean') {
      items[key] = {
        key: key,
        group: watchTrendGroup_(parsed, rs.entry_now),
        checks: {
          near52: parsed.near52,
          sma200Rising: parsed.sma200Rising,
          sma150Above200: parsed.sma150Above200,
          nearAth: parsed.nearAth !== undefined ? parsed.nearAth : null,
          volSurge: parsed.volSurge !== undefined ? parsed.volSurge : null
        },
        gapHi52Pct: null,
        volX: null,
        src: 'sheet',
        asOf: fmtDate_(rs.last_eval)
      };
      return;
    }

    var cKey = 'wtrend_v1_' + m + '_' + c;
    if (cache) {
      try {
        var hit = cache.get(cKey);
        if (hit) { items[key] = JSON.parse(hit); return; }
      } catch (e) {}
    }

    var sym = m === 'US'
      ? c.replace(/\./g, '-')
      : (uniByCode[c] && /KOSDAQ/i.test(String(uniByCode[c].market_div || '')) ? (c + '.KQ') : (c + '.KS'));
    needYahoo.push({
      key: key, market: m, code: c, sym: sym, cacheKey: cKey,
      athManual: numOrNull_(r.ath_manual), entryNow: rs.entry_now
    });
  });

  if (needYahoo.length) {
    var reqs = needYahoo.map(function (it) {
      return {
        url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(it.sym) + '?range=1y&interval=1d',
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };
    });
    var resps = [];
    try {
      resps = UrlFetchApp.fetchAll ? UrlFetchApp.fetchAll(reqs) : reqs.map(function (rq) { return UrlFetchApp.fetch(rq.url, rq); });
    } catch (e) { resps = []; }

    var nowHm = nowLocal_('KR', 'HH:mm');
    needYahoo.forEach(function (it, idx) {
      var resObj = null;
      try {
        var resp = resps[idx];
        if (resp && (!resp.getResponseCode || resp.getResponseCode() < 400)) {
          var j = JSON.parse(resp.getContentText());
          var r0 = j && j.chart && j.chart.result && j.chart.result[0];
          var ts = r0 && r0.timestamp;
          var q = r0 && r0.indicators && r0.indicators.quote && r0.indicators.quote[0];
          var meta = (r0 && r0.meta) || {};
          if (ts && q && q.close) {
            var bars = [];
            for (var i = 0; i < ts.length; i++) {
              var cl = q.close[i];
              if (cl === null || cl === undefined || !isFinite(cl) || cl <= 0) continue;
              bars.push({ close: cl, volume: (q.volume && isFinite(q.volume[i]) && q.volume[i] >= 0) ? q.volume[i] : 0 });
            }
            if (bars.length >= 25) {
              var h52 = numOrNull_(meta.fiftyTwoWeekHigh);
              var ev = Lib.evalEntry(bars, Object.assign({}, opts, { high52: h52, athManual: it.athManual }));
              var gapHi52 = (ev.last !== null && ev.high52 && ev.high52 > 0)
                ? Math.round(((ev.last - ev.high52) / ev.high52) * 1000) / 10 : null;
              var vols = bars.map(function (b) { return b.volume; });
              var vAvg = vols.length >= 21 ? (vols.slice(-21, -1).reduce(function (a, b) { return a + b; }, 0) / 20) : null;
              var volX = (vAvg && vAvg > 0) ? Math.round((vols[vols.length - 1] / vAvg) * 100) / 100 : null;
              resObj = {
                key: it.key,
                group: watchTrendGroup_(ev.checks, it.entryNow),
                checks: ev.checks,
                gapHi52Pct: gapHi52,
                volX: volX,
                src: 'yahoo',
                asOf: nowHm
              };
            }
          }
        }
      } catch (e) {}

      if (!resObj) {
        resObj = {
          key: it.key, group: 'wait',
          checks: { near52: null, sma200Rising: null, sma150Above200: null, nearAth: null, volSurge: null },
          gapHi52Pct: null, volX: null, src: 'yahoo', asOf: nowHm
        };
      }
      items[it.key] = resObj;
      if (cache) { try { cache.put(it.cacheKey, JSON.stringify(resObj), 21600); } catch (e) {} }
    });
  }

  return { ok: true, items: items, updatedAt: nowLocal_('KR', 'HH:mm') };
}

/** v0.8.9c L: 섹터 대표 ETF 매핑(getSectorFlow의 usSpecs·krSpecs와 동일) */
function sectorEtfFor_(market, major) {
  var m = String(market || 'KR').toUpperCase();
  var specs = m === 'US' ? [
    { sector: '__BENCH__', sym: 'SPY', label: 'S&P 500' },
    { sector: '정보기술(IT)', sym: 'XLK', label: 'XLK' },
    { sector: '커뮤니케이션 서비스', sym: 'XLC', label: 'XLC' },
    { sector: '자유소비재', sym: 'XLY', label: 'XLY' },
    { sector: '필수소비재', sym: 'XLP', label: 'XLP' },
    { sector: '헬스케어', sym: 'XLV', label: 'XLV' },
    { sector: '금융', sym: 'XLF', label: 'XLF' },
    { sector: '산업재', sym: 'XLI', label: 'XLI' },
    { sector: '소재', sym: 'XLB', label: 'XLB' },
    { sector: '에너지', sym: 'XLE', label: 'XLE' },
    { sector: '유틸리티', sym: 'XLU', label: 'XLU' },
    { sector: '부동산', sym: 'XLRE', label: 'XLRE' }
  ] : [
    { sector: '__BENCH__', sym: '069500.KS', label: 'KODEX 200' },
    { sector: '정보기술(IT)', sym: '091160.KS', label: 'KODEX 반도체' },
    { sector: '커뮤니케이션 서비스', sym: '266360.KS', label: 'KODEX 미디어&엔터' },
    { sector: '자유소비재', sym: '091180.KS', label: 'KODEX 자동차' },
    { sector: '필수소비재', sym: '266410.KS', label: 'KODEX 필수소비재' },
    { sector: '헬스케어', sym: '244580.KS', label: 'KODEX 바이오' },
    { sector: '금융', sym: '091170.KS', label: 'KODEX 은행' },
    { sector: '산업재', sym: '117700.KS', label: 'KODEX 건설' },
    { sector: '소재', sym: '117680.KS', label: 'KODEX 철강' },
    { sector: '에너지', sym: '117460.KS', label: 'KODEX 에너지화학' },
    { sector: '부동산', sym: '329200.KS', label: 'TIGER 리츠부동산' }
  ];
  var bench = specs[0];
  var sec = null;
  for (var i = 1; i < specs.length; i++) {
    if (specs[i].sector === major) { sec = specs[i]; break; }
  }
  return { bench: bench, sector: sec };
}

/** v0.8.9c L: 야후 일봉 응답에서 buyDate 이후 첫 거래일 ~ 마지막 거래일 수익률(%) 계산 */
function calcYahooPeriodRet_(resp, buyDate) {
  try {
    if (!resp || (resp.getResponseCode && resp.getResponseCode() >= 400)) return null;
    var j = JSON.parse(resp.getContentText());
    var r0 = j && j.chart && j.chart.result && j.chart.result[0];
    var ts = r0 && r0.timestamp;
    var q = r0 && r0.indicators && r0.indicators.quote && r0.indicators.quote[0];
    if (!ts || !q || !q.close) return null;
    var bars = [];
    for (var i = 0; i < ts.length; i++) {
      var cl = q.close[i];
      if (cl === null || cl === undefined || !isFinite(cl) || cl <= 0) continue;
      var d = new Date(ts[i] * 1000);
      var ymd = Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd');
      bars.push({ ymd: ymd, close: cl });
    }
    if (bars.length < 2) return null;
    var startBar = null;
    for (var k = 0; k < bars.length; k++) {
      if (bars[k].ymd >= buyDate) { startBar = bars[k]; break; }
    }
    if (!startBar) return null;
    var endBar = bars[bars.length - 1];
    if (startBar.close <= 0) return null;
    return {
      retPct: Math.round(((endBar.close - startBar.close) / startBar.close) * 1000) / 10,
      startYmd: startBar.ymd,
      endYmd: endBar.ymd
    };
  } catch (e) { return null; }
}

/** v0.8.9c L: 3분해 점검 패널 데이터(읽기 전용 · 6시간 캐시 · 시트 쓰기 없음) */
function getThreeSplitCheck(market, code) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var key = m + ':' + c;
  var cacheKey = 'split3_v1_' + m + '_' + c;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  var holdRow = null;
  safeTable_('holdings').forEach(function (r) {
    if (holdRow) return;
    if (String(r.status || 'open').toLowerCase() !== 'open') return;
    var rm = String(r.market || '').toUpperCase();
    var rc = Lib.normCode(rm, r.code);
    if (rm === m && rc === c) holdRow = r;
  });

  var name = holdRow ? String(holdRow.name || c) : c;
  var buyDateRaw = holdRow ? fmtDate_(holdRow.buy_date) : '';
  var buyDate = /^\d{4}-\d{2}-\d{2}$/.test(buyDateRaw) ? buyDateRaw : '';
  var today = nowLocal_('KR', 'yyyy-MM-dd');
  var noteStr = holdRow ? String(holdRow.note || '') : '';
  var buyReason = holdRow ? String(holdRow.buy_reason || '') : '';
  if (!buyReason && noteStr && noteStr.indexOf('손절') !== 0) buyReason = noteStr;

  var majorMap = lookupMajorMap_([key]);
  var major = majorMap[key] || (m === 'KR' ? gicsSectorKR_('', c, name) : gicsSectorUS_('', c, name));
  var etfInfo = sectorEtfFor_(m, major);

  // ① 시장 · ② 업황 수익률 (매수일 있을 때만 야후 일봉 조회)
  var stockRet = null, marketRet = null, sectorRet = null;
  var asOf = today, startYmd = buyDate;
  if (buyDate) {
    var diffDays = Math.max(1, Math.round((new Date(today + 'T00:00:00Z').getTime() - new Date(buyDate + 'T00:00:00Z').getTime()) / 86400000));
    var yRange = diffDays <= 330 ? '1y' : (diffDays <= 680 ? '2y' : (diffDays <= 1700 ? '5y' : '10y'));
    var uniByCode = {};
    if (m === 'KR') {
      safeTable_('universe').forEach(function (u) {
        if (u.code) uniByCode[Lib.normCode('KR', u.code)] = u;
      });
    }
    var stockSym = m === 'US'
      ? c.replace(/\./g, '-')
      : (uniByCode[c] && /KOSDAQ/i.test(String(uniByCode[c].market_div || '')) ? (c + '.KQ') : (c + '.KS'));

    var targets = [
      { kind: 'stock', sym: stockSym },
      { kind: 'bench', sym: etfInfo.bench.sym }
    ];
    if (etfInfo.sector) targets.push({ kind: 'sector', sym: etfInfo.sector.sym });

    var reqs = targets.map(function (t) {
      return {
        url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t.sym) + '?range=' + yRange + '&interval=1d',
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      };
    });
    var resps = [];
    try {
      resps = UrlFetchApp.fetchAll ? UrlFetchApp.fetchAll(reqs) : reqs.map(function (rq) { return UrlFetchApp.fetch(rq.url, rq); });
    } catch (e) { resps = []; }

    targets.forEach(function (t, idx) {
      var res = calcYahooPeriodRet_(resps[idx], buyDate);
      if (!res) return;
      if (t.kind === 'stock') { stockRet = res.retPct; asOf = res.endYmd; startYmd = res.startYmd; }
      if (t.kind === 'bench') marketRet = res.retPct;
      if (t.kind === 'sector') sectorRet = res.retPct;
    });
  }

  // ③ 회사 점수 비교 (한국: scores vs 매수일에 가장 가까운 scores_history, 미국: 점수 이력 없음)
  var curRow = null;
  safeTable_(m === 'KR' ? 'scores' : 'scores_us').forEach(function (r) {
    if (curRow) return;
    if (Lib.normCode(m, r.code) === c) curRow = r;
  });
  var curTotal = curRow ? numOrNull_(curRow.total) : null;
  var company = {
    hasHistory: false,
    curTotal: curTotal,
    pastTotal: null,
    diff: null,
    pastDate: '',
    catDiffs: [],
    note: m === 'US' ? '점수 이력 없음' : ''
  };

  if (m === 'KR') {
    var histRows = safeTable_('scores_history').filter(function (r) {
      return Lib.normCode('KR', r.code) === c && /^\d{4}-\d{2}-\d{2}$/.test(fmtDate_(r.snapshot_date));
    });
    if (!buyDate) {
      company.note = '매수일 미입력';
    } else if (!histRows.length) {
      company.note = '점수 이력 없음';
    } else {
      var buyMs = new Date(buyDate + 'T00:00:00Z').getTime();
      var bestRow = null, bestDist = Infinity;
      histRows.forEach(function (r) {
        var sd = fmtDate_(r.snapshot_date);
        var dist = Math.abs(new Date(sd + 'T00:00:00Z').getTime() - buyMs);
        if (dist < bestDist) { bestDist = dist; bestRow = r; }
      });
      if (bestRow) {
        var pastTotal = numOrNull_(bestRow.total);
        company.hasHistory = true;
        company.pastTotal = pastTotal;
        company.pastDate = fmtDate_(bestRow.snapshot_date);
        company.diff = (curTotal !== null && pastTotal !== null) ? Math.round((curTotal - pastTotal) * 10) / 10 : null;
        var isFin = String((curRow && curRow.type) || bestRow.type || '') === '금융';
        var catDefs = isFin
          ? [['수익성', ['s_F1', 's_F2']], ['저평가', ['s_F3']], ['주주환원', ['s_F4']]]
          : [['수익성', ['s_P1', 's_P2']], ['이익의 질', ['s_Q1', 's_Q2']], ['성장성', ['s_G1', 's_G2']], ['저평가', ['s_V1', 's_V2']], ['주주환원', ['s_S1', 's_S2']]];
        catDefs.forEach(function (def) {
          if (!curRow) return;
          var sumOf = function (row, cols) {
            var s = 0, cnt = 0;
            cols.forEach(function (col) { var v = numOrNull_(row[col]); if (v !== null) { s += v; cnt++; } });
            return cnt ? Math.round(s * 10) / 10 : null;
          };
          var cv = sumOf(curRow, def[1]);
          var pv = sumOf(bestRow, def[1]);
          if (cv !== null && pv !== null) {
            company.catDiffs.push({ label: def[0], cur: cv, past: pv, diff: Math.round((cv - pv) * 10) / 10 });
          }
        });
      }
    }
  }

  // 참고: qual의 swot_w · pre_mortem 1줄씩
  var qualRow = null;
  safeTable_('qual').forEach(function (r) {
    if (qualRow) return;
    if (String(r.market || '').toUpperCase() === m && Lib.normCode(m, r.code) === c) qualRow = r;
  });
  var oneLineOf = function (txt) {
    var s = String(txt || '').replace(/\r?\n+/g, ' ').trim();
    return s.length > 140 ? (s.slice(0, 140) + '…') : s;
  };
  var qualUpd = qualRow ? fmtDate_(qualRow.updated_at) : '';
  var qualAgeDays = /^\d{4}-\d{2}-\d{2}$/.test(qualUpd)
    ? Math.max(0, Math.round((new Date(today + 'T00:00:00Z').getTime() - new Date(qualUpd + 'T00:00:00Z').getTime()) / 86400000))
    : null;
  var qualRef = {
    swot_w: qualRow ? oneLineOf(qualRow.swot_w) : '',
    pre_mortem: qualRow ? oneLineOf(qualRow.pre_mortem) : '',
    updated_at: qualUpd,
    ageDays: qualAgeDays
  };

  // 관찰형 1줄 요약 (행동 지시 표현 금지)
  var fmtSign = function (v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; };
  var summaryParts = [];
  if (!buyDate) {
    summaryParts.push('매수일이 입력되지 않아 시장·업황 기간 수익률은 계산하지 않았어요.');
  } else {
    var segs = [];
    if (marketRet !== null) segs.push('지수 ' + fmtSign(marketRet));
    if (sectorRet !== null) segs.push('섹터 ' + fmtSign(sectorRet));
    if (stockRet !== null) segs.push('종목 ' + fmtSign(stockRet));
    if (segs.length) {
      var line = '같은 기간 ' + segs.join(', ') + '예요.';
      if (sectorRet !== null && stockRet !== null && sectorRet <= -10 && (stockRet - sectorRet) > -10) {
        line += ' 하락의 상당 부분이 섹터 전체 흐름과 겹쳐요.';
      } else if (marketRet !== null && stockRet !== null && marketRet <= -10 && (stockRet - marketRet) > -10) {
        line += ' 시장 전체 하락 흐름과 겹치는 구간이에요.';
      } else if (sectorRet !== null && stockRet !== null && (stockRet - sectorRet) <= -10) {
        line += ' 지수·섹터보다 종목 자체 하락 폭이 더 커요.';
      }
      summaryParts.push(line);
    } else {
      summaryParts.push('해당 기간의 시세 자료가 부족해 수익률을 계산하지 못했어요.');
    }
  }
  if (company.hasHistory && company.curTotal !== null && company.pastTotal !== null && company.diff !== null) {
    var dirWord = company.diff < 0 ? '낮아졌어요' : (company.diff > 0 ? '높아졌어요' : '같아요');
    var worstCat = company.catDiffs.slice().sort(function (a, b) { return a.diff - b.diff; })[0];
    var catNote = (worstCat && worstCat.diff < 0) ? ('(' + worstCat.label + ' ' + worstCat.diff.toFixed(1) + ')') : '';
    summaryParts.push('점수가 매수 때 ' + company.pastTotal.toFixed(1) + ' → 지금 ' + company.curTotal.toFixed(1) + '로 ' + dirWord + catNote + '.');
  }

  var result = {
    ok: true,
    key: key,
    market: m,
    code: c,
    name: name,
    major: major,
    buyDate: buyDate,
    buyDateMissing: !buyDate,
    period: { from: startYmd || buyDate, to: asOf },
    asOf: asOf,
    marketBench: { label: etfInfo.bench.label, sym: etfInfo.bench.sym, retPct: marketRet },
    sectorBench: { label: etfInfo.sector ? etfInfo.sector.label : '', sym: etfInfo.sector ? etfInfo.sector.sym : '', retPct: sectorRet },
    stockRet: stockRet,
    company: company,
    qualRef: qualRef,
    buyReason: buyReason,
    summaryLine: summaryParts.join(' '),
    footerNote: '원인을 나눠 본 참고 자료예요. 매매 판단과 실행은 직접 해요.'
  };

  if (cache) { try { cache.put(cacheKey, JSON.stringify(result), 21600); } catch (e) {} }
  return result;
}
