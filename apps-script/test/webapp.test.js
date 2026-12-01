// v0.8.5 웹 앱(WebApp.gs + Dashboard.html + Code.gs + Fund.gs) 단위·저장·보안·원칙 시험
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
  setFrozenRows() {} setName(n) { this.name = n; }
}
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  setValues(v) { this.sh.ensure(this.r + v.length - 1, this.c + v[0].length - 1); v.forEach((row, i) => row.forEach((x, j) => { this.sh.data[this.r - 1 + i][this.c - 1 + j] = x; })); return this; }
  setValue(x) { return this.setValues([[x]]); }
  getValues() { this.sh.ensure(this.r + this.nr - 1, this.c + this.nc - 1); return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this.sh.data[this.r - 1 + i][this.c - 1 + j])); }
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
  Utilities: { formatDate: () => '2026-12-01', sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  MailApp: { sendEmail() {} },
  UrlFetchApp: {
    fetch: (url) => {
      if (/generativelanguage\.googleapis\.com/.test(url)) {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    rev_mix: '반도체·DX·디스플레이 다각화',
                    moat_level: '넓음',
                    moat_tags: '규모의 경제, 공정 기술력',
                    swot_s: '메모리 점유율·현금흐름 우수',
                    swot_w: '업황 사이클 변동성',
                    swot_o: 'AI 서버 HBM 수요 확대',
                    swot_t: '경쟁사 추격·환율 변동',
                    pre_mortem: '수율 저하 및 단가 하락 동시 발생',
                    bullets: ['실적 발표 앞두고 HBM 공급 확대 이슈 주목', '외국인 수급 변동 및 환율 영향 논의', '공식 공시 기준 분기보고서 확인 필요']
                  })
                }]
              }
            }]
          })
        };
      }
      if (/news\.google\.com\/rss/.test(url)) {
        return { getResponseCode: () => 200, getContentText: () => '<rss><channel></channel></rss>' };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ status: '000', list: [{ rcept_dt: '20261115', report_nm: '분기보고서', rcept_no: '202611150001' }] })
      };
    }
  },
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
main.getSheetByName('holdings').getRange(2, 1, 1, 14).setValues([
  ['KR', 'KRX', '005930', '예시전자', '2026-11-01', 75000, 10, 68000, '가치형', 'open', '', '', '손절: ATR22(4,000)', '반도체 사이클 회복']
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

t('doGet: Dashboard.html·v0.8.5 제목·모바일 viewport 메타 태그 반환', () => {
  vm.runInContext('doGet()', ctx);
  assert.strictEqual(lastHtmlOut.file, 'Dashboard');
  assert.ok(/0\.8\.5/.test(lastHtmlOut.title), lastHtmlOut.title);
  assert.ok(/width=device-width/.test(lastHtmlOut.meta.viewport || ''), '모바일 viewport 필수');
});

t('getFastData & getScoresData: 실데이터·major·buy_reason·hasGeminiKey 반환 및 API 키 미노출', () => {
  const fast = vm.runInContext('getFastData()', ctx);
  assert.ok(!/SECRET_DART_999|SECRET_PORTAL_888|SECRET_GEMINI_777/.test(JSON.stringify(fast)));
  assert.strictEqual(fast.fx, 1380);
  assert.strictEqual(fast.hasGeminiKey, true);
  assert.strictEqual(fast.holdings[0].buy_reason, '반도체 사이클 회복');
  assert.strictEqual(fast.holdings[0].major, '반도체·IT');
  assert.strictEqual(fast.scoresKR, undefined, 'getFastData는 무거운 scores를 포함하지 않음');

  const sc = vm.runInContext('getScoresData()', ctx);
  assert.strictEqual(sc.scoresKR[0].na_filled.join(','), 'Q2');
  assert.strictEqual(sc.scoresKR[0].s.Q2, null);
});

t('입력 저장: 현금(정수)·안전장치·보유(가치형/추세형·buy_reason 분리, 손절가·note 보호)·★관심', () => {
  vm.runInContext('saveCashAndGuards({ cashKrw: 6000000.0000002, cashUsd: 1500, maxPosKrw: 8000000, maxHoldings: 12, maxHitPct: 3 })', ctx);
  const d1 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(Number(d1.settings.CASH_KRW), 6000000);
  assert.strictEqual(Number(d1.settings.MAX_HIT_PCT), 3);

  vm.runInContext("updateHoldingRow('KR', '005930', 15, 76000, '추세형', '추세 전환 확인')", ctx);
  const d2 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d2.holdings[0].qty, 15);
  assert.strictEqual(d2.holdings[0].buy_price, 76000);
  assert.strictEqual(d2.holdings[0].method, '추세형');
  assert.strictEqual(d2.holdings[0].buy_reason, '추세 전환 확인');
  assert.strictEqual(d2.holdings[0].stop_price, 68000, '손절가는 절대 변경되면 안 됨');
  assert.strictEqual(d2.holdings[0].note, '손절: ATR22(4,000)', '손절가 기록(note)은 보존되어야 함');

  const wAdd = vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '테스트 이유')", ctx);
  assert.strictEqual(wAdd.watched, true);
  vm.runInContext("updateWatchReason('KR', '005930', '수정된 이유')", ctx);
  const d3 = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d3.watchlist.length, 1);
  assert.strictEqual(d3.watchlist[0].reason, '수정된 이유');
  const wRem = vm.runInContext("toggleWatchlistItem('KR', '005930', '예시전자', 'KRX', '')", ctx);
  assert.strictEqual(wRem.watched, false);
});

t('v0.8.5 AI 정성 분석(generateQualAI)·커뮤니티 요약(getCommunitySummary)·뉴스 fallback·키 미노출', () => {
  const ai = vm.runInContext("generateQualAI('KR', '005930', '예시전자')", ctx);
  assert.strictEqual(ai.ok, true);
  assert.strictEqual(ai.qual.moat_level, '넓음');
  assert.ok(!/SECRET_GEMINI_777/.test(JSON.stringify(ai)));

  const d = vm.runInContext('getFastData()', ctx);
  assert.strictEqual(d.quals['KR:005930'].moat_level, '넓음');

  const ex = vm.runInContext("getStockExtras('KR', '005930', '예시전자')", ctx);
  assert.ok(!/SECRET_DART_999|SECRET_GEMINI_777/.test(JSON.stringify(ex)));
  assert.strictEqual(ex.filings.length, 1);
  assert.strictEqual(ex.news.length, 1, '주요 경제지 필터 미매칭 시 최신 일반 RSS fallback 동작');

  const comm = vm.runInContext("getCommunitySummary('US', 'NVDA', 'NVIDIA CORP')", ctx);
  assert.strictEqual(comm.ok, true);
  assert.ok(comm.summary && comm.summary.length > 10);
  assert.ok(comm.communityLinks.length >= 1);
  assert.ok(!/SECRET_GEMINI_777/.test(JSON.stringify(comm)));
});

t('refreshSingleStock: 실시간 주가 기준 PER·PBR 계산', () => {
  ctx.readQuotes_ = () => ({ 'KR:005930': { price: 90000, high52: 95000, marketcap: 360e12, tradetime: new Date('2026-12-01T06:00:00Z') } });
  const r = vm.runInContext("refreshSingleStock('KR', '005930')", ctx);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.per_live, 12);
  assert.strictEqual(r.pbr_live, 1.44);
});

t('Dashboard.html v0.8.5 원칙·기능 검증(금지 문구·수동 정성·백그라운드 버튼 제거, 8탭 안내·더보기·AI 정성 포함)', () => {
  const html = fs.readFileSync(__dirname + '/../src/Dashboard.html', 'utf8');
  assert.ok(/saveCashAndGuards/.test(html) && /updateHoldingRow/.test(html) && /toggleWatchlistItem/.test(html));
  assert.ok(/generateQualAI/.test(html) && /getCommunitySummary/.test(html));
  assert.ok(/data-tab="guide"/.test(html), '안내 탭 필수');
  assert.ok(/전체 지표 확인됨/.test(html) && /더보기/.test(html) && /내 규칙 점검/.test(html));
  assert.ok(!/saveQualNote/.test(html), '수동 정성 저장 제거 확인');
  assert.ok(!/startFundKRFromWeb/.test(html), '한국 재무 백그라운드 수집 버튼 제거 확인');
  assert.ok(!/하프 켈리|승률/.test(html), '금지 문구 포함됨');
});

console.log('webapp ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
