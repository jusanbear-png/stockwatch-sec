// v0.8.7 웹 앱(WebApp.gs + Dashboard.html + Code.gs + Fund.gs) 단위·저장·보안·원칙 시험
const fs = require('fs'), vm = require('vm'), assert = require('assert');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, '\n  ', e.stack || e); } };

class Sheet {
  constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; }
  ensure(r, c) { while (this.data.length < r) this.data.push([]); for (const row of this.data) while (row.length < c) row.push(''); }
  getRange(a, b, nr, nc) { return new Range(this, a, b, nr || 1, nc || 1); }
  getDataRange() { const w = Math.max(1, ...this.data.map(r => r.length)); return new Range(this, 1, 1, Math.max(1, this.data.length), w); }
  getLastRow() { for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(v => v !== '')) return i + 1; return 0; }
  getLastColumn() { return Math.max(1, ...this.data.map(r => r.length)); }
  getMaxRows() { return this.maxRows; }
  insertRowsBefore(r, n) { this.ensure(r, 1); const w = this.getLastColumn(); this.data.splice(r - 1, 0, ...Array.from({ length: n }, () => Array(w).fill(''))); }
  setFrozenRows() {} setName(n) { this.name = n; }
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  setValues(v) { if (v.length !== this.nr || v.some(r => r.length !== this.nc)) throw new Error('데이터 크기 불일치: 범위 ' + this.nr + 'x' + this.nc + ', 값 ' + v.length + 'x' + (v[0] || []).length); this.sh.ensure(this.r + v.length - 1, this.c + v[0].length - 1); v.forEach((row, i) => row.forEach((x, j) => { this.sh.data[this.r - 1 + i][this.c - 1 + j] = x; })); return this; }
  setValue(x) { return this.setValues([[x]]); }
  getValue() { return this.getValues()[0][0]; }
  getValues() { this.sh.ensure(this.r + this.nr - 1, this.c + this.nc - 1); return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this.sh.data[this.r - 1 + i][this.c - 1 + j])); }
  getFormulas() { return this.getValues().map(r => r.map(x => (typeof x === 'string' && x.charAt(0) === '=') ? x : '')); }
  setFormulas(v) { return this.setValues(v); }
  clearContent() { return this; } setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation() { return this; } setNote() { return this; }
}
class SS {
  constructor() { this.sheets = []; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; } deleteSheet() {} getId() { return 'MAIN'; }
}

const main = new SS();
const props = {
  DART_KEY: 'SECRET_DART_999',
  DATA_GO_KR_KEY: 'SECRET_PORTAL_888',
  GEMINI_API_KEY: 'SECRET_GEMINI_777',
  US_FRESHNESS: '0일 전 계산(정상)'
};
const cacheStore = {};
let lastHtmlOut = null;
let lastGeminiHeaders = null;
let lastGeminiBody = null;
let lastGeminiUrl = '';

const fakeFetch = (url, opts) => {
  if (/generativelanguage\.googleapis\.com/.test(url)) {
    lastGeminiUrl = url;
    lastGeminiHeaders = opts && opts.headers ? opts.headers : {};
    lastGeminiBody = opts && opts.payload ? JSON.parse(opts.payload) : null;
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                summary_line: '넓은 해자·현금흐름 강점이 돋보이나 메모리 업황 사이클을 점검해야 해요.',
                rev_mix: '반도체·DX·디스플레이 다각화',
                moat_level: '넓음',
                moat_tags: '규모의 경제, 공정 기술력',
                swot_s: '메모리 점유율·현금흐름 우수',
                swot_w: '업황 사이클 변동성',
                swot_o: 'AI 서버 HBM 수요 확대',
                swot_t: '경쟁사 추격·환율 변동',
                pre_mortem: '수율 저하 및 단가 하락 동시 발생'
              })
            }]
          },
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: 'https://example.com/report-1', title: '최신 분기 실적 요약' } }
            ]
          }
        }]
      })
    };
  }
  if (/query1\.finance\.yahoo\.com/.test(url)) {
    const N = 220;
    const baseTs = Math.floor(new Date('2026-01-01T00:00:00Z').getTime() / 1000);
    const ts = Array.from({ length: N }, (_, i) => baseTs + i * 86400);
    const closes = Array.from({ length: N }, (_, i) => 100 + i * 0.2 + Math.sin(i / 6) * 2);
    const highs = closes.map(c => c + 1.5);
    const lows = closes.map(c => c - 1.5);
    const vols = Array.from({ length: N - 1 }, () => 1000).concat([2000]);
    const lastC = closes[N - 1];
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        chart: {
          result: [{
            timestamp: ts,
            meta: { regularMarketPrice: lastC, fiftyTwoWeekHigh: Math.max(...highs), fiftyTwoWeekLow: Math.min(...lows) },
            indicators: { quote: [{ close: closes, high: highs, low: lows, volume: vols }] }
          }]
        }
      })
    };
  }
  if (/news\.google\.com\/rss/.test(url)) return { getResponseCode: () => 200, getContentText: () => '<rss><channel></channel></rss>' };
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ status: '000', list: [{ rcept_dt: '20261115', report_nm: '분기보고서', rcept_no: '202611150001' }] }) };
};

const ctx = {
  Date, console, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
  SpreadsheetApp: {
    getActiveSpreadsheet: () => main, openById: () => main, flush() {},
    create: () => { const h = new SS(); h.insertSheet('Sheet1'); return h; },
    newDataValidation: () => ({ requireValueInList() { return this; }, setAllowInvalid() { return this; }, build() { return {}; } }),
    getUi: () => ({ alert() {}, createMenu() { return this; }, addItem() { return this; }, addSeparator() { return this; }, addToUi() {} })
  },
  HtmlService: {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createHtmlOutputFromFile: (f) => {
      lastHtmlOut = { file: f, title: '', xframe: '', meta: {} };
      return {
        setTitle(x) { lastHtmlOut.title = x; return this; },
        addMetaTag(k, v) { lastHtmlOut.meta[k] = v; return this; },
        setXFrameOptionsMode(x) { lastHtmlOut.xframe = x; return this; }
      };
    }
  },
  CacheService: {
    getScriptCache: () => ({
      get: k => cacheStore[k] || null,
      put: (k, v) => { cacheStore[k] = v; },
      remove: k => { delete cacheStore[k]; }
    })
  },
  Utilities: { formatDate: (d, tz, fmt) => fmt === 'yyyy-MM-dd HH:mm' ? '2026-12-02 07:00' : '2026-12-02', sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail() {} },
  UrlFetchApp: { fetch: fakeFetch, fetchAll: (reqs) => reqs.map(r => fakeFetch(r.url, r)) },
  XmlService: {
    parse: () => ({
      getRootElement: () => ({
        getChild: () => ({
          getChildren: () => ([
            {
              getChildText: (k) => ({ title: 'NVIDIA CEO 최신 AI 칩 발표 - TechNews', link: 'https://example.com/nvda-1', pubDate: 'Mon, 01 Dec 2026 09:00:00 GMT' }[k] || ''),
              getChild: () => ({ getText: () => 'TechNews' })
            }
          ])
        })
      })
    })
  },
  ScriptApp: {
    WeekDay: { MONDAY: 'MONDAY' }, getProjectTriggers: () => [], deleteTrigger() {},
    newTrigger: () => ({ timeBased() { return this; }, onWeekDay() { return this; }, atHour() { return this; }, nearMinute() { return this; }, everyDays() { return this; }, after() { return this; }, inTimezone() { return this; }, create() {} })
  }
};

vm.createContext(ctx);
vm.runInContext(
  fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/Fund.gs', 'utf8') + '\n' +
  fs.readFileSync(__dirname + '/../src/WebApp.gs', 'utf8'),
  ctx
);

vm.runInContext('setup()', ctx);
const dq = main.insertSheet('dash_quotes');
dq.getRange(1, 1, 3, 9).setValues([
  ['key', 'name', 'price', 'high52', 'low52', 'changepct', 'closeyest', 'tradetime', 'symbol'],
  ['KR:005930', '예시전자', 80000, 90000, 60000, 1.5, 78800, '2026-12-01 15:00', 'KRX:005930'],
  ['MKT:USDKRW', '원/달러 환율', 1380, '', '', -0.2, 1383, '2026-12-01 15:00', 'CURRENCY:USDKRW']
]);
main.getSheetByName('holdings').getRange(2, 1, 2, 14).setValues([
  ['KR', 'KRX', '005930', '예시전자', '2026-11-01', 75000, 10, 68000, '가치형', 'open', '', '', '손절: ATR22(4,000)', '반도체 사이클 회복'],
  ['US', 'NASDAQ', 'GOOG', '알파벳C', '2026-11-01', 300, 5, 250, '가치형', 'open', '', '', '기존 보유분', '검색·클라우드']
]);
main.getSheetByName('alerts_log').getRange(2, 1, 1, 6).setValues([
  [new Date('2026-12-01T07:26:00Z'), 'KR', 5930, 'STOP_RAISED', '[손절가 상향] 삼성전자', '']
]);
main.getSheetByName('universe').getRange(2, 1, 1, 12).setValues([
  ['KR', '005930', '예시전자', '00126380', 'KOSPI', 300e12, 300e12, 1, '', '', 'Y', '2026-11-26']
]);
main.getSheetByName('scores').getRange(2, 1, 1, 61).setValues([[
  'KR', '005930', '예시전자', '26', '일반', '순위', 8.8, 1.0, '1/10', 2, 1.8, 1.5, 1.8, 1.7, '9/10',
  1, 1, 1, 'N/A', 1, 1, 1, 1, 1, 1, '', '', '', '',
  0.15, 10.0, 1.2, 0.1, 0.2, 'N/A', 0.45, 200e12, 30e12, 'CFS', '2026 3분기보고서', '2026-11-26', 10, 'v0.7.6', '',
  7.8, 8.8, 'Q2', 1, 1, 1, 'N/A', 0.9, 0.6, 1, 0.8, 0.9, 0.8, '', '', '', ''
]]);

t('doGet: Dashboard.html·버전 제목·모바일 viewport 메타 태그 반환', () => {
  vm.runInContext('doGet()', ctx);
  assert.strictEqual(lastHtmlOut.file, 'Dashboard');
  assert.ok(/0\.8\.9/.test(lastHtmlOut.title), lastHtmlOut.title);
  assert.ok(/width=device-width/.test(lastHtmlOut.meta.viewport || ''), '모바일 viewport 필수');
});

t('GICS 11개 섹터 통일·알림 날짜 포맷·6자리 코드 정규화·API 키 미노출', () => {
  const fast = vm.runInContext('getFastData()', ctx);
  assert.ok(!/SECRET_DART_999|SECRET_PORTAL_888|SECRET_GEMINI_777/.test(JSON.stringify(fast)));
  assert.strictEqual(fast.holdings[0].major, '정보기술(IT)');
  assert.strictEqual(fast.holdings[1].major, '커뮤니케이션 서비스', '알파벳C는 커뮤니케이션 서비스로 분리');
  assert.strictEqual(fast.alerts[0].code, '005930', '6자리 코드 정규화');
  assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(fast.alerts[0].ts), '알림 날짜 짧은 포맷: ' + fast.alerts[0].ts);
});

t('보유 수정(손절가·note 보호) 및 보유 삭제(closeHoldingRow 이력 보존)', () => {
  vm.runInContext("updateHoldingRow('KR', '005930', 15, 76000, '추세형', '추세 전환')", ctx);
  const d1 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d1.holdings[0].method, '추세형');
  assert.strictEqual(d1.holdings[0].stop_price, 68000);
  assert.strictEqual(d1.holdings[0].note, '손절: ATR22(4,000)');

  const cl = vm.runInContext("closeHoldingRow('US', 'GOOG')", ctx);
  assert.strictEqual(cl.ok, true);
  const d2 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d2.holdings.length, 1, '삭제(매도 마감) 후 보유 목록에서 제외');
});

t('관심 종목 담기·이유 수정·해제 및 원화 정수 저장', () => {
  vm.runInContext('saveCashAndGuards({ cashKrw: 6000000.0002, maxPosKrw: 20000000, maxHoldings: 10, maxHitPct: 3 })', ctx);
  const d1 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(Number(d1.settings.CASH_KRW), 6000000);
  const wAdd = vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '이유1')", ctx);
  assert.strictEqual(wAdd.watched, true);
  vm.runInContext("updateWatchReason('KR', '005930', '이유2')", ctx);
  assert.strictEqual(vm.runInContext('getFastData()', ctx).watchlist[0].reason, '이유2');
  assert.strictEqual(vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '')", ctx).watched, false);
});

t('v0.8.7 2단 AI 정성 분석(fast LOW / deep HIGH + google_search · x-goog-api-key · 키 미노출)', () => {
  const aiFast = vm.runInContext("generateQualAI('KR', '005930', '예시전자', 'fast')", ctx);
  assert.strictEqual(aiFast.ok, true);
  assert.strictEqual(aiFast.qual.mode, 'fast');
  assert.strictEqual(lastGeminiHeaders['x-goog-api-key'], 'SECRET_GEMINI_777', '공식 x-goog-api-key 헤더 사용');
  assert.ok(/gemini-3\.5-flash-lite/.test(lastGeminiUrl), 'G1 빠른 정성 분석은 Flash-Lite 우선 호출: ' + lastGeminiUrl);
  assert.strictEqual(lastGeminiBody.generationConfig.temperature, 0.3, 'G1 Flash-Lite는 temperature 0.3 사용');

  // v0.8.9a: 무료 등급은 검색 연결 미지원 → 기본은 검색 없이, 스크립트 속성 GEMINI_SEARCH=TRUE일 때만 검색 시도(기대값 변경 사유: CHANGELOG)
  const aiDeep0 = vm.runInContext("generateQualAI('KR', '005930', '예시전자', 'deep')", ctx);
  assert.strictEqual(aiDeep0.ok, true);
  assert.strictEqual(lastGeminiBody.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.ok(!lastGeminiBody.tools, '무료 등급 기본값: 검색 도구 안 붙임');
  assert.strictEqual(aiDeep0.qual.usedSearch, false);
  props.GEMINI_SEARCH = 'TRUE';
  const aiDeep = vm.runInContext("generateQualAI('KR', '005930', '예시전자', 'deep')", ctx);
  delete props.GEMINI_SEARCH;
  assert.strictEqual(aiDeep.ok, true);
  assert.strictEqual(aiDeep.qual.mode, 'deep');
  assert.strictEqual(lastGeminiBody.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.ok(Array.isArray(lastGeminiBody.tools) && lastGeminiBody.tools[0].google_search, 'GEMINI_SEARCH=TRUE면 Google Search grounding');
  assert.strictEqual(typeof aiDeep.qual.elapsedSec, 'number'); assert.strictEqual(aiDeep.qual.fellBack, false);
  assert.ok(aiDeep.qual.summary_line && aiDeep.qual.sources && aiDeep.qual.sources.length >= 1);
  assert.ok(!/SECRET_GEMINI_777/.test(JSON.stringify(aiDeep)));

  const comm = vm.runInContext("getCommunitySummary('US', 'NVDA', 'NVIDIA CORP')", ctx);
  assert.strictEqual(comm.ok, true);
  assert.ok(comm.summary && comm.communityLinks.length >= 1);
});

t('v0.8.7 종목 상세 B10 기술적 분석(getStockTechnical: 이평·볼린저·RSI·MACD·변동성·예상 손절선·차트)', () => {
  const tech = vm.runInContext("getStockTechnical('KR', '005930')", ctx);
  assert.strictEqual(tech.ok, true);
  assert.ok(tech.oneLine && tech.align52060 && tech.align150200 === 'PASS', '이평선 배열·150>200 PASS');
  assert.ok(typeof tech.rsi14 === 'number' && typeof tech.willR14 === 'number' && typeof tech.macd === 'number');
  assert.ok(typeof tech.bbPctB === 'number' && typeof tech.atr22 === 'number' && typeof tech.estStop === 'number');
  assert.ok(typeof tech.vol20 === 'number' && typeof tech.vol60 === 'number' && typeof tech.volRatio2060 === 'number');
  assert.strictEqual(tech.chart.closes.length, 120, '최근 6개월(120거래일) 차트 시리즈');
  assert.ok(tech.estStop < tech.price, '예상 손절선은 현재가 미만');
});

t('v0.8.7 시장 탭: 한·미 섹터 ETF 자금 흐름 + 지수 200일선 이격(benchUS/KR) + 52주 신고가 근접 + AI 브리핑', () => {
  const flow = vm.runInContext('getSectorFlow()', ctx);
  assert.strictEqual(flow.ok, true);
  assert.strictEqual(flow.us.length, 11, '미국 GICS 11개 섹터 ETF');
  assert.strictEqual(flow.kr.length, 10, '한국 대표 섹터 ETF 10종');
  assert.strictEqual(flow.us[0].volRatio, 2, '20일 평균 대비 거래량 배수 계산');
  assert.strictEqual(typeof flow.benchUS.gap200Pct, 'number', 'S&P 500 200일선 이격률');
  assert.strictEqual(typeof flow.benchKR.gap200Pct, 'number', 'KODEX 200 200일선 이격률');
  assert.strictEqual(flow.us[0].nearHigh52, true, '52주 신고가 근접 판정');
  const br = vm.runInContext('getMarketBriefingAI()', ctx);
  assert.strictEqual(br.ok, true);
  assert.ok(!/SECRET_GEMINI_777/.test(JSON.stringify(br)));
});

t('refreshSingleStock: 실시간 주가 기준 PER·PBR 계산', () => {
  ctx.readQuotes_ = () => ({ 'KR:005930': { price: 90000, high52: 95000, marketcap: 360e12, tradetime: new Date('2026-12-01T06:00:00Z') } });
  const r = vm.runInContext("refreshSingleStock('KR', '005930')", ctx);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.per_live, 12);
});

t('Dashboard.html v0.8.7 원칙·기능 검증(프라이버시·티커바·프리셋·3단 한줄요약·2단AI·B10차트·금지문구없음)', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/btn-privacy/.test(html) && /hideAmt:\s*true/.test(html), '기본 금액 숨김 토글');
  assert.ok(!/home-mkt-strip/.test(html) && /mkt-temp-bar/.test(html), 'v0.8.9b A: 홈 티커바 삭제 + 시장 온도 카드 유지');
  const guideHtml = (html.match(/<section id="page-guide"[\s\S]*?<\/section>/) || [''])[0];
  assert.ok(guideHtml.includes('1. 이 프로그램이 하는 일과 하지 않는 일') && guideHtml.includes('4. 언제 무엇이 일어나나'), 'v0.8.9b B: 안내 탭 본문');
  assert.ok(!/용어집/.test(guideHtml), 'v0.8.9b B: 안내 탭에 용어집 없음');
  assert.ok(!/bg-blue-50|bg-amber-50|bg-emerald-50|sm:grid-cols-4/.test(guideHtml), 'v0.8.9b B: 안내 탭 색 카드·4칸 격자 없음');
  assert.ok(/data-wprof="value"/.test(html) && /data-wprof="growth"/.test(html) && /data-wprof="garp"/.test(html) && /pick-custom-weights/.test(html), '6종 가중치 정렬+직접조절');
  assert.ok(/hp-sec-cmp-tbody/.test(html) && /DATA\.sectorStatsKR = sc\.sectorStatsKR/.test(html) && /qualAutoTimer/.test(html), '섹터 참고치 비교·sectorStats 수정·AI 자동실행');
  assert.ok(/detail-quant-summary/.test(html) && /btn-gen-qual-fast/.test(html) && /btn-gen-qual-deep/.test(html), '정량 1줄 요약 + 2단 AI 버튼');
  assert.ok(/toggle-tech/.test(html) && /getStockTechnical/.test(html) && /renderTechBox/.test(html), 'B10 접힘 아코디언 + 차트');
  assert.ok(/tip_3split/.test(html) && /tip_peak/.test(html) && /tip_near52/.test(html), 'A/B/D 배지 툴팁');
  assert.ok(!/하프 켈리|승률/.test(html), '금지 문구 포함됨');
  const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  new vm.Script(js, { filename: 'Dashboard.html' });
});

t('callGeminiJson_: gemini-3.8-flash 503 과부하 시 gemini-3.6-flash 자동 폴백', () => {
  const origFetch = ctx.UrlFetchApp.fetch;
  let calls = 0;
  ctx.UrlFetchApp.fetch = (url, opts) => {
    calls++;
    if (/gemini-3\.8-flash/.test(url)) {
      return { getResponseCode: () => 503, getContentText: () => JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } }) };
    }
    return origFetch(url, opts);
  };
  try {
    const r = vm.runInContext("callGeminiJson_('테스트', false, { deep: false })", ctx);
    assert.strictEqual(r.ok, true, '503 폴백 성공');
    assert.strictEqual(r.model, 'gemini-3.6-flash', '3.6-flash로 폴백');
    assert.ok(calls >= 2);
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
  }
});

t('v0.8.8: 외부 링크는 모두 safeUrl(https만) 통과', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  const raw = html.match(/href="' \+ (?!safeUrl\()[^ ]+/g) || [];
  assert.strictEqual(raw.length, 0, '검사 없이 넣는 href: ' + raw.join(' | '));
  const fnSrc = html.match(/function safeUrl\(u\) \{[^\n]+\}/)[0], escSrc = html.match(/function escHtml\(s\) \{[^\n]+\}/)[0];
  const f = new Function(escSrc + fnSrc + ' return safeUrl;')();
  assert.strictEqual(f('javascript:alert(1)'), '#'); assert.strictEqual(f('https://a.com/?q="x"'), 'https://a.com/?q=&quot;x&quot;'); assert.strictEqual(f('http://a.com'), '#');
});

t('v0.8.9: 관심 담기 — 새 행은 11칸·코드 앞자리 0 보존·해제/재등록 기록', () => {
  const sh = main.getSheetByName('watchlist');
  const r1 = vm.runInContext("toggleWatchlistItem('KR', '660', 'SK하이닉스', '', '')", ctx);
  assert.strictEqual(r1.ok, true); assert.strictEqual(r1.watched, true);
  const row = sh.data.find(r => r[2] === '000660');
  assert.ok(row, '코드 6자리 보존: ' + JSON.stringify(sh.data));
  assert.strictEqual(row.length >= 11, true);
  assert.strictEqual(row[0], 'KR'); assert.strictEqual(row[1], 'KRX'); assert.strictEqual(row[6], 'active');
  const r2 = vm.runInContext("toggleWatchlistItem('KR', '000660', 'SK하이닉스', '', '')", ctx);
  assert.strictEqual(r2.watched, false);
  assert.strictEqual(row[6], 'removed'); assert.strictEqual(row[7], '2026-12-02', '해제일 기록'); assert.ok(row[8], '해제 사유 기록');
  const r3 = vm.runInContext("toggleWatchlistItem('KR', '000660', 'SK하이닉스', '', '')", ctx);
  assert.strictEqual(r3.watched, true); assert.strictEqual(row[6], 'active'); assert.strictEqual(row[7], '', '재등록 시 해제일 지움');
  assert.strictEqual(sh.data.filter(r => r[2] === '000660').length, 1, '중복 행 없음');
});

t('v0.8.9: 관심 담기 — 미국 거래소는 universe_us에서 찾고, 없으면 비움(NASDAQ 고정 금지)', () => {
  const uu = main.insertSheet('universe_us');
  uu.getRange(1, 1, 2, 5).setValues([['market', 'code', 'name', 'cik', 'exchange'], ['US', 'XOM', 'EXXON MOBIL', '34088', 'NYSE']]);
  vm.runInContext("toggleWatchlistItem('US', 'XOM', 'Exxon', '', '')", ctx);
  vm.runInContext("toggleWatchlistItem('US', 'ZZZZ', '미등록', '', '')", ctx);
  const sh = main.getSheetByName('watchlist');
  assert.strictEqual(sh.data.find(r => r[2] === 'XOM')[1], 'NYSE');
  assert.strictEqual(sh.data.find(r => r[2] === 'ZZZZ')[1], '', '모르면 비워서 GOOGLEFINANCE가 티커로 찾게');
  assert.strictEqual(vm.runInContext("Lib.gfSymbol('US', '', 'ZZZZ')", ctx), 'ZZZZ');
});

t('v0.8.9: qual 13번째 칸 source — AI 저장 표시·직접 작성 보호·예전 12칸 시트 보강', () => {
  const q = main.getSheetByName('qual');
  q.data[0] = q.data[0].slice(0, 12);   // 예전 12칸 머리글 흉내
  const a = vm.runInContext("generateQualAI('KR', '000660', 'SK하이닉스', 'fast')", ctx);
  assert.strictEqual(a.ok, true); assert.strictEqual(a.qual.saved, true);
  assert.strictEqual(q.data[0][12], 'source', '머리글 자동 보강'); assert.deepStrictEqual(q.data[0].slice(0, 12).join(), vm.runInContext('APP.SHEETS.qual.slice(0,12).join()', ctx), '기존 12칸 위치 불변');
  const row = q.data.find(r => r[1] === '000660');
  assert.strictEqual(row[12], 'ai_fast');
  row[12] = 'manual'; row[4] = '내가 쓴 매출 구성';
  const b = vm.runInContext("generateQualAI('KR', '000660', 'SK하이닉스', 'deep')", ctx);
  assert.strictEqual(b.ok, true); assert.strictEqual(b.qual.saved, false, '직접 작성은 덮어쓰지 않음');
  assert.strictEqual(row[4], '내가 쓴 매출 구성'); assert.strictEqual(row[12], 'manual');
  const fast = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(fast.quals['KR:000660'].source, 'manual');
});

t('v0.8.9: 분기 수집 시작은 화면(getUi) 없이 동작', () => {
  const origUi = ctx.SpreadsheetApp.getUi;
  ctx.SpreadsheetApp.getUi = () => { throw new Error('트리거에서는 getUi를 쓸 수 없어요'); };
  try {
    vm.runInContext('startFundKR_(true)', ctx);
    const st = vm.runInContext('fundState_()', ctx);
    assert.strictEqual(st.stage, 'universe'); assert.strictEqual(st.auto, true);
  } finally { ctx.SpreadsheetApp.getUi = origUi; }
});

t('v0.8.9a: AI 호출 기록 — 성공 OK·실패 AI_FAIL(주간 보고 실패 수에 안 섞임)', () => {
  const rl = () => main.getSheetByName('run_log').data.filter(r => /^gemini_/.test(String(r[1])));
  assert.ok(rl().some(r => r[1] === 'gemini_qual_fast' && r[2] === 'OK'), JSON.stringify(rl().slice(-3)));
  const origFetch = ctx.UrlFetchApp.fetch;
  ctx.UrlFetchApp.fetch = (url, opts) => /generativelanguage/.test(url) ? { getResponseCode: () => 429, getContentText: () => '{"error":{"message":"quota"}}' } : origFetch(url, opts);
  try {
    const r = vm.runInContext("callGeminiJson_('x', false, { deep: true, label: 't' })", ctx);
    assert.strictEqual(r.ok, false);
  } finally { ctx.UrlFetchApp.fetch = origFetch; Object.keys(props).forEach(k => { if (/^GEMINI_USE_/.test(k)) delete props[k]; }); }
  assert.ok(rl().some(r => r[1] === 'gemini_t' && r[2] === 'AI_FAIL'));
  assert.ok(!rl().some(r => /SECRET_GEMINI_777/.test(String(r[3]))), '기록에 키 없음');
  const sum = vm.runInContext("Lib.summarizeRunLog(readTable_('run_log'), '2000-01-01')", ctx);
  assert.strictEqual(sum.total.ERROR, 0, 'AI 실패는 ERROR로 세지 않음');
});

t('v0.8.9a: 심층 모드 대체 순서 3단(3.8 → 3.6 → Flash-Lite), 같은 모델 중복 시도 없음', () => {
  const origFetch = ctx.UrlFetchApp.fetch; const seen = [];
  ctx.UrlFetchApp.fetch = (url, opts) => { if (/generativelanguage/.test(url)) { seen.push(url.match(/models\/([^:]+)/)[1]); if (!/lite/.test(url)) return { getResponseCode: () => 503, getContentText: () => '{}' }; } return origFetch(url, opts); };
  try {
    const r = vm.runInContext("callGeminiJson_('x', true, { deep: true })", ctx);
    assert.strictEqual(r.ok, true); assert.strictEqual(r.fellBack, true);
    assert.deepStrictEqual(seen, ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']);
  } finally { ctx.UrlFetchApp.fetch = origFetch; }
});

t('v0.8.9a: AI 분석 진행 상태는 종목별(qualBusy)·다른 종목 열면 버튼 원상복구', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/qualBusy: \{\}/.test(html) && /function syncQualUI\(\)/.test(html), '종목별 진행 상태');
  const rd = html.slice(html.indexOf('const existingQual'), html.indexOf('const existingQual') + 400);
  assert.ok(/syncQualUI\(\)/.test(rd) && /!state\.qualBusy\[state\.detailKey\]/.test(rd), '상세를 그릴 때 버튼 동기화·진행 중이면 자동 분석 안 함');
  assert.ok(!/검색\+고급사고|검색\+사고/.test(html), '무료 등급에서 사실과 다른 "검색" 표기 없음');
});
t('v0.8.9b C·J: 모든 data-tip 키가 TIPS에 존재하고 t_* 기술적 툴팁에 면책 문구 포함', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const tipsBlock = js.match(/const TIPS = \{([\s\S]*?)\n    \};/)[1];
  const tipKeys = new Set();
  const reKey = /^\s*([a-zA-Z0-9_]+)\s*:/gm;
  let m;
  while ((m = reKey.exec(tipsBlock))) tipKeys.add(m[1]);
  const reDataTip = /data-tip="([a-zA-Z0-9_]+)"/g;
  const missing = [];
  while ((m = reDataTip.exec(html))) {
    if (!tipKeys.has(m[1])) missing.push(m[1]);
  }
  assert.deepStrictEqual(missing, [], 'TIPS 누락 키: ' + missing.join(', '));
  const tipsObj = vm.runInNewContext('(' + js.match(/const TIPS = (\{[\s\S]*?\n    \});/)[1] + ')');
  const tKeys = Object.keys(tipsObj).filter((k) => k.indexOf('t_') === 0);
  assert.ok(tKeys.length >= 15, 't_* 기술적 툴팁 15개 이상');
  tKeys.forEach((k) => {
    assert.ok(tipsObj[k].includes('매매 신호가 되지는 않아요'), k + '에 면책 문구 누락');
  });
  assert.ok(tipsObj.c_Q2.includes('1배 이하 1점') && !tipsObj.c_Q2.includes('2배 이하'), 'c_Q2 실제 계산 일치');
});

t('v0.8.9b J: 화면 문구에 통일 전 옛 용어가 남아 있지 않음', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  const forbidden = ['하락 여유', '변동폭 대비 여유', '손절가(보호)', '진입 신호', '이익의질', '사전 부검(R4)', '저평가 구간', '고평가 구간'];
  const found = forbidden.filter((w) => html.includes(w));
  assert.deepStrictEqual(found, [], '옛 용어 잔존: ' + found.join(', '));
});

t('v0.8.9b D: getFastData/getScoresData 날짜 변환(GMT 문자열 없음)', () => {
  const sc = main.getSheetByName('scores');
  sc.getRange(2, 41, 1, 1).setValue(new Date('2026-11-26T00:00:00+09:00'));
  const fast = vm.runInContext('getFastData()', ctx);
  const scores = vm.runInContext('getScoresData()', ctx);
  assert.ok(!/GMT/.test(JSON.stringify(fast)), 'getFastData에 GMT 문자열 없음');
  assert.ok(!/GMT/.test(JSON.stringify(scores)), 'getScoresData에 GMT 문자열 없음');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(scores.scoresKR[0].mcap_asof), 'mcap_asof yyyy-MM-dd: ' + scores.scoresKR[0].mcap_asof);
});

t('v0.8.9b E: getMarketBriefingAI 시장별(US/KR) 분리·캐시 적중 시 Gemini 미호출·Flash-Lite 우선', () => {
  Object.keys(cacheStore).forEach((k) => { if (k.indexOf('brief_') === 0) delete cacheStore[k]; });
  const origFetch = ctx.UrlFetchApp.fetch;
  let geminiCalls = 0;
  ctx.UrlFetchApp.fetch = (url, opts) => {
    if (/generativelanguage\.googleapis\.com/.test(url)) geminiCalls++;
    return origFetch(url, opts);
  };
  try {
    const bUS1 = vm.runInContext("getMarketBriefingAI('US')", ctx);
    assert.strictEqual(bUS1.ok, true);
    assert.strictEqual(bUS1.market, 'US');
    assert.strictEqual(bUS1.model, 'gemini-3.5-flash-lite', 'Flash-Lite 우선 사용');
    assert.strictEqual(geminiCalls, 1, '첫 US 호출 시 Gemini 1회 호출');

    const bUS2 = vm.runInContext("getMarketBriefingAI('US')", ctx);
    assert.strictEqual(bUS2.cached, true, '같은 시장 재호출 시 캐시 사용');
    assert.strictEqual(geminiCalls, 1, '캐시 적중 시 Gemini 추가 호출 0회');

    const bKR = vm.runInContext("getMarketBriefingAI('KR')", ctx);
    assert.strictEqual(bKR.ok, true);
    assert.strictEqual(bKR.market, 'KR');
    assert.strictEqual(bKR.cached, false, '다른 시장은 별도 캐시 키');
    assert.strictEqual(geminiCalls, 2, 'KR 첫 호출 시 Gemini 1회 추가 호출');
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
  }
});

t('v0.8.9b F: 기술적 분석 oneLine 모든 분기에 행동 조언 표현 없음 + 고정 문구', () => {
  const tech = vm.runInContext("getStockTechnical('KR', '005930')", ctx);
  assert.ok(tech.ok && tech.oneLine);
  const wSrc = fs.readFileSync(__dirname + '/../src/WebApp.gs', 'utf8');
  const oneLineBlock = wSrc.slice(wSrc.indexOf('var oneLine = '), wSrc.indexOf('var win = Math.min'));
  assert.ok(oneLineBlock.length > 100, 'oneLine 생성 블록 추출');
  const forbid = /매수하세요|매도하세요|진입하세요|확인하세요|신중|방어적|신호|지켜보는/;
  assert.ok(!forbid.test(oneLineBlock), 'oneLine 전체 분기에 금지 표현 없음');
  assert.ok(!forbid.test(tech.oneLine), '실행 결과 oneLine에 금지 표현 없음: ' + tech.oneLine);
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(html.includes('차트 지표만 봤어요. 가치는 평가하지 않았어요.'), '고정 문구 포함');
  assert.ok(html.includes('과거 대비 낮은 편') && html.includes('낮은 편(0~30%)'), 'mkBand 라벨 정정 반영');
  assert.ok(html.includes('섹터 흐름 AI 요약') && !html.includes('매수·매도가 몰리는지'), 'E 버튼·D 문구 반영');
});

t('v0.8.9b H: company_brief 저장 행 길이·manual 보호·AI 실패 업종명 대체·개인정보 미전송·금지어 없음', () => {
  const origFetch = ctx.UrlFetchApp.fetch;
  let sentPayloads = [];
  ctx.UrlFetchApp.fetch = (url, opts) => {
    if (/generativelanguage\.googleapis\.com/.test(url)) {
      sentPayloads.push(String(opts && opts.payload || ''));
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          candidates: [{ content: { parts: [{ text: '메모리 반도체와 스마트폰·가전을 만들어 파는 회사예요.' }] } }]
        })
      };
    }
    return origFetch(url, opts);
  };
  try {
    const b1 = vm.runInContext("getCompanyBrief('KR', '005930', '예시전자')", ctx);
    assert.strictEqual(b1.ok, true);
    assert.strictEqual(b1.source, 'ai');
    assert.ok(!/유망|저평가|매수|매도|추천/.test(b1.brief), '평가·매매 표현 없음');
    const sh = main.getSheetByName('company_brief');
    const hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const row = sh.getRange(2, 1, 1, hdr.length).getValues()[0];
    assert.strictEqual(row.length, 6, '저장 행 길이 = 머리글 6칸');
    assert.strictEqual(row[1], '005930', '한국 6자리 코드 유지');

    const sentAll = sentPayloads.join('\n');
    assert.ok(!/76000|6000000|SECRET_GEMINI|me@example\.com/.test(sentAll), '보유 평단가·현금·키·이메일 미전송');

    const cntBefore = sentPayloads.length;
    const b2 = vm.runInContext("getCompanyBrief('KR', '005930', '예시전자')", ctx);
    assert.strictEqual(sentPayloads.length, cntBefore, '180일 이내 캐시 시트 재사용(AI 호출 0회)');
    assert.strictEqual(b2.brief, b1.brief);

    sh.getRange(2, 4, 1, 3).setValues([['사용자가 직접 적은 회사 설명이에요.', 'manual', '2020-01-01']]);
    const bMan = vm.runInContext("getCompanyBrief('KR', '005930', '예시전자')", ctx);
    assert.strictEqual(bMan.source, 'manual');
    assert.strictEqual(bMan.brief, '사용자가 직접 적은 회사 설명이에요.');
    assert.strictEqual(sentPayloads.length, cntBefore, 'manual 행은 AI 호출 없음');

    ctx.UrlFetchApp.fetch = (url, opts) => {
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        return { getResponseCode: () => 503, getContentText: () => JSON.stringify({ error: { message: 'overloaded' } }) };
      }
      return origFetch(url, opts);
    };
    const bFail = vm.runInContext("getCompanyBrief('US', 'AAPL', 'Apple')", ctx);
    assert.strictEqual(bFail.ok, true);
    assert.strictEqual(bFail.source, 'sector');
    assert.ok(bFail.brief && !/오류|실패|503|overloaded/.test(bFail.brief), 'AI 실패 시 오류 문구 대신 업종명 대체: ' + bFail.brief);
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
  }
});

t('v0.8.9b I: watchTrendGroup_ 5그룹 분류 및 ④ 미확인 시 ⚡ 승격 금지', () => {
  const gObs = vm.runInContext("watchTrendGroup_({near52:true,sma200Rising:true,sma150Above200:true,nearAth:true,volSurge:true}, true)", ctx);
  assert.strictEqual(gObs, 'obs');
  const gNoAth = vm.runInContext("watchTrendGroup_({near52:true,sma200Rising:true,sma150Above200:true,nearAth:null,volSurge:true}, true)", ctx);
  assert.strictEqual(gNoAth, 'up', '④ nearAth가 null이면 entryNow가 true여도 ⚡(obs)로 올리지 않음');
  const gUp = vm.runInContext("watchTrendGroup_({near52:true,sma200Rising:true,sma150Above200:true,nearAth:false,volSurge:false}, false)", ctx);
  assert.strictEqual(gUp, 'up');
  const gMid2 = vm.runInContext("watchTrendGroup_({near52:true,sma200Rising:true,sma150Above200:false,nearAth:null,volSurge:false}, false)", ctx);
  assert.strictEqual(gMid2, 'mid');
  const gMid1 = vm.runInContext("watchTrendGroup_({near52:false,sma200Rising:false,sma150Above200:true,nearAth:null,volSurge:false}, false)", ctx);
  assert.strictEqual(gMid1, 'mid');
  const gDown = vm.runInContext("watchTrendGroup_({near52:false,sma200Rising:false,sma150Above200:false,nearAth:false,volSurge:false}, false)", ctx);
  assert.strictEqual(gDown, 'down');
  const gWait = vm.runInContext("watchTrendGroup_({near52:true,sma200Rising:null,sma150Above200:true,nearAth:null,volSurge:null}, false)", ctx);
  assert.strictEqual(gWait, 'wait');
});

t('v0.8.9b I: getWatchTrends 시트 우선·야후 폴백+6시간 캐시·빈 관심종목·Dashboard 그룹/배지', () => {
  const wl = main.getSheetByName('watchlist');
  const rs = main.getSheetByName('rule_state');
  const origWlData = wl.data.map(r => r.slice());
  const origRsData = rs.data.map(r => r.slice());

  const origFetch = ctx.UrlFetchApp.fetch;
  const origFetchAll = ctx.UrlFetchApp.fetchAll;
  try {
    // 1) 빈 관심 종목
    wl.data = [origWlData[0].slice()];
    const emptyRes = vm.runInContext('getWatchTrends()', ctx);
    assert.strictEqual(emptyRes.ok, true);
    assert.strictEqual(Object.keys(emptyRes.items).length, 0, '관심 종목 0개면 빈 객체 반환');

    // 2) 시트 우선(KR:005930) + 야후 폴백(US:MSFT) + 해제 종목 제외(US:NVDA)
    // watchlist: ['market','exchange','code','name','added_date','reason','status','removed_date','removed_reason','ath_manual','ath_source']
    wl.data = [
      origWlData[0].slice(),
      ['KR', 'KRX', '005930', '예시전자', '2026-11-01', '실적 관찰', 'active', '', '', '', ''],
      ['US', 'NASDAQ', 'MSFT', 'Microsoft', '2026-11-02', '추세 관찰', 'active', '', '', '', ''],
      ['US', 'NASDAQ', 'NVDA', 'Nvidia', '2026-11-03', '해제됨', 'removed', '2026-11-10', '', '', '']
    ];
    // rule_state: ['key','state','entry_now','ever_alerted','off_count','last_entry_alert','stop_alert_date','last_eval','detail','stop_at_breach']
    rs.data = [
      origRsData[0].slice(),
      ['KR:005930', '진입', 'TRUE', 'TRUE', 0, '2026-12-01', '', '2026-12-01', JSON.stringify({ near52: true, sma200Rising: true, sma150Above200: true, nearAth: true, volSurge: true }), '']
    ];

    const n = 250;
    const tsArr = Array.from({ length: n }, (_, i) => 1700000000 + i * 86400);
    const closeArr = Array.from({ length: n }, (_, i) => 100 + i * 0.5);
    const volArr = Array.from({ length: n }, (_, i) => i === n - 1 ? 3000000 : 1000000);
    const yahooPayload = JSON.stringify({
      chart: { result: [{ timestamp: tsArr, meta: { fiftyTwoWeekHigh: 230 }, indicators: { quote: [{ close: closeArr, volume: volArr }] } }] }
    });

    const fetchedUrls = [];
    ctx.UrlFetchApp.fetch = (url) => {
      fetchedUrls.push(String(url));
      return { getResponseCode: () => 200, getContentText: () => yahooPayload };
    };
    ctx.UrlFetchApp.fetchAll = (reqs) => reqs.map((r) => {
      fetchedUrls.push(String(r.url));
      return { getResponseCode: () => 200, getContentText: () => yahooPayload };
    });

    const r1 = vm.runInContext('getWatchTrends()', ctx);
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.items['KR:005930'].src, 'sheet', 'rule_state.detail 있으면 시트 우선');
    assert.strictEqual(r1.items['KR:005930'].group, 'obs');
    assert.strictEqual(r1.items['US:MSFT'].src, 'yahoo', 'rule_state.detail 없으면 야후 폴백');
    assert.strictEqual(r1.items['US:MSFT'].group, 'up', 'ath_manual 없어 ④ null이므로 obs 아닌 up');
    assert.strictEqual(fetchedUrls.length, 1, '시트 종목은 야후 미호출, MSFT만 1회 호출');
    assert.ok(/MSFT/.test(fetchedUrls[0]));

    const r2 = vm.runInContext('getWatchTrends()', ctx);
    assert.strictEqual(fetchedUrls.length, 1, '6시간 캐시 재사용으로 두 번째 호출 시 야후 0회');
    assert.strictEqual(r2.items['US:MSFT'].group, 'up');

    const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
    assert.ok(html.includes('진입 조건 관측 ⚡') && html.includes('관찰 분류예요. 매수 신호가 아니에요.'), 'Dashboard.html 그룹명·관찰 안내 문구 존재');
    assert.ok(html.includes('loadWatchTrendsIfNeeded') && html.includes('trendBadgeHtml'), 'Dashboard.html 관심 흐름 비동기 로더·배지 존재');
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
    ctx.UrlFetchApp.fetchAll = origFetchAll;
    wl.data = origWlData;
    rs.data = origRsData;
  }
});


t('v0.8.9c: 보유 종목 ATR — 가격 이력 파일(prices_daily) 머리글 기준, 부족하면 야후로 보충', () => {
  const hist = new SS(); const hs = hist.insertSheet('prices_daily');
  const rows = [['date', 'market', 'code', 'close', 'volume', 'high', 'low', 'source']];
  for (let i = 0; i < 30; i++) rows.push(['2026-10-' + String(i + 1).padStart(2, '0'), 'KR', '005930', 80000, 1, 81000, 79000, 'T']);
  hs.getRange(1, 1, rows.length, 8).setValues(rows);
  const origOpen = ctx.SpreadsheetApp.openById; props.HISTORY_ID = 'HIST';
  ctx.SpreadsheetApp.openById = (id) => id === 'HIST' ? hist : main;
  Object.keys(cacheStore).forEach((k) => { if (k.indexOf('atr_map_') === 0) delete cacheStore[k]; });
  try {
    const m = vm.runInContext("computeHoldingAtrMap_(['KR:005930', 'US:GOOG'], 22)", ctx);
    assert.strictEqual(m['KR:005930'], 2000, '고가−저가 2000원 → ATR22 2000');
    assert.ok(m['US:GOOG'] > 0, '이력 없는 미국 종목은 야후 일봉으로 계산: ' + m['US:GOOG']);
  } finally { ctx.SpreadsheetApp.openById = origOpen; delete props.HISTORY_ID; }
});
t('v0.8.9c L: getThreeSplitCheck 매수일 없음·수익률 계산·한/미 점수 비교·금지표현 없음·시트 쓰기 0회', () => {
  const holdSh = main.getSheetByName('holdings');
  const origHoldData = holdSh.data.map(r => r.slice());
  const shHist = main.getSheetByName('scores_history') || main.insertSheet('scores_history');
  const origHistData = shHist.data.map(r => r.slice());
  const origFetch = ctx.UrlFetchApp.fetch;
  const origFetchAll = ctx.UrlFetchApp.fetchAll;
  const origSetValues = Range.prototype.setValues;

  let writeCount = 0;
  Range.prototype.setValues = function (v) { writeCount++; return origSetValues.call(this, v); };

  const makeChart = (prices) => {
    const startSec = Math.floor(new Date('2026-01-05T00:00:00Z').getTime() / 1000);
    const tsArr = prices.map((_, i) => startSec + i * 86400 * 10);
    return JSON.stringify({
      chart: { result: [{ timestamp: tsArr, indicators: { quote: [{ close: prices }] } }] }
    });
  };

  try {
    // 1) 매수일 없음 -> ①② N/A, 오류 없음, 야후 호출 0회, 시트 쓰기 0회
    const hdr = origHoldData[0].slice();
    const buyDateIdx = hdr.indexOf('buy_date');
    assert.ok(buyDateIdx >= 0, 'holdings에 buy_date 칸 존재');
    const rowNoDate = origHoldData[1].slice();
    rowNoDate[buyDateIdx] = '';
    holdSh.data = [hdr, rowNoDate];

    let yahooCalls = 0;
    ctx.UrlFetchApp.fetch = (u) => { yahooCalls++; return { getResponseCode: () => 200, getContentText: () => '{}' }; };
    ctx.UrlFetchApp.fetchAll = (reqs) => reqs.map((r) => { yahooCalls++; return { getResponseCode: () => 200, getContentText: () => '{}' }; });

    writeCount = 0;
    delete cacheStore['split3_v1_KR_005930'];
    const rNoDate = vm.runInContext("getThreeSplitCheck('KR', '005930')", ctx);
    assert.strictEqual(rNoDate.ok, true);
    assert.strictEqual(rNoDate.buyDateMissing, true);
    assert.strictEqual(rNoDate.marketBench.retPct, null, '매수일 없으면 ① 시장 N/A');
    assert.strictEqual(rNoDate.sectorBench.retPct, null, '매수일 없으면 ② 업황 N/A');
    assert.strictEqual(rNoDate.stockRet, null, '매수일 없으면 종목 수익률 N/A');
    assert.strictEqual(yahooCalls, 0, '매수일 없으면 야후 호출 0회');
    assert.strictEqual(writeCount, 0, '시트 쓰기 0회');

    // 2) 매수일 있음(KR 005930 + US GOOG): 수익률 계산 + 한국 점수 차이 + 미국 점수 이력 없음 + 6시간 캐시
    const krRow = origHoldData[1].slice();
    krRow[buyDateIdx] = '2026-01-05';
    const usRow = origHoldData[2] ? origHoldData[2].slice() : null;
    if (usRow) usRow[buyDateIdx] = '2026-01-05';
    holdSh.data = usRow ? [hdr, krRow, usRow] : [hdr, krRow];

    shHist.data = [
      ['snapshot_date', 'code', 'name', 'sector', 'type', 'status', 'total', 'total_known', 'total_max', 'na_filled', 'mcap_asof',
        's_P1', 's_P2', 's_Q1', 's_Q2', 's_G1', 's_G2', 's_V1', 's_V2', 's_S1', 's_S2', 's_F1', 's_F2', 's_F3', 's_F4'],
      ['2026-01-04', '005930', '예시전자', '21', '일반', '순위', 9.0, 9.0, 9.0, 0, '2026-01-04',
        1, 1, 1, 1, 1, 1, 1, 0.5, 0.5, 1, '', '', '', '']
    ];

    const fakeBySym = (url) => {
      yahooCalls++;
      if (/005930/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([100, 76]) }; // -24.0%
      if (/069500/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([100, 92]) }; // -8.0%
      if (/091160/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([100, 85]) }; // -15.0%
      if (/GOOG/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([200, 150]) }; // -25.0%
      if (/SPY/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([100, 95]) }; // -5.0%
      if (/XLC/.test(url)) return { getResponseCode: () => 200, getContentText: () => makeChart([100, 90]) }; // -10.0%
      return { getResponseCode: () => 200, getContentText: () => makeChart([100, 100]) };
    };
    ctx.UrlFetchApp.fetch = fakeBySym;
    ctx.UrlFetchApp.fetchAll = (reqs) => reqs.map((r) => fakeBySym(r.url));

    delete cacheStore['split3_v1_KR_005930'];
    delete cacheStore['split3_v1_US_GOOG'];
    yahooCalls = 0;
    writeCount = 0;

    const rKr = vm.runInContext("getThreeSplitCheck('KR', '005930')", ctx);
    assert.strictEqual(rKr.ok, true);
    assert.strictEqual(rKr.stockRet, -24.0, 'KR 종목 수익률 -24.0%');
    assert.strictEqual(rKr.marketBench.retPct, -8.0, 'KODEX 200 수익률 -8.0%');
    assert.strictEqual(rKr.sectorBench.retPct, -15.0, '섹터 ETF 수익률 -15.0%');
    assert.strictEqual(rKr.company.hasHistory, true, '한국 scores_history 매칭');
    assert.strictEqual(rKr.company.pastTotal, 9.0);
    assert.ok(rKr.company.diff !== null, '한국 점수 차이 계산됨');
    assert.ok(rKr.company.catDiffs.length > 0, '한국 분류별 점수 차이 포함');
    assert.strictEqual(writeCount, 0, 'KR 조회 시트 쓰기 0회');

    const callsAfterKr = yahooCalls;
    const rKr2 = vm.runInContext("getThreeSplitCheck('KR', '005930')", ctx);
    assert.strictEqual(yahooCalls, callsAfterKr, '6시간 캐시 적중으로 2회차 야후 호출 0회');
    assert.strictEqual(rKr2.stockRet, -24.0);

    const rUs = vm.runInContext("getThreeSplitCheck('US', 'GOOG')", ctx);
    assert.strictEqual(rUs.ok, true);
    assert.strictEqual(rUs.company.hasHistory, false);
    assert.strictEqual(rUs.company.note, '점수 이력 없음', '미국은 점수 이력 없음');
    assert.strictEqual(writeCount, 0, 'US 조회 시트 쓰기 0회');

    const forbid = /매도하세요|보유하세요|추가 매수|추천/;
    assert.ok(!forbid.test(JSON.stringify(rKr)), 'KR 반환값에 금지 표현 없음');
    assert.ok(!forbid.test(JSON.stringify(rUs)), 'US 반환값에 금지 표현 없음');

    const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
    assert.ok(html.includes('눌러서 점검 결과 보기'), 'tip_3split 툴팁 문구 포함');
    assert.ok(html.includes('data-open-split3') && html.includes('renderSplit3Panel'), '3분해 배지 클릭·패널 렌더링 코드 포함');
    assert.ok(html.includes('원인을 나눠 본 참고 자료예요. 매매 판단과 실행은 직접 해요.'), '하단 고정 문구 포함');
    const panelSlice = html.slice(html.indexOf('function renderSplit3Panel'), html.indexOf('function renderDetail'));
    assert.ok(!forbid.test(panelSlice), 'Dashboard 3분해 패널 문구에 금지 표현 없음');
  } finally {
    Range.prototype.setValues = origSetValues;
    ctx.UrlFetchApp.fetch = origFetch;
    ctx.UrlFetchApp.fetchAll = origFetchAll;
    holdSh.data = origHoldData;
    shHist.data = origHistData;
    delete cacheStore['split3_v1_KR_005930'];
    delete cacheStore['split3_v1_US_GOOG'];
  }
});

t('v0.8.9c G1~G7: 사용량 한도·429 소진·커뮤니티 6시간 캐시·근거번호·saveQualFromApp·시스템 프롬프트·살아있는 모델 확인', () => {
  const origFetch = ctx.UrlFetchApp.fetch;
  const origQualData = main.getSheetByName('qual').data.map(r => r.slice());
  try {
    // G6 시스템 프롬프트 + G4 근거 번호([1][2]) + G1 빠른 분석 Flash-Lite 우선
    let capBody = null, capUrl = '';
    ctx.UrlFetchApp.fetch = (url, opts) => {
      if (/v1beta\/models(\?|$)/.test(url)) {
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.6-flash' }, { name: 'models/gemini-3.5-flash-lite' }] }) };
      }
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        capUrl = String(url);
        capBody = opts && opts.payload ? JSON.parse(opts.payload) : null;
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ summary_line: '요약[1]', rev_mix: '반도체[1]', moat_level: '보통', moat_tags: '규모', swot_s: '강점[1]', swot_w: '약점[2]', swot_o: '기회', swot_t: '위협', pre_mortem: '마진' }) }] } }] }) };
      }
      return origFetch(url, opts);
    };
    delete cacheStore['gemini_alive_models_v1'];
    const rFast = vm.runInContext("generateQualAI('KR', '005930', '예시전자', 'fast')", ctx);
    assert.strictEqual(rFast.ok, true);
    assert.strictEqual(rFast.qual.model, 'gemini-3.5-flash-lite', 'G1 빠른 분석 Flash-Lite 우선');
    assert.ok(capBody && capBody.systemInstruction && /매수·매도 추천/.test(capBody.systemInstruction.parts[0].text), 'G6 공통 시스템 프롬프트 포함');
    assert.ok(/\[1\]/.test(capBody.contents[0].parts[0].text) && /\[2\]/.test(capBody.contents[0].parts[0].text), 'G4 근거 목록 [1][2] 번호 포함');

    // G2 사용량 증가 및 429 소진 시 다음 모델 건너뛰기
    const usedLite = vm.runInContext("geminiUseCount_('gemini-3.5-flash-lite')", ctx);
    assert.ok(usedLite >= 1, 'G2 사용량 카운트 증가');
    const seen429 = [];
    ctx.UrlFetchApp.fetch = (url) => {
      if (/v1beta\/models(\?|$)/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.6-flash' }, { name: 'models/gemini-3.5-flash-lite' }] }) };
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        const m = String(url).match(/models\/([^:]+):/);
        if (m) seen429.push(m[1]);
        if (m && m[1] === 'gemini-3.8-flash') return { getResponseCode: () => 429, getContentText: () => JSON.stringify({ error: { message: 'quota exceeded' } }) };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
      }
      return origFetch(url);
    };
    const r429a = vm.runInContext("callGeminiJson_('테스트', false, { deep: true, label: 'g2_test' })", ctx);
    assert.strictEqual(r429a.model, 'gemini-3.6-flash', '429 시 다음 모델(3.6)로 폴백');
    seen429.length = 0;
    const r429b = vm.runInContext("callGeminiJson_('테스트2', false, { deep: true, label: 'g2_test2' })", ctx);
    assert.strictEqual(r429b.model, 'gemini-3.6-flash', '429 소진 표시 후 3.8 건너뛰고 바로 3.6 호출');
    assert.ok(seen429.indexOf('gemini-3.8-flash') < 0, '소진된 3.8은 재호출하지 않음');
    delete props[vm.runInContext("geminiUseKey_('gemini-3.8-flash')", ctx)];

    // G7 살아 있는 모델 목록에 없는 모델 건너뛰기
    delete cacheStore['gemini_alive_models_v1'];
    const seenAlive = [];
    ctx.UrlFetchApp.fetch = (url) => {
      if (/v1beta\/models(\?|$)/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ models: [{ name: 'models/gemini-3.5-flash-lite' }] }) };
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        const m = String(url).match(/models\/([^:]+):/);
        if (m) seenAlive.push(m[1]);
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
      }
      return origFetch(url);
    };
    const rAlive = vm.runInContext("callGeminiJson_('테스트', false, { deep: true, label: 'g7_test' })", ctx);
    assert.strictEqual(rAlive.model, 'gemini-3.5-flash-lite', 'G7 목록에 있는 모델만 호출');
    assert.deepStrictEqual(seenAlive, ['gemini-3.5-flash-lite']);
    delete cacheStore['gemini_alive_models_v1'];
    // Claude: 목록에 이번 순서의 모델이 하나도 없으면 거르지 않고 그대로 시도(fail-open)
    ctx.UrlFetchApp.fetch = (url) => {
      if (/v1beta\/models(\?|$)/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ models: [{ name: 'models/other-model' }] }) };
      if (/generativelanguage\.googleapis\.com/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
      return origFetch(url);
    };
    const rOpen = vm.runInContext("callGeminiJson_('테스트', false, { deep: true, label: 'g7_open' })", ctx);
    assert.strictEqual(rOpen.ok, true, '목록과 겹치는 모델이 없으면 필터 무시');
    delete cacheStore['gemini_alive_models_v1'];

    // G3 커뮤니티 요약 6시간 캐시 (2회차 AI 호출 0회)
    delete cacheStore['comm_v1_US_NVDA'];
    let commCalls = 0;
    ctx.UrlFetchApp.fetch = (url, opts) => {
      if (/v1beta\/models(\?|$)/.test(url)) return { getResponseCode: () => 200, getContentText: () => '{}' };
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        commCalls++;
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '- 요약 1\n- 요약 2' }] } }] }) };
      }
      return origFetch(url, opts);
    };
    const c1 = vm.runInContext("getCommunitySummary('US', 'NVDA', 'NVIDIA')", ctx);
    assert.strictEqual(c1.hasAI, true);
    assert.strictEqual(commCalls, 1);
    const c2 = vm.runInContext("getCommunitySummary('US', 'NVDA', 'NVIDIA')", ctx);
    assert.strictEqual(commCalls, 1, 'G3 6시간 캐시 재사용으로 2회차 AI 호출 0회');
    assert.strictEqual(c2.summary, c1.summary);

    // G5 saveQualFromApp: saveQualNote_(..., 'gemini_app') 호출 및 manual 보호
    const appJson = JSON.stringify({ rev_mix: '클라우드 60%', moat_level: '넓음', moat_tags: '전환비용', swot_s: '강점', swot_w: '약점', swot_o: '기회', swot_t: '위협', pre_mortem: '성장 둔화' });
    const svApp = vm.runInContext("saveQualFromApp('US', 'MSFT', 'Microsoft', " + JSON.stringify(appJson) + ")", ctx);
    assert.strictEqual(svApp.ok, true);
    assert.strictEqual(svApp.qual.saved, true);
    assert.strictEqual(svApp.qual.source, 'gemini_app', 'G5 source=gemini_app 저장');
    // gemini_app 저장 행은 보호 대상이라 자동 AI 분석(ai_fast)이 덮어쓰지 않음
    ctx.UrlFetchApp.fetch = origFetch;
    const aiOver = vm.runInContext("generateQualAI('US', 'MSFT', 'Microsoft', 'fast')", ctx);
    assert.strictEqual(aiOver.ok, true);
    assert.strictEqual(aiOver.qual.saved, false, 'G5 gemini_app 행은 자동 AI가 덮어쓰지 않음');
    assert.strictEqual(aiOver.qual.protectedSource, 'gemini_app');

    const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
    assert.ok(html.includes('btn-copy-qual-prompt') && html.includes('btn-save-qual-app') && html.includes('saveQualFromApp'), 'Dashboard.html G5 프롬프트 복사·JSON 붙여넣기 UI 존재');
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
    main.getSheetByName('qual').data = origQualData;
    delete cacheStore['gemini_alive_models_v1'];
    delete cacheStore['comm_v1_US_NVDA'];
  }
});

t('v0.8.9c G8: callGeminiJson_ 전송 payload에 보유 수량·평단가·현금·이메일·API키·시트 주소 미포함', () => {
  const origFetch = ctx.UrlFetchApp.fetch;
  const origEmail = props.SEC_EMAIL;
  const origUrl = props.SHEET_URL;
  props.SEC_EMAIL = 'private-user@example.org';
  props.SHEET_URL = 'https://docs.google.com/spreadsheets/d/FAKE_SHEET_ID_12345';
  const payloads = [];
  ctx.UrlFetchApp.fetch = (url, opts) => {
    if (/v1beta\/models(\?|$)/.test(url)) return { getResponseCode: () => 200, getContentText: () => '{}' };
    if (/generativelanguage\.googleapis\.com/.test(url)) {
      payloads.push(String(opts && opts.payload || ''));
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ summary_line: '요약', rev_mix: '사업', moat_level: '보통', moat_tags: '태그', swot_s: 's', swot_w: 'w', swot_o: 'o', swot_t: 't', pre_mortem: 'p' }) }] } }] }) };
    }
    return origFetch(url, opts);
  };
  try {
    delete cacheStore['comm_v1_KR_005930'];
    vm.runInContext("generateQualAI('KR', '005930', '예시전자', 'fast')", ctx);
    vm.runInContext("getCommunitySummary('KR', '005930', '예시전자')", ctx);
    assert.ok(payloads.length >= 2, 'payload 2건 이상 수집');
    const allSent = payloads.join('\n');
    const forbidden = [
      '76000', '6000000', 'SECRET_GEMINI_777', 'SECRET_DART_999', 'SECRET_PORTAL_888',
      'private-user@example.org', 'docs.google.com/spreadsheets', 'FAKE_SHEET_ID_12345'
    ];
    forbidden.forEach((tok) => {
      assert.ok(allSent.indexOf(tok) < 0, 'G8 민감 정보 전송 금지 위반: ' + tok);
    });
  } finally {
    ctx.UrlFetchApp.fetch = origFetch;
    if (origEmail === undefined) delete props.SEC_EMAIL; else props.SEC_EMAIL = origEmail;
    if (origUrl === undefined) delete props.SHEET_URL; else props.SHEET_URL = origUrl;
    delete cacheStore['comm_v1_KR_005930'];
  }
});


// ===== v0.8.9d 보유 종목 추가 · 매수일 · 매도 마감 기록 · 현재가 줄 자동 확장 =====
t('v0.8.9d 보유 추가: 검증(손절가 필수·미래 매수일·미국 거래소)', () => {
  const base = "{market:'KR', code:'35420', name:'네이버', exchange:'KRX', buyDate:'2026-11-20', qty:3, buyPrice:200000, stopPrice:180000, stopMethod:'추세형', buyReason:'검색 광고'}";
  let r = vm.runInContext("addHoldingRow(Object.assign(" + base + ", {stopPrice:''}))", ctx);
  assert.strictEqual(r.ok, false); assert.ok(/손절가/.test(r.message));
  r = vm.runInContext("addHoldingRow(Object.assign(" + base + ", {buyDate:'2099-01-01'}))", ctx);
  assert.strictEqual(r.ok, false); assert.ok(/매수일/.test(r.message));
  r = vm.runInContext("addHoldingRow(Object.assign(" + base + ", {buyDate:'2026-02-30'}))", ctx);
  assert.strictEqual(r.ok, false, '없는 날짜 거부');
  r = vm.runInContext("addHoldingRow({market:'US', code:'msft', name:'마이크로소프트', exchange:'', buyDate:'2026-11-20', qty:1, buyPrice:400, stopPrice:350, stopMethod:'가치형'})", ctx);
  assert.strictEqual(r.ok, false); assert.ok(/거래소/.test(r.message));
  r = vm.runInContext("addHoldingRow(Object.assign(" + base + ", {stopMethod:''}))", ctx);
  assert.strictEqual(r.ok, false); assert.ok(/유형/.test(r.message));
});

t('v0.8.9d 보유 추가: 머리글 순서로 한 줄 쓰기·코드 앞자리 0 보존·buy_date 화면 전달', () => {
  const hs = main.getSheetByName('holdings');
  const before = hs.getLastRow();
  const r = vm.runInContext("addHoldingRow({market:'KR', code:'35420', name:'네이버', exchange:'KRX', buyDate:'2026-11-20', qty:3, buyPrice:200000, stopPrice:180000, stopMethod:'추세형', buyReason:'검색 광고'})", ctx);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(hs.getLastRow(), before + 1);
  const head = hs.data[0];
  const row = hs.data[before];
  const v = (h) => row[head.indexOf(h)];
  assert.strictEqual(v('code'), '035420');
  assert.strictEqual(v('buy_date'), '2026-11-20');
  assert.strictEqual(v('stop_price'), 180000);
  assert.strictEqual(v('status'), 'open');
  assert.strictEqual(v('note'), '', '손절 자동 기록 칸은 비움');
  assert.strictEqual(v('buy_reason'), '검색 광고');
  const d = vm.runInContext('getFastData()', ctx);
  const nv = d.holdings.find((h) => h.key === 'KR:035420');
  assert.ok(nv, '새 보유가 화면 자료에 나옴');
  assert.strictEqual(nv.buy_date, '2026-11-20');
});

t('v0.8.9d 추가 매수 합치기: 수량 합산·평단 가중평균·손절가 그대로', () => {
  const hs = main.getSheetByName('holdings');
  const head = hs.data[0];
  const rowOf = () => hs.data.find((x) => x[head.indexOf('code')] === '035420' && x[head.indexOf('status')] === 'open');
  let r = vm.runInContext("addHoldingRow({market:'KR', code:'035420', name:'네이버', exchange:'KRX', buyDate:'2026-11-25', qty:1, buyPrice:240000, stopPrice:1, stopMethod:'추세형'})", ctx);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.exists, true, 'merge 없이는 합치지 않음');
  r = vm.runInContext("addHoldingRow({market:'KR', code:'035420', name:'네이버', exchange:'KRX', buyDate:'2026-11-25', qty:1, buyPrice:240000, stopPrice:1, stopMethod:'추세형', merge:true})", ctx);
  assert.strictEqual(r.merged, true);
  const row = rowOf();
  assert.strictEqual(row[head.indexOf('qty')], 4);
  assert.strictEqual(row[head.indexOf('buy_price')], 210000, '(3×200000+1×240000)/4');
  assert.strictEqual(row[head.indexOf('stop_price')], 180000, '손절가 보호');
  assert.strictEqual(row[head.indexOf('buy_date')], '2026-11-20', '매수일 그대로');
});

t('v0.8.9d 매수일 수정·잘못된 날짜 거부', () => {
  let r = vm.runInContext("updateHoldingRow('KR', '005930', 15, 76000, '추세형', '추세 전환', '2026-10-15')", ctx);
  assert.strictEqual(r.ok, true);
  const d = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d.holdings.find((h) => h.key === 'KR:005930').buy_date, '2026-10-15');
  assert.strictEqual(d.holdings.find((h) => h.key === 'KR:005930').stop_price, 68000, '손절가 보호');
  r = vm.runInContext("updateHoldingRow('KR', '005930', 15, 76000, '추세형', '추세 전환', '2099-12-31')", ctx);
  assert.strictEqual(r.ok, false);
});

t('v0.8.9d 매도 마감: sell_date·sell_price 기록(exit_date 버그 수정)', () => {
  const hs = main.getSheetByName('holdings');
  const head = hs.data[0];
  let r = vm.runInContext("closeHoldingRow('KR', '035420', '2026-11-30', -5)", ctx);
  assert.strictEqual(r.ok, false, '음수 매도가 거부');
  r = vm.runInContext("closeHoldingRow('KR', '035420', '2026-11-30', 230000)", ctx);
  assert.strictEqual(r.ok, true);
  const row = hs.data.find((x) => x[head.indexOf('code')] === '035420');
  assert.strictEqual(row[head.indexOf('status')], 'closed');
  assert.strictEqual(row[head.indexOf('sell_date')], '2026-11-30');
  assert.strictEqual(row[head.indexOf('sell_price')], 230000);
  const g = hs.data.find((x) => x[head.indexOf('code')] === 'GOOG');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(String(g[head.indexOf('sell_date')])), '매도일 비우면 오늘');
});

t('v0.8.9d 현재가 줄(dash_quotes): 보유 행이 늘면 MKT 줄 앞에 끼워 넣고 매도 마감 줄은 비움', () => {
  const dq = main.getSheetByName('dash_quotes');
  const saved = dq.data.map((r) => r.slice());
  const hdr = ['key', 'name', 'price', 'high52', 'low52', 'changepct', 'closeyest', 'tradetime', 'symbol'];
  const mirror = (r) => ['=IF(holdings!C' + r + '="","",holdings!A' + r + ')', '', '', '', '', '', '', '', ''];
  dq.data = [hdr, mirror(2), mirror(3), ['MKT:KOSPI', '코스피', '=GOOGLEFINANCE(I4,"price")', '', '', '', '', '', 'KRX:KOSPI']];
  const hs = main.getSheetByName('holdings');
  const last = hs.getLastRow();
  const res = vm.runInContext('ensureDashQuoteRows_(' + last + ')', ctx);
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const mk = dq.data.findIndex((r) => r[0] === 'MKT:KOSPI') + 1;
  assert.strictEqual(mk, last + 6, 'MKT 줄이 보유 마지막 줄+5 다음으로 밀림');
  assert.strictEqual(dq.data[mk - 1][8], 'KRX:KOSPI', 'MKT 줄 보존');
  assert.ok(/holdings!J2="closed"/.test(dq.data[1][0]), '매도 마감 줄은 키를 비움');
  assert.ok(/GOOGLEFINANCE\(I5,"price"\)/.test(dq.data[4][2]));
  assert.ok(/holdings!B5&":"/.test(dq.data[4][8]), '거래소 칸 연결');
  dq.data = [['key'], ['A']];
  assert.strictEqual(vm.runInContext('ensureDashQuoteRows_(3)', ctx).ok, false, '모르는 구조면 쓰지 않음');
  assert.strictEqual(dq.data.length, 2);
  dq.data = saved;
});

t('v0.8.9d 화면: 보유 추가 버튼·매수일 칸·매도 마감 창·금액 숨김 때 추가 잠금', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/\.addHoldingRow\(payload\)/.test(html));
  assert.ok(/\.lookupHoldingCandidate\(mkt, code\)/.test(html));
  assert.ok(/\.closeHoldingRow\(h\.market, h\.code, sellDate, sellPrice\)/.test(html));
  assert.ok(/id="hd-' \+ i/.test(html) && /id="md-' \+ i/.test(html), '매수일 입력 칸(PC·모바일)');
  assert.ok(/addBtn\.disabled = state\.hideAmt/.test(html), '금액 숨김이면 추가 버튼 잠금');
  assert.ok(/id="detail-hold-btn"/.test(html), '종목 상세의 보유 추가 버튼');
  assert.ok(!/confirm\(h\.name \+ ' \(' \+ h\.code/.test(html), '옛 삭제 확인창 제거');
  const lk = vm.runInContext("lookupHoldingCandidate('KR', '5930')", ctx);
  assert.strictEqual(lk.ok, true); assert.strictEqual(lk.code, '005930'); assert.strictEqual(lk.alreadyOpen, true);
  assert.ok(!('qty' in lk) && !('buy_price' in lk), '조회 결과에 금액 없음');
});

t('v0.8.9i 점수 행: 새 열(EV/EBIT·체감 PER·ROA·배지) 전달·옛 시트 호환', () => {
  const a = vm.runInContext("compactScoreRow_({market:'KR', code:'5930', name:'삼성전자', total:8, ev_ebit:'7.1', div_per:'N/A', roa:'0.08', flags:'영업외이익,추정점수'}, 'KR')", ctx);
  assert.strictEqual(a.ev_ebit, 7.1); assert.strictEqual(a.div_per, null); assert.strictEqual(a.roa, 0.08);
  assert.strictEqual(JSON.stringify(a.flags), JSON.stringify(['영업외이익', '추정점수']));
  const b = vm.runInContext("compactScoreRow_({market:'US', code:'msft', name:'MS', total:9}, 'US')", ctx);
  assert.strictEqual(b.ev_ebit, null); assert.strictEqual(b.flags.length, 0, '옛 시트(새 열 없음)는 배지 없음');
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(!/저평가\(과거 대비\)/.test(html), '옛 저평가 표기 남지 않음');
  ['영업외이익', '이익정점의심', '레버리지ROE', '추정점수'].forEach((k) => assert.ok(html.indexOf("'" + k + "': {") >= 0, k + ' 배지 설명'));
});

console.log('webapp ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
