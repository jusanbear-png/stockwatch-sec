/**
 * 종목 감시 프로그램 — 웹 앱 백엔드 (v0.8.0)
 *
 * Apps Script 웹 앱(doGet)으로 Dashboard.html(확정 시안 v7 기반 7탭 읽기 전용)을 제공하고,
 * 종목감시_v1 시트의 실제 데이터를 읽어 내려 준다.
 *
 * 원칙(HANDOFF.md 1절):
 *   - 주문·매수/매도 추천·목표 비중·승률 제시 없음
 *   - API 키(Script Properties)는 절대 브라우저로 내려 보내지 않음
 *   - 모르는 값은 0이 아니라 N/A(null)로 유지, na_filled·total_known 함께 전달
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('종목감시 대시보드 (v' + APP.VERSION + ')')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** 미국 SIC 앞 2자리 → 8개 산업 대분류(한국 FLib.majorSectorKR과 동일한 대분류명) */
function majorSectorUS_(sic) {
  var s = String(sic || '');
  var p2 = s.slice(0, 2);
  if (/^(35|36|38|48|73)$/.test(p2)) return '반도체·IT';
  if (/^(28|80)$/.test(p2)) return '바이오·헬스케어';
  if (/^(37)$/.test(p2)) return '자동차·기계';
  if (/^(20|21|52|53|54|56|58|59)$/.test(p2)) return '소비재·유통';
  if (/^(60|61|62|63|64|67)$/.test(p2)) return '금융';
  if (/^(10|13|29|49)$/.test(p2)) return '에너지·유틸리티';
  if (/^(15|16|17|32|33|34)$/.test(p2)) return '소재·건설';
  return '기타';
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

function numOrNull_(v) {
  if (v === null || v === undefined || v === '' || v === 'N/A') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}

function compactScoreRow_(r, market) {
  var mkt = String(r.market || market || '').toUpperCase();
  var code = Lib.normCode(mkt, r.code);
  var sec = String(r.sector || '');
  var major = mkt === 'KR'
    ? (typeof FLib !== 'undefined' && FLib.majorSectorKR ? FLib.majorSectorKR(sec) : '기타')
    : majorSectorUS_(sec);
  var naStr = String(r.na_filled || '').trim();
  var naList = naStr ? naStr.split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [];
  var sKeys = ['P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2', 'S1', 'S2', 'F1', 'F2', 'F3', 'F4'];
  var sObj = {};
  sKeys.forEach(function (k) {
    var raw = r['s_' + k];
    if (raw === undefined || raw === '') return;
    sObj[k] = raw === 'N/A' ? null : numOrNull_(raw);
  });
  return {
    market: mkt,
    code: code,
    name: String(r.name || ''),
    sector: sec,
    major: major,
    type: String(r.type || '일반'),
    status: String(r.status || ''),
    total: numOrNull_(r.total),
    total_known: numOrNull_(r.total_known),
    total_max: numOrNull_(r.total_max),
    na_filled: naList,
    rank_pct: numOrNull_(r.rank_pct),
    sector_rank: String(r.sector_rank || ''),
    sub_profit: numOrNull_(r.sub_profit),
    sub_quality: numOrNull_(r.sub_quality),
    sub_growth: numOrNull_(r.sub_growth),
    sub_value: numOrNull_(r.sub_value),
    sub_return: numOrNull_(r.sub_return),
    judged: String(r.judged || ''),
    roe: numOrNull_(r.roe),
    per_now: numOrNull_(r.per_now),
    pbr_now: numOrNull_(r.pbr_now),
    per_pct: numOrNull_(r.per_pct),
    pbr_pct: numOrNull_(r.pbr_pct),
    netdebt_ebitda: numOrNull_(r.netdebt_ebitda),
    shr: numOrNull_(r.shr),
    rev_ttm: numOrNull_(r.rev_ttm),
    ni_ttm: numOrNull_(r.ni_ttm),
    latest_report: String(r.latest_report || ''),
    mcap_asof: String(r.mcap_asof || ''),
    badge: String(r.badge || ''),
    s: sObj
  };
}

/** 웹 앱 초기화 및 상단 '새로고침' 버튼에서 호출. API 키는 절대 포함하지 않는다. */
function getDashboardData() {
  var safeKeys = [
    'MAX_POSITION_KRW', 'MAX_HOLDINGS', 'LOSS_STOP_PCT',
    'CASH_KRW', 'CASH_USD', 'MAX_HIT_PCT',
    'STOP_AUTO_RAISE', 'STOP_AUTO_RAISE_VALUE', 'ATR_N', 'ATR_MULT',
    'T1_RESULT', 'T2_RESULT', 'T3_RESULT', 'LAST_SUCCESS'
  ];
  var settings = {};
  safeKeys.forEach(function (k) { settings[k] = getSetting_(k, ''); });

  // dash_quotes: 보유/관심 실시간 주가 + MKT:* 시장 지표·환율
  var dqRows = safeTable_('dash_quotes');
  var quotesByKey = {};
  var markets = [];
  var fx = 1350;
  dqRows.forEach(function (r) {
    var k = String(r.key || '').trim();
    if (!k) return;
    var item = {
      key: k,
      name: String(r.name || ''),
      price: numOrNull_(r.price),
      high52: numOrNull_(r.high52),
      low52: numOrNull_(r.low52),
      changepct: numOrNull_(r.changepct),
      closeyest: numOrNull_(r.closeyest),
      tradetime: String(r.tradetime || ''),
      symbol: String(r.symbol || '')
    };
    quotesByKey[k] = item;
    if (k === 'MKT:USDKRW' && item.price && item.price > 0) fx = item.price;
    if (k.indexOf('MKT:') === 0) markets.push(item);
  });

  // rule_state / valuation 매핑
  var rsByKey = {};
  safeTable_('rule_state').forEach(function (r) {
    if (r.key) rsByKey[String(r.key)] = r;
  });
  var valByKey = {};
  safeTable_('valuation').forEach(function (r) {
    var m = String(r.market || '').toUpperCase();
    var c = Lib.normCode(m, r.code);
    if (!m || !c) return;
    valByKey[m + ':' + c] = {
      market: m,
      code: c,
      name: String(r.name || ''),
      base_value: numOrNull_(r.base_value),
      low_value: numOrNull_(r.low_value),
      high_value: numOrNull_(r.high_value),
      currency: String(r.currency || ''),
      as_of: String(r.as_of || ''),
      method: String(r.method || ''),
      note: String(r.note || '')
    };
  });

  // holdings (open만)
  var holdings = safeTable_('holdings')
    .filter(function (r) { return String(r.status || 'open').toLowerCase() === 'open' && r.code; })
    .map(function (r) {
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
        ? ((curPrice - stopPrice) / curPrice) * 100
        : null;
      // note에 "ATR22(13,307)" 형태가 있으면 변동폭 대비 여유 계산(없으면 null)
      var atrMatch = String(r.note || '').match(/ATR\d*\(([\d,.]+)/i);
      var atrVal = atrMatch ? numOrNull_(atrMatch[1].replace(/,/g, '')) : null;
      var atrMult = (curPrice !== null && stopPrice !== null && atrVal && atrVal > 0)
        ? Math.round(((curPrice - stopPrice) / atrVal) * 10) / 10
        : null;
      return {
        key: k,
        market: m,
        exchange: String(r.exchange || ''),
        code: c,
        name: String(r.name || ''),
        method: String(r.stop_method || '가치형'),
        qty: qty,
        buy_price: buyPrice,
        price: curPrice,
        tradetime: q.tradetime || '',
        stop_price: stopPrice,
        gap_pct: gapPct !== null ? Math.round(gapPct * 10) / 10 : null,
        atr_mult: atrMult,
        base_value: v ? v.base_value : null,
        note: String(r.note || ''),
        rule_state: String(rs.state || ''),
        rule_detail: String(rs.detail || '')
      };
    });

  // watchlist (active만)
  var watchlist = safeTable_('watchlist')
    .filter(function (r) { return String(r.status || 'active').toLowerCase() === 'active' && r.code; })
    .map(function (r) {
      var m = String(r.market || '').toUpperCase();
      var c = Lib.normCode(m, r.code);
      var k = m + ':' + c;
      var rs = rsByKey[k] || {};
      var q = quotesByKey[k] || {};
      return {
        key: k,
        market: m,
        exchange: String(r.exchange || ''),
        code: c,
        name: String(r.name || ''),
        added_date: String(r.added_date || ''),
        reason: String(r.reason || ''),
        price: q.price !== undefined ? q.price : null,
        entry_now: String(rs.entry_now || ''),
        state: String(rs.state || ''),
        detail: String(rs.detail || ''),
        last_eval: String(rs.last_eval || '')
      };
    });

  // scores (KR) & scores_us (US)
  var scoresKR = safeTable_('scores').filter(function (r) { return r.code; }).map(function (r) { return compactScoreRow_(r, 'KR'); });
  var scoresUS = safeTable_('scores_us').filter(function (r) { return r.code; }).map(function (r) { return compactScoreRow_(r, 'US'); });

  // 최근 알림 20건 & 최근 실행 기록 30건(키 가림 보장)
  var alerts = safeTable_('alerts_log').slice(-20).reverse().map(function (r) {
    return { ts: String(r.ts || ''), market: String(r.market || ''), code: String(r.code || ''), type: String(r.type || ''), message: String(r.message || '') };
  });
  var runLog = safeTable_('run_log').slice(-30).reverse().map(function (r) {
    return { ts: String(r.ts || ''), job: String(r.job || ''), status: String(r.status || ''), detail: Lib.maskKeys(r.detail || ''), duration_ms: numOrNull_(r.duration_ms) };
  });

  var usFreshness = '';
  try { usFreshness = String(props_().getProperty('US_FRESHNESS') || ''); } catch (e) {}

  return {
    version: APP.VERSION,
    generatedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss'),
    fx: fx,
    settings: settings,
    holdings: holdings,
    watchlist: watchlist,
    markets: markets,
    scoresKR: scoresKR,
    scoresUS: scoresUS,
    valuations: valByKey,
    alerts: alerts,
    runLog: runLog,
    usFreshness: usFreshness
  };
}

/**
 * 종목 상세 '지금 기준 새로고침' 버튼:
 * 1종목의 현재가·시가총액을 GOOGLEFINANCE로 즉시 조회하고,
 * 저장된 최근 4분기 순이익(ni_ttm) 기준 실시간 PER·PBR을 계산해 돌려준다(모르면 null=N/A).
 */
function refreshSingleStock(market, code) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var tabName = m === 'US' ? 'scores_us' : 'scores';
  var row = safeTable_(tabName).filter(function (r) { return Lib.normCode(m, r.code) === c; })[0] || {};
  var exch = m === 'KR' ? 'KRX' : '';
  if (m === 'US') {
    var uRow = safeTable_('universe_us').filter(function (r) { return Lib.normCode('US', r.code) === c; })[0];
    exch = (uRow && uRow.exchange) ? String(uRow.exchange) : 'NASDAQ';
  }
  var qMap = readQuotes_([{ market: m, exchange: exch, code: c }]);
  var q = qMap[m + ':' + c] || {};
  var price = numOrNull_(q.price);
  var mcap = numOrNull_(q.marketcap);
  var niTtm = numOrNull_(row.ni_ttm);
  var perOld = numOrNull_(row.per_now);
  var pbrOld = numOrNull_(row.pbr_now);
  var perLive = (mcap !== null && mcap > 0 && niTtm !== null && niTtm > 0)
    ? Math.round((mcap / niTtm) * 100) / 100
    : null;
  var pbrLive = (perLive !== null && perOld !== null && perOld > 0 && pbrOld !== null && pbrOld > 0)
    ? Math.round((pbrOld * (perLive / perOld)) * 100) / 100
    : null;
  return {
    ok: price !== null,
    market: m,
    code: c,
    price: price,
    high52: numOrNull_(q.high52),
    marketcap: mcap,
    tradetime: q.tradetime ? Utilities.formatDate(q.tradetime, APP.TZ[m] || APP.TZ.KR, 'yyyy-MM-dd HH:mm') : '',
    per_live: perLive,
    pbr_live: pbrLive,
    refreshedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss')
  };
}

/** 기록 탭에서 한국 400종목 재무 백그라운드 수집을 수동 시작할 때 호출 */
function startFundKRFromWeb() {
  if (typeof startFundKR !== 'function') return { ok: false, message: 'Fund.gs가 프로젝트에 없습니다.' };
  startFundKR();
  return { ok: true, message: '한국 재무 백그라운드 수집을 예약했어요. 끝나면 메일로 알려 드립니다.' };
}
