/**
 * 종목 감시 프로그램 — 웹 앱 백엔드 (v0.8.5 최종 통합)
 *
 * v0.8.5:
 *   - holdings buy_reason(매수 이유)과 note(손절 상향 자동 기록) 분리 + stop_method(가치형/추세형) 저장 지원
 *   - 보유 종목별 섹터(major) 매핑 추가(섹터별 자산 비중 시각화용)
 *   - ATR22 6시간 CacheService 캐싱으로 첫 로딩 속도 단축
 *   - GEMINI_API_KEY 연동 1클릭 AI 정성 분석(generateQualAI) 및 커뮤니티·이슈 숨김 요약(getCommunitySummary)
 *   - 주요 경제지 뉴스 우선 정렬 + 일반 최신 뉴스 폴백(엔비디아 등 뉴스 누락 해결)
 *   - 수동 정성 편집·불필요한 웹 재무 수집 시작 버튼 제거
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
    ui.alert('Gemini API 키를 저장했어요. 이제 웹 앱 종목 상세에서 AI 정성 분석과 이슈 요약을 바로 쓸 수 있어요.');
  } else {
    props_().deleteProperty('GEMINI_API_KEY');
    ui.alert('Gemini API 키를 삭제했어요.');
  }
}

/** 미국 SIC 앞 2자리 → 8개 산업 대분류(한국 FLib.majorSectorKR과 동일한 대분류명) */
function majorSectorUS_(sic) {
  var p2 = String(sic || '').slice(0, 2);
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
    market: mkt, code: code, name: String(r.name || ''), sector: sec, major: major,
    type: String(r.type || '일반'), status: String(r.status || ''),
    total: numOrNull_(r.total), total_known: numOrNull_(r.total_known), total_max: numOrNull_(r.total_max),
    na_filled: naList, rank_pct: numOrNull_(r.rank_pct), sector_rank: String(r.sector_rank || ''),
    sub_profit: numOrNull_(r.sub_profit), sub_quality: numOrNull_(r.sub_quality), sub_growth: numOrNull_(r.sub_growth),
    sub_value: numOrNull_(r.sub_value), sub_return: numOrNull_(r.sub_return),
    judged: String(r.judged || ''), roe: numOrNull_(r.roe), per_now: numOrNull_(r.per_now), pbr_now: numOrNull_(r.pbr_now),
    per_pct: numOrNull_(r.per_pct), pbr_pct: numOrNull_(r.pbr_pct), netdebt_ebitda: numOrNull_(r.netdebt_ebitda),
    shr: numOrNull_(r.shr), rev_ttm: numOrNull_(r.rev_ttm), ni_ttm: numOrNull_(r.ni_ttm),
    latest_report: String(r.latest_report || ''), mcap_asof: String(r.mcap_asof || ''), badge: String(r.badge || ''),
    s: sObj
  };
}

/** 보유 종목의 ATR22를 이력 파일에서 계산하고 6시간 캐싱(첫 로딩 속도 단축) */
function computeHoldingAtrMap_(openKeys, atrN) {
  var map = {};
  if (!openKeys || !openKeys.length) return map;
  var cacheKey = 'HOLD_ATR_' + (atrN || 22) + '_' + openKeys.slice().sort().join(',');
  try {
    if (typeof CacheService !== 'undefined') {
      var cached = CacheService.getScriptCache().get(cacheKey);
      if (cached) return JSON.parse(cached);
    }
  } catch (e) {}
  try {
    var hid = props_().getProperty('HISTORY_ID');
    if (!hid) return map;
    var hss = SpreadsheetApp.openById(hid);
    var hsh = hss && hss.getSheetByName(APP.HISTORY_SHEET);
    if (!hsh || hsh.getLastRow() < 2) return map;
    var vals = hsh.getDataRange().getValues();
    var need = {};
    openKeys.forEach(function (k) { need[k] = []; });
    for (var i = 1; i < vals.length; i++) {
      var r = vals[i];
      var m = String(r[1] || '').toUpperCase();
      var k = m + ':' + Lib.normCode(m, r[2]);
      if (need[k]) {
        need[k].push({ date: Lib.normDate(r[0]), close: numOrNull_(r[3]), high: numOrNull_(r[5]), low: numOrNull_(r[6]) });
      }
    }
    openKeys.forEach(function (k) {
      var hist = Lib.cleanHistory(need[k]);
      var v = Lib.atr(hist, atrN || 22);
      if (v !== null && isFinite(v) && v > 0) map[k] = v;
    });
    if (typeof CacheService !== 'undefined') {
      CacheService.getScriptCache().put(cacheKey, JSON.stringify(map), 21600);
    }
  } catch (e) {}
  return map;
}

/** 보유 종목의 섹터(major)만 가볍게 조회(캐싱 적용) */
function lookupMajorMap_(openKeys) {
  var map = {};
  if (!openKeys || !openKeys.length) return map;
  var cacheKey = 'HOLD_MAJ_' + openKeys.slice().sort().join(',');
  try {
    if (typeof CacheService !== 'undefined') {
      var cached = CacheService.getScriptCache().get(cacheKey);
      if (cached) return JSON.parse(cached);
    }
  } catch (e) {}
  var needKR = {}, needUS = {};
  openKeys.forEach(function (k) {
    var p = k.split(':');
    if (p[0] === 'KR') needKR[p[1]] = true;
    else if (p[0] === 'US') needUS[p[1]] = true;
  });
  if (Object.keys(needKR).length) {
    safeTable_('scores').forEach(function (r) {
      var c = Lib.normCode('KR', r.code);
      if (needKR[c]) map['KR:' + c] = (typeof FLib !== 'undefined' && FLib.majorSectorKR) ? FLib.majorSectorKR(r.sector) : '기타';
    });
  }
  if (Object.keys(needUS).length) {
    safeTable_('scores_us').forEach(function (r) {
      var c = Lib.normCode('US', r.code);
      if (needUS[c]) map['US:' + c] = majorSectorUS_(r.sector);
    });
  }
  try {
    if (typeof CacheService !== 'undefined') {
      CacheService.getScriptCache().put(cacheKey, JSON.stringify(map), 21600);
    }
  } catch (e) {}
  return map;
}

/** 1단계 빠른 로딩(홈·내 자산·관심·시장·기록) */
function getFastData() {
  var safeKeys = [
    'MAX_POSITION_KRW', 'MAX_HOLDINGS', 'LOSS_STOP_PCT',
    'CASH_KRW', 'CASH_USD', 'MAX_HIT_PCT',
    'STOP_AUTO_RAISE', 'STOP_AUTO_RAISE_VALUE', 'ATR_N', 'ATR_MULT',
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
      tradetime: String(r.tradetime || ''), symbol: String(r.symbol || '')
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
      currency: String(r.currency || ''), as_of: String(r.as_of || ''), method: String(r.method || ''), note: String(r.note || '')
    };
  });

  var qualByKey = {};
  safeTable_('qual').forEach(function (r) {
    var m = String(r.market || '').toUpperCase();
    var c = Lib.normCode(m, r.code);
    if (!m || !c) return;
    qualByKey[m + ':' + c] = {
      updated_at: String(r.updated_at || ''), rev_mix: String(r.rev_mix || ''),
      moat_level: String(r.moat_level || ''), moat_tags: String(r.moat_tags || ''),
      swot_s: String(r.swot_s || ''), swot_w: String(r.swot_w || ''),
      swot_o: String(r.swot_o || ''), swot_t: String(r.swot_t || ''),
      pre_mortem: String(r.pre_mortem || '')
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
    // buy_reason이 비어 있고 note가 손절 자동 기록이 아니면 기존 매수 이유로 표시
    var buyReason = String(r.buy_reason || '');
    if (!buyReason && noteStr && noteStr.indexOf('손절') !== 0) buyReason = noteStr;
    return {
      key: k, market: m, exchange: String(r.exchange || ''), code: c, name: String(r.name || ''),
      major: majorMap[k] || '기타',
      method: String(r.stop_method || '가치형'),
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
        added_date: String(r.added_date || ''), reason: String(r.reason || ''),
        price: q.price !== undefined ? q.price : null,
        entry_now: String(rs.entry_now || ''), state: String(rs.state || ''),
        detail: String(rs.detail || ''), last_eval: String(rs.last_eval || '')
      };
    });

  var alerts = safeTable_('alerts_log').slice(-20).reverse().map(function (r) {
    return { ts: String(r.ts || ''), market: String(r.market || ''), code: String(r.code || ''), type: String(r.type || ''), message: String(r.message || '') };
  });
  var runLog = safeTable_('run_log').slice(-30).reverse().map(function (r) {
    return { ts: String(r.ts || ''), job: String(r.job || ''), status: String(r.status || ''), detail: Lib.maskKeys(r.detail || ''), duration_ms: numOrNull_(r.duration_ms) };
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
  return { scoresKR: scoresKR, scoresUS: scoresUS, loadedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss') };
}

function getDashboardData() {
  var fast = getFastData();
  var sc = getScoresData();
  fast.scoresKR = sc.scoresKR;
  fast.scoresUS = sc.scoresUS;
  return fast;
}

// ============================================================
// 입력 저장 (현금·안전장치·보유[수량·평단가·유형·매수이유]·★관심·관심이유; 손절가·note 보호)
// ============================================================

function upsertSetting_(key, value, desc) {
  var sh = sheet_('settings');
  var rows = readTable_('settings');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].key === key) {
      sh.getRange(i + 2, 2).setValue(value);
      return;
    }
  }
  appendRows_(sh, [[key, value, desc || '웹 앱에서 저장']]);
}

function saveCashAndGuards(payload) {
  var p = payload || {};
  if (p.cashKrw !== undefined) upsertSetting_('CASH_KRW', p.cashKrw === '' ? '' : Math.max(0, Math.round(Number(p.cashKrw) || 0)), '보유 현금 원화(원, 웹 앱)');
  if (p.cashUsd !== undefined) upsertSetting_('CASH_USD', p.cashUsd === '' ? '' : Math.max(0, Math.round((Number(p.cashUsd) || 0) * 100) / 100), '보유 현금 달러($, 웹 앱)');
  if (p.maxPosKrw !== undefined) upsertSetting_('MAX_POSITION_KRW', p.maxPosKrw === '' ? '' : Math.max(0, Math.round(Number(p.maxPosKrw) || 0)), '안전장치: 종목당 최대 금액(원)');
  if (p.maxHoldings !== undefined) upsertSetting_('MAX_HOLDINGS', p.maxHoldings === '' ? '' : Math.max(1, Math.round(Number(p.maxHoldings) || 1)), '안전장치: 최대 보유 종목 수');
  if (p.maxHitPct !== undefined) upsertSetting_('MAX_HIT_PCT', p.maxHitPct === '' || p.maxHitPct === null ? '' : Math.max(0, Number(p.maxHitPct) || 0), '안전장치: 1종목 손절 시 최대 타격(총자산 %, 웹 앱)');
  return { ok: true, savedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss') };
}

/**
 * 보유 종목의 수량(qty)·평단가(buy_price)·손절유형(stop_method)·매수이유(buy_reason)만 수정.
 * 손절가(stop_price)와 손절 자동 상향 기록(note)은 절대 건드리지 않는다.
 */
function updateHoldingRow(market, code, qty, buyPrice, stopMethod, buyReason) {
  var m = String(market || '').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = sheet_('holdings');
  var head = APP.SHEETS.holdings;
  // 구버전 시트에 buy_reason 헤더가 아직 없으면 자동으로 열 헤더 추가
  var lastCol = sh.getLastColumn ? sh.getLastColumn() : head.length;
  var curHead = sh.getRange(1, 1, 1, Math.max(lastCol, head.length)).getValues()[0];
  var jReason = curHead.indexOf('buy_reason') + 1;
  if (jReason === 0) {
    jReason = head.indexOf('buy_reason') + 1;
    sh.getRange(1, jReason).setValue('buy_reason').setFontWeight('bold');
  }
  var rows = readTable_('holdings');
  var jQty = head.indexOf('qty') + 1;
  var jBuy = head.indexOf('buy_price') + 1;
  var jMethod = head.indexOf('stop_method') + 1;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.status || 'open').toLowerCase() === 'open' &&
        String(r.market || '').toUpperCase() === m &&
        Lib.normCode(m, r.code) === c) {
      if (qty !== undefined && qty !== null && qty !== '') sh.getRange(i + 2, jQty).setValue(Math.max(0, Number(qty) || 0));
      if (buyPrice !== undefined && buyPrice !== null && buyPrice !== '') sh.getRange(i + 2, jBuy).setValue(Math.max(0, Number(buyPrice) || 0));
      if (stopMethod === '가치형' || stopMethod === '추세형') sh.getRange(i + 2, jMethod).setValue(stopMethod);
      if (buyReason !== undefined && buyReason !== null) sh.getRange(i + 2, jReason).setValue(String(buyReason));
      return { ok: true, key: m + ':' + c, savedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss') };
    }
  }
  return { ok: false, message: '보유 중인 종목을 찾지 못했어요: ' + m + ':' + c };
}

function toggleWatchlistItem(market, code, name, exchange, reason) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = sheet_('watchlist');
  var head = APP.SHEETS.watchlist;
  var rows = readTable_('watchlist');
  var today = todayLocal_('KR');
  var jStatus = head.indexOf('status') + 1;
  var jRemDate = head.indexOf('removed_date') + 1;
  var jRemReason = head.indexOf('removed_reason') + 1;

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.market || '').toUpperCase() === m &&
        Lib.normCode(m, r.code) === c &&
        String(r.status || 'active').toLowerCase() === 'active') {
      sh.getRange(i + 2, jStatus).setValue('removed');
      sh.getRange(i + 2, jRemDate).setNumberFormat('@').setValue(today);
      sh.getRange(i + 2, jRemReason).setValue('웹 앱 ★ 해제');
      return { ok: true, watched: false, key: m + ':' + c };
    }
  }

  var exch = exchange || (m === 'KR' ? 'KRX' : 'NASDAQ');
  if (m === 'US' && !exchange) {
    var uRow = safeTable_('universe_us').filter(function (x) { return Lib.normCode('US', x.code) === c; })[0];
    if (uRow && uRow.exchange) exch = String(uRow.exchange);
  }
  var newRow = [m, exch, c, String(name || c), today, String(reason || '★ 웹 앱에서 추가'), 'active', '', '', '', ''];
  var nextRow = Math.max(2, sh.getLastRow() + 1);
  sh.getRange(nextRow, 3).setNumberFormat('@');
  sh.getRange(nextRow, 5).setNumberFormat('@');
  sh.getRange(nextRow, 1, 1, head.length).setValues([newRow]);
  return { ok: true, watched: true, key: m + ':' + c };
}

function updateWatchReason(market, code, reason) {
  var m = String(market || '').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = sheet_('watchlist');
  var head = APP.SHEETS.watchlist;
  var rows = readTable_('watchlist');
  var jReason = head.indexOf('reason') + 1;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.market || '').toUpperCase() === m &&
        Lib.normCode(m, r.code) === c &&
        String(r.status || 'active').toLowerCase() === 'active') {
      sh.getRange(i + 2, jReason).setValue(String(reason || ''));
      return { ok: true, key: m + ':' + c, savedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss') };
    }
  }
  return { ok: false, message: '관심 종목을 찾지 못했어요: ' + m + ':' + c };
}

function saveQualNote_(market, code, name, q) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var sh = ensureSheetLocal_('qual');
  var head = APP.SHEETS.qual;
  var rows = readTable_('qual');
  var now = todayLocal_('KR');
  var rowVals = [
    m, c, String(name || c), now,
    String(q.rev_mix || ''), String(q.moat_level || ''), String(q.moat_tags || ''),
    String(q.swot_s || ''), String(q.swot_w || ''), String(q.swot_o || ''), String(q.swot_t || ''),
    String(q.pre_mortem || '')
  ];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].market || '').toUpperCase() === m && Lib.normCode(m, rows[i].code) === c) {
      sh.getRange(i + 2, 2).setNumberFormat('@');
      sh.getRange(i + 2, 4).setNumberFormat('@');
      sh.getRange(i + 2, 1, 1, head.length).setValues([rowVals]);
      return now;
    }
  }
  var nextRow = Math.max(2, sh.getLastRow() + 1);
  sh.getRange(nextRow, 2).setNumberFormat('@');
  sh.getRange(nextRow, 4).setNumberFormat('@');
  sh.getRange(nextRow, 1, 1, head.length).setValues([rowVals]);
  return now;
}

// ============================================================
// 종목 상세: 실시간 주가·PER/PBR, 공시·뉴스, AI 정성 분석·이슈 요약
// ============================================================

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
    ? Math.round((mcap / niTtm) * 100) / 100 : null;
  var pbrLive = (perLive !== null && perOld !== null && perOld > 0 && pbrOld !== null && pbrOld > 0)
    ? Math.round((pbrOld * (perLive / perOld)) * 100) / 100 : null;
  return {
    ok: price !== null,
    market: m, code: c, price: price, high52: numOrNull_(q.high52), marketcap: mcap,
    tradetime: q.tradetime ? Utilities.formatDate(q.tradetime, APP.TZ[m] || APP.TZ.KR, 'yyyy-MM-dd HH:mm') : '',
    per_live: perLive, pbr_live: pbrLive,
    refreshedAt: nowLocal_('KR', 'yyyy-MM-dd HH:mm:ss')
  };
}

var MAJOR_NEWS_KR = ['한국경제', '매일경제', '서울경제', '파이낸셜뉴스', '이데일리', '연합뉴스', '조선비즈', '머니투데이', '아시아경제', '헤럴드경제', 'SBS Biz', '비즈니스워치'];
var MAJOR_NEWS_US = ['Reuters', 'Bloomberg', 'Wall Street Journal', 'WSJ', 'CNBC', 'Financial Times', 'MarketWatch', 'Barron', 'Yahoo Finance', 'Seeking Alpha', 'Investor'];

/** 주요 경제지 기사를 우선 정렬하되, 5건이 안 차면 최신 일반 뉴스로 자동 보충 */
function fetchMajorNews_(market, query) {
  var m = String(market || 'KR').toUpperCase();
  var hl = m === 'KR' ? 'ko&gl=KR&ceid=KR:ko' : 'en-US&gl=US&ceid=US:en';
  var url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) + '&hl=' + hl;
  var major = [], other = [];
  try {
    var xml = UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText();
    var doc = XmlService.parse(xml);
    var items = doc.getRootElement().getChild('channel').getChildren('item');
    var allow = m === 'KR' ? MAJOR_NEWS_KR : MAJOR_NEWS_US;
    for (var i = 0; i < items.length && (major.length + other.length) < 12; i++) {
      var title = items[i].getChildText('title') || '';
      var link = items[i].getChildText('link') || '';
      var pub = items[i].getChildText('pubDate') || '';
      var srcEl = items[i].getChild('source');
      var src = srcEl ? srcEl.getText() : '';
      var obj = { title: title, link: link, source: src || '뉴스', date: pub ? pub.slice(0, 16) : '' };
      var isMaj = allow.some(function (a) { return src.indexOf(a) >= 0 || title.indexOf(a) >= 0; });
      if (isMaj) major.push(obj);
      else other.push(obj);
    }
  } catch (e) {}
  return major.concat(other).slice(0, 5);
}

function getStockExtras(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var filings = [];
  var filingLink = '';

  if (m === 'KR') {
    var uRow = safeTable_('universe').filter(function (r) { return Lib.normCode('KR', r.code) === c; })[0];
    var cc = uRow && uRow.corp_code ? String(uRow.corp_code) : '';
    filingLink = 'https://dart.fss.or.kr/dsab007/main.do';
    try {
      var key = props_().getProperty('DART_KEY');
      if (key && cc) {
        var bgn = Lib.addDays(todayLocal_('KR'), -180).replace(/-/g, '');
        var url = 'https://opendart.fss.or.kr/api/list.json?crtfc_key=' + encodeURIComponent(key) +
          '&corp_code=' + encodeURIComponent(cc) + '&bgn_de=' + bgn + '&page_count=5';
        var j = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText());
        if (j && j.status === '000' && j.list) {
          filings = j.list.slice(0, 5).map(function (it) {
            var d = String(it.rcept_dt || '');
            return {
              date: d.length === 8 ? d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) : d,
              title: String(it.report_nm || ''),
              url: it.rcept_no ? 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + it.rcept_no : filingLink
            };
          });
        }
      }
    } catch (e) {}
  } else {
    var usRow = safeTable_('universe_us').filter(function (r) { return Lib.normCode('US', r.code) === c; })[0];
    var cik = usRow && usRow.cik ? String(usRow.cik).replace(/^0+/, '') : '';
    filingLink = cik
      ? 'https://www.sec.gov/edgar/browse/?CIK=' + ('0000000000' + cik).slice(-10)
      : 'https://www.sec.gov/edgar/searchedgar/companysearch';
    filings = [{ date: 'SEC EDGAR', title: nm + ' 공식 10-K / 10-Q / 8-K 공시 바로가기', url: filingLink }];
  }

  var qNews = m === 'KR' ? (nm + ' 주식') : (nm.split(' ')[0] + ' OR ' + c + ' stock');
  var news = fetchMajorNews_(m, qNews);
  var communityLinks = m === 'KR'
    ? [
        { label: '네이버 금융 종목토론실 (미확인 의견)', url: 'https://finance.naver.com/item/board.naver?code=' + encodeURIComponent(c) },
        { label: 'DART 전자공시', url: filingLink }
      ]
    : [
        { label: 'Yahoo Finance Conversations (미확인 의견)', url: 'https://finance.yahoo.com/quote/' + encodeURIComponent(c) + '/community/' },
        { label: 'SEC EDGAR 공시', url: filingLink }
      ];

  return { filings: filings, news: news, communityLinks: communityLinks };
}

function callGeminiJson_(prompt, asJson) {
  var key = String(props_().getProperty('GEMINI_API_KEY') || '').trim();
  if (!key) return { ok: false, needKey: true, message: '시트 메뉴 「종목 감시 → ⑦-2 Gemini API 키 저장」에 키를 먼저 등록해 주세요.' };
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(key);
  var body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: asJson ? { responseMimeType: 'application/json', temperature: 0.3 } : { temperature: 0.3 }
  };
  try {
    var resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    var txt = resp.getContentText();
    if (code >= 400) return { ok: false, message: 'Gemini API 오류(' + code + '): 키 또는 할당량을 확인해 주세요.' };
    var parsed = JSON.parse(txt);
    var out = parsed && parsed.candidates && parsed.candidates[0] && parsed.candidates[0].content && parsed.candidates[0].content.parts && parsed.candidates[0].content.parts[0]
      ? String(parsed.candidates[0].content.parts[0].text || '') : '';
    if (!out) return { ok: false, message: 'AI 응답이 비어 있어요.' };
    return { ok: true, text: out };
  } catch (e) {
    return { ok: false, message: 'AI 호출 실패: ' + Lib.maskKeys(e && e.message ? e.message : e) };
  }
}

/** v0.8.5: 1클릭 AI 정성 분석 생성 → qual 탭 자동 저장 */
function generateQualAI(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var ex = getStockExtras(m, c, nm);
  var tabName = m === 'US' ? 'scores_us' : 'scores';
  var row = safeTable_(tabName).filter(function (r) { return Lib.normCode(m, r.code) === c; })[0] || {};
  var ctxLines = [
    '종목: ' + nm + ' (' + m + ':' + c + ', 업종코드 ' + (row.sector || 'N/A') + ')',
    '최근 보고서: ' + (row.latest_report || 'N/A') + ', ROE: ' + (row.roe || 'N/A') + ', PER: ' + (row.per_now || 'N/A') + ', PBR: ' + (row.pbr_now || 'N/A') + ', 주주환원율: ' + (row.shr || 'N/A'),
    '최근 공시: ' + (ex.filings || []).map(function (f) { return f.date + ' ' + f.title; }).join(' | '),
    '최근 뉴스: ' + (ex.news || []).map(function (n) { return n.source + ': ' + n.title; }).join(' | ')
  ].join('\n');

  var prompt = [
    '너는 개인 투자자의 종목 감시 도구를 돕는 객관적 기업 분석가다.',
    '원칙: 매수·매도 추천, 목표 주가, 목표 비중, 승률 제시는 절대 금지한다. 확인되지 않은 수치는 추정이라고 표시한다.',
    '아래 정보를 바탕으로 한국어 JSON 객체만 반환해라. 키 목록:',
    'rev_mix (주요 사업부 매출 구성 1줄 요약),',
    'moat_level ("넓음" 또는 "보통" 또는 "좁음"),',
    'moat_tags (경제적 해자 핵심 키워드 2~3개, 쉼표 구분),',
    'swot_s (강점 1문장), swot_w (약점 1문장), swot_o (기회 1문장), swot_t (위협 1문장),',
    'pre_mortem (사전 부검: 어떤 사업·재무 신호가 오면 기존 가정을 재점검해야 하는지 1문장).',
    '', ctxLines
  ].join('\n');

  var res = callGeminiJson_(prompt, true);
  if (!res.ok) return res;
  try {
    var q = JSON.parse(res.text);
    var updatedAt = saveQualNote_(m, c, nm, q);
    q.updated_at = updatedAt;
    return { ok: true, qual: q };
  } catch (e) {
    return { ok: false, message: 'AI JSON 파싱 실패: 다시 시도해 주세요.' };
  }
}

/** v0.8.5: 종목 상세 숨김 아코디언 펼칠 때만 1종목 공시·뉴스·커뮤니티 이슈 AI 요약 */
function getCommunitySummary(market, code, name) {
  var m = String(market || 'KR').toUpperCase();
  var c = Lib.normCode(m, code);
  var nm = String(name || c);
  var ex = getStockExtras(m, c, nm);
  var newsTxt = (ex.news || []).map(function (n) { return '- [' + n.source + '] ' + n.title; }).join('\n');
  var filTxt = (ex.filings || []).map(function (f) { return '- [' + f.date + '] ' + f.title; }).join('\n');

  var key = String(props_().getProperty('GEMINI_API_KEY') || '').trim();
  if (!key) {
    return {
      ok: true,
      hasAI: false,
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
  var res = callGeminiJson_(prompt, false);
  return {
    ok: true,
    hasAI: res.ok,
    summary: res.ok ? res.text : res.message,
    communityLinks: ex.communityLinks
  };
}
