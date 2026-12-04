#!/usr/bin/env python3
"""
미국 1차 범위 재무 점수 (종목감시 프로그램 4단계의 미국판)

GitHub Actions에서 주 1회 돌린다. 구글 Apps Script는 SEC가 막기 때문에(User-Agent를 바꿀 수 없음)
SEC 공식 자료(data.sec.gov)를 여기서 받아 점수를 매기고, 결과 CSV를 저장소에 올린다.
구글 시트(Apps Script)는 그 CSV만 읽는다.

자료
  - 종목 목록: SEC company_tickers_exchange.json + Nasdaq Trader 종목 목록(ETF·시험 종목·재무 상태 표시)
  - 순위: SEC frames dei:EntityPublicFloat(공시된 유동 시가, 최근 값) — 시가총액 대신 쓰는 순위 기준(해석)
  - 재무: SEC companyfacts(XBRL), 업종·제출 양식: SEC submissions
  - 가격: Yahoo Finance 월봉(공식 출처 아님 — 미국 무료 공식 일괄 시세가 없음). 실패하면 PER·PBR 관련 칸은 N/A

점수 규칙은 한국판(Fund.gs)과 같다: 일반 기업 5개 분류 × 2조건, 금융업(SIC 6000~6499) 4조건,
확인된 0은 0점, 모르면 N/A, 분류마다 1개 이상 + 전체 8개(금융 3개) 이상 판정된 종목만 순위.
미국 자사주 매입은 전액을 주주환원에 넣는다(한국의 '소각분만' 규칙은 한국 상법 때문 — 해석).
이 프로그램은 주문하지 않는다.
"""
import csv, datetime as dt, gzip, io, json, math, os, re, sys, time
import urllib.request, urllib.error

SEC = 'https://data.sec.gov'
UA_SEC = None
LOG = []

SCORING_VER = 'v0.8.9i'   # 한국 Fund v0.7.6과 같은 연속 점수식(섹터 ROE·N/A 동종 중앙값)

def log(*a):
    s = ' '.join(str(x) for x in a)
    print(s, flush=True)
    LOG.append(s)

# ------------------------------------------------------------
# 1. 내려받기(SEC는 초당 10건 이하, 연락처 User-Agent 필수)
# ------------------------------------------------------------
_last = [0.0]
def http_get(url, ua, accept_json=True, tries=3, min_gap=0.13):
    for t in range(tries):
        gap = time.time() - _last[0]
        if gap < min_gap:
            time.sleep(min_gap - gap)
        _last[0] = time.time()
        req = urllib.request.Request(url, headers={'User-Agent': ua, 'Accept-Encoding': 'gzip, deflate'})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
                if r.headers.get('Content-Encoding') == 'gzip':
                    data = gzip.decompress(data)
                return data
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code in (403, 429, 500, 502, 503) and t < tries - 1:
                time.sleep(10 * (t + 1))
                continue
            raise
        except Exception:
            if t < tries - 1:
                time.sleep(5 * (t + 1))
                continue
            raise
    return None

def checkpoint(state, **kw):
    """진행 상황을 out/status.json에 쓰고, GitHub Actions 안이면 바로 올린다(밖에서 진행을 볼 수 있게)."""
    os.makedirs('out', exist_ok=True)
    d = {'state': state, 'at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')}
    d.update(kw); d['log_tail'] = LOG[-15:]
    json.dump(d, open('out/status.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        import subprocess
        subprocess.run('git add out/status.json && (git diff --cached --quiet || git commit -q -m "진행: %s") && git pull -q --rebase && git push -q' % state,
                       shell=True, check=False)

YAHOO_FAILS = [0]
def yahoo_chart(t):
    """Yahoo 월봉. 막히면(429 등) 기다리지 않고 None. 연속 25번 실패하면 이번 실행에서는 더 묻지 않는다."""
    if YAHOO_FAILS[0] >= 25:
        return None
    try:
        d = http_get('https://query1.finance.yahoo.com/v8/finance/chart/%s?range=11y&interval=1mo&events=split' % t,
                     'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', tries=1, min_gap=0.4)
        px = yahoo_yearend(json.loads(d)) if d else None
    except Exception:
        px = None
    YAHOO_FAILS[0] = 0 if px else YAHOO_FAILS[0] + 1
    return px

def yf_frame_to_px(df):
    """yfinance 월봉 표(Close, Stock Splits) → {'price', 'yearend': {'YYYY-MM': 분할 반영 종가}, 'splits': [(날짜, 비율)], 'months'}
    가격은 분할을 반영한 값 그대로 두고, 주식 수 쪽을 분할 후 기준으로 맞춘다(normalize_shares)."""
    if df is None or 'Close' not in df:
        return None
    close = df['Close']
    sp = []
    if 'Stock Splits' in df:
        for d, v in df['Stock Splits'].items():
            if v and v == v and v > 0 and v != 1:
                sp.append((d.strftime('%Y-%m-%d'), float(v)))
    out, last = {}, None
    for d in close.index:
        c = close[d]
        if c is None or c != c:
            continue
        out[d.strftime('%Y-%m')] = float(c)
        last = float(c)
    if not out:
        return None
    return {'price': last, 'yearend': out, 'splits': sp, 'months': len(out)}

def normalize_shares(series, splits):
    """분할 전 날짜의 주식 수가 분할 전 기준이면(분할 비율만큼 차이) 분할 후 기준으로 곱해 맞춘다."""
    out = dict(series)
    for sd, k in sorted(splits, reverse=True):
        after = sorted(d for d in out if d >= sd)
        if not after or k <= 0:
            continue
        ref = out[after[0]]
        for d in [d for d in out if d < sd]:
            v = out[d]
            if v > 0 and ref > 0 and abs(math.log(v * k / ref)) < abs(math.log(v / ref)):
                out[d] = v * k
    return out

def prices_yf(tickers):
    """yfinance로 월봉을 100개씩 묶어 받는다. 실패하면 빈 사전"""
    try:
        import yfinance as yf
    except Exception as e:
        log('yfinance 없음', repr(e)[:80]); return {}
    out = {}
    start = (dt.date.today() - dt.timedelta(days=365 * 11 + 30)).isoformat()
    for k in range(0, len(tickers), 100):
        batch = tickers[k:k + 100]
        try:
            data = yf.download(batch, start=start, interval='1mo', actions=True, auto_adjust=False, group_by='ticker', threads=True, progress=False)
        except Exception as e:
            log('yfinance 실패', k, repr(e)[:120]); continue
        for t in batch:
            try:
                df = data[t] if len(batch) > 1 or t in getattr(data.columns, 'levels', [[]])[0] else data
                px = yf_frame_to_px(df.dropna(how='all'))
                if px:
                    out[t] = px
            except Exception:
                pass
        log('yfinance', k + len(batch), '/', len(tickers), '· 받은 종목', len(out))
        time.sleep(2)
    return out

def sec_json(path):
    d = http_get(SEC + path if path.startswith('/') else path, UA_SEC)
    return json.loads(d) if d else None

def merge_facts(cf, old):
    """법인 이전(새 CIK) 회사: 옛 CIK의 재무 사실을 이어 붙인다(같은 개념·단위의 목록을 합침, 중복 사실은 뺌)."""
    if not old:
        return cf
    if not cf:
        return old
    for tax, concepts in (old.get('facts') or {}).items():
        dst = cf.setdefault('facts', {}).setdefault(tax, {})
        for name, body in concepts.items():
            d = dst.setdefault(name, {'units': {}})
            for unit, arr in (body.get('units') or {}).items():
                cur = d.setdefault('units', {}).setdefault(unit, [])
                seen = {(x.get('accn'), x.get('end'), x.get('start'), x.get('val')) for x in cur}
                cur.extend(x for x in arr if (x.get('accn'), x.get('end'), x.get('start'), x.get('val')) not in seen)
    return cf

# ------------------------------------------------------------
# 2. 순수 계산(시험 대상)
# ------------------------------------------------------------
def parse_date(s):
    return dt.date.fromisoformat(s[:10])

def days(a, b):
    return (parse_date(b) - parse_date(a)).days

FORMS = ('10-K', '10-K/A', '10-Q', '10-Q/A', '10-KT', '10-KT/A')

def facts_of(cf, tax, concept, unit='USD'):
    """한 개념의 값 목록(10-K/10-Q 계열만). 같은 기간은 가장 늦게 제출된 값(정정 반영)."""
    try:
        arr = cf['facts'][tax][concept]['units'][unit]
    except KeyError:
        return []
    best = {}
    for x in arr:
        if x.get('form') not in FORMS:
            continue
        k = (x.get('start'), x['end'])
        if k not in best or x.get('filed', '') > best[k].get('filed', ''):
            best[k] = x
    return list(best.values())

def durations(cf, concepts):
    """{(start, end): val} — 우선순위 개념 중 그 기간에 값이 있는 첫 개념"""
    out = {}
    for c in concepts:
        for x in facts_of(cf, 'us-gaap', c):
            if x.get('start') and (x['start'], x['end']) not in out:
                out[(x['start'], x['end'])] = x['val']
    return out

def instants(cf, concepts):
    out = {}
    for c in concepts:
        for x in facts_of(cf, 'us-gaap', c):
            if not x.get('start') and x['end'] not in out:
                out[x['end']] = x['val']
    return out

def fiscal_year_ends(cf):
    """10-K의 1년 기간 끝날짜(최근 순). 매출·순이익 같은 흐름 개념에서 찾는다."""
    ends = set()
    for c in ('NetIncomeLoss', 'Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'ProfitLoss', 'OperatingIncomeLoss', 'NetCashProvidedByUsedInOperatingActivities'):
        for x in facts_of(cf, 'us-gaap', c):
            if x.get('start') and x.get('form', '').startswith('10-K') and 350 <= days(x['start'], x['end']) <= 380:
                ends.add(x['end'])
    # 같은 회계연도 끝이 며칠씩 다르게(52·53주) 들어오면 30일 안은 하나로
    out = []
    for e in sorted(ends, reverse=True):
        if not out or days(e, out[-1]) < -30 or days(e, out[-1]) > 30:
            out.append(e)
    return out

def near(d, target, tol):
    return abs(days(d, target)) <= tol

def annual_value(dur, fy_end):
    for (s, e), v in dur.items():
        if near(e, fy_end, 7) and 350 <= days(s, e) <= 380:
            return v
    return None

def instant_at(inst, date, tol=7):
    best = None
    for e, v in inst.items():
        if near(e, date, tol):
            if best is None or abs(days(e, date)) < abs(days(best[0], date)):
                best = (e, v)
    return best[1] if best else None

def latest_instant(inst):
    if not inst:
        return None, None
    e = max(inst)
    return e, inst[e]

def ytd_pair(dur, fy_end):
    """사업연도 끝(fy_end) 다음 날부터 시작하는 가장 긴 분기 누적(YTD) 값과 그 끝날짜"""
    best = None
    for (s, e), v in dur.items():
        if e > fy_end and abs(days(fy_end, s) - 1) <= 7 and 80 <= days(s, e) <= 290:
            if best is None or e > best[0]:
                best = (e, v, days(s, e))
    return best

def ytd_matching(dur, start_after, length, end_near):
    for (s, e), v in dur.items():
        if abs(days(start_after, s) - 1) <= 7 and abs(days(s, e) - length) <= 10 and near(e, end_near, 15):
            return v
    return None

def ttm_series(dur, fys):
    """[TTM, 1년 전 TTM, 2년 전 TTM] — 10-Q 누적이 있으면 사업연도 + 올해 누적 − 작년 같은 기간 누적"""
    if not fys:
        return [None, None, None]
    fy = [annual_value(dur, e) for e in fys[:4]] + [None] * 4
    y = ytd_pair(dur, fys[0])
    if not y:
        return fy[:3]
    end, v, length = y
    out = []
    for k in range(3):
        if k + 1 >= len(fys):
            out.append(None); continue
        cur = v if k == 0 else ytd_matching(dur, fys[k], length, shift_year(end, -k))
        prev = ytd_matching(dur, fys[k + 1], length, shift_year(end, -k - 1))
        f = fy[k]
        out.append(None if None in (cur, prev, f) else f + cur - prev)
    return out

def shift_year(d, n):
    x = parse_date(d)
    try:
        return x.replace(year=x.year + n).isoformat()
    except ValueError:
        return (x.replace(day=28).replace(year=x.year + n)).isoformat()

C = {
    'rev': ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'RevenuesNetOfInterestExpense', 'InterestAndDividendIncomeOperating'],
    'oi': ['OperatingIncomeLoss'],
    'nip': ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'],
    'ni': ['ProfitLoss', 'NetIncomeLoss'],
    'cfo': ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
    'da': ['DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'DepreciationAmortizationAndAccretionNet'],
    'div': ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends'],
    'bb': ['PaymentsForRepurchaseOfCommonStock'],
    'iss': ['ProceedsFromIssuanceOfCommonStock', 'ProceedsFromStockOptionsExercised'],
    # v0.8.9h: 'StockholdersEquity'를 어느 해부터 안 쓰는 회사(예: 총자본 태그로 바꾼 회사)가 있어 대체 태그를 둔다(같은 날짜는 앞 태그 우선)
    'eqp': ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
    'cash': ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', 'Cash'],
}
DEBT_LT = ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligations']
DEBT_PARTS = ['LongTermDebtNoncurrent', 'LongTermDebtCurrent']
DEBT_ST = ['ShortTermBorrowings', 'CommercialPaper']

def debt_at(cf, date):
    """차입금 = 장기차입금(유동 포함) + 단기차입금 + CP. 리스부채는 넣지 않는다(한국판과 같음). 태그가 하나도 없으면 0"""
    tagged = False
    total = 0.0
    lt = instant_at(instants(cf, DEBT_LT), date)
    if lt is not None:
        total += lt; tagged = True
    else:
        for c in DEBT_PARTS:
            v = instant_at(instants(cf, [c]), date)
            if v is not None:
                total += v; tagged = True
    for c in DEBT_ST:
        v = instant_at(instants(cf, [c]), date)
        if v is not None:
            total += v; tagged = True
    return total, tagged

def shares_series(cf):
    """dei:EntityCommonStockSharesOutstanding — 같은 날짜의 여러 종류주를 합친다. {date: shares}"""
    try:
        arr = cf['facts']['dei']['EntityCommonStockSharesOutstanding']['units']['shares']
    except KeyError:
        return {}
    by = {}
    for x in arr:
        if x.get('form') not in FORMS:
            continue
        by.setdefault((x['end'], x.get('accn')), []).append(x['val'])
    out = {}
    for (e, a), vals in sorted(by.items()):
        # 같은 날짜에 여러 제출이 있으면 나중 것(정렬상 뒤)으로 덮어씀. 종류주는 합산(같은 값 중복은 한 번)
        out[e] = sum(sorted(set(vals)))
    return out

def share_class_count(cf):
    """dei 최신 날짜·제출의 서로 다른 종류주 값 개수(합산 전). 없으면 0"""
    try:
        arr = cf['facts']['dei']['EntityCommonStockSharesOutstanding']['units']['shares']
    except KeyError:
        return 0
    arr = [x for x in arr if x.get('form') in FORMS]
    if not arr:
        return 0
    last = max((x['end'], x.get('accn') or '') for x in arr)
    return len({x['val'] for x in arr if (x['end'], x.get('accn') or '') == last})

def val_shares(m):
    """v0.9.0 가치 재료 주식 수(지침 B6 · 가격 격벽): 가격·시가총액 대신 공시 주식 수와 가중평균 주식 수를 대조한다(0.67~1.5배 · 해석)."""
    sn, wl = m.get('shares_now'), m.get('shares_wavg_last')
    if not sn or sn <= 0:
        return None, ''
    if (m.get('shares_src') or '').startswith('wavg'):
        return sn, ''
    if wl and wl > 0 and not (0.67 <= sn / wl <= 1.5):
        return None, '공시 주식 수와 가중평균 주식 수가 크게 달라(종류주 누락 가능) 주당가치는 보류했어요.'
    note = '종류주 %d개 클래스를 같은 몫으로 보고 주식 수를 합산했어요(클래스 동등 가정).' % m['share_classes'] if (m.get('share_classes') or 0) > 1 else ''
    return sn, note

def wavg_shares(cf):
    """us-gaap 가중평균 기본 주식 수 {끝날짜: 값}. 종류주가 여럿이라 dei 값이 빠진 회사(차원 붙은 값은 companyfacts에 없음)의 대용"""
    out = {}
    for x in facts_of(cf, 'us-gaap', 'WeightedAverageNumberOfSharesOutstandingBasic', unit='shares'):
        if x.get('start'):
            if x['end'] not in out or days(x['start'], x['end']) > out[x['end']][0]:
                out[x['end']] = (days(x['start'], x['end']), x['val'])
    return {e: v[1] for e, v in out.items()}

def shares_near(series, date, tol=200):
    best = None
    for e, v in series.items():
        if abs(days(e, date)) <= tol and (best is None or abs(days(e, date)) < abs(days(best[0], date))):
            best = (e, v)
    return best[1] if best else None

def low_pct(hist, cur):
    v = [x for x in hist if x is not None and x > 0 and math.isfinite(x)]
    if len(v) < 5 or cur is None or not cur > 0:
        return None
    return sum(1 for x in v if x < cur) / len(v)

def company_metrics(cf, px):
    """cf: companyfacts, px: {'price': 현재가, 'yearend': {연도: 원래 가격(분할 전 값)}} 또는 None"""
    m = {}
    fys = fiscal_year_ends(cf)
    m['fys'] = fys[:6]
    if not fys:
        return m
    D = {k: durations(cf, v) for k, v in C.items() if k not in ('eqp', 'cash')}
    I = {'eqp': instants(cf, C['eqp']), 'cash': instants(cf, C['cash'])}
    fyv = lambda k, i: annual_value(D[k], fys[i]) if i < len(fys) else None
    m['nip3'] = [fyv('nip', i) for i in range(3)]
    rv = ttm_series(D['rev'], fys)
    m['rev_ttm'], m['rev_ttm1'], m['rev_ttm2'] = rv
    m['ni_ttm'] = ttm_series(D['nip'], fys)[0]
    m['oi_ttm'] = ttm_series(D['oi'], fys)[0]
    da = ttm_series(D['da'], fys)[0]
    m['da_ttm'] = da
    e_end, eq = latest_instant(I['eqp'])
    # v0.8.9h: 최근 재무 기간 끝(사업연도·분기 누적의 가장 늦은 끝날짜)보다 자기자본 날짜가 100일 넘게 오래되면
    # 그 자기자본으로 ROE·PBR·순차입금을 만들지 않는다(예: 2011년 자기자본으로 2026년 ROE를 계산하던 문제).
    ends = [e for (_s, e) in list(D['nip'].keys()) + list(D['rev'].keys())]
    ref = max([fys[0]] + ends) if ends else fys[0]
    m['period_end'] = ref
    if e_end and days(e_end, ref) > 100:
        m['eq_stale'] = e_end
        eq = None
        e_end = ref
    m['bs_date'] = e_end
    m['eq_now'] = eq
    m['cash_now'] = instant_at(I['cash'], e_end, tol=40) if e_end else None
    debt, tagged = debt_at(cf, e_end) if e_end else (None, False)
    m['debt_now'] = debt if (tagged or eq is not None) else None
    m['roe'] = m['ni_ttm'] / eq if (m['ni_ttm'] is not None and eq and eq > 0) else None
    assets = instant_at(instants(cf, ['Assets']), e_end, tol=40) if e_end else None      # v0.8.9i ROA(R011)
    m['assets_now'] = assets
    m['roa'] = m['ni_ttm'] / assets if (m['ni_ttm'] is not None and assets and assets > 0) else None
    cf_sum = ni_sum = 0.0; n = 0
    for i in range(min(5, len(fys))):
        a, b = fyv('cfo', i), fyv('ni', i)
        if a is None or b is None:
            break
        cf_sum += a; ni_sum += b; n += 1
    m['cfo_years'], m['cfo_sum'], m['ni_sum'] = n, cf_sum, ni_sum
    m['netdebt'] = None if m['debt_now'] is None or m['cash_now'] is None else m['debt_now'] - m['cash_now']
    m['ebitda'] = None if m['oi_ttm'] is None or da is None else m['oi_ttm'] + da
    m['rev3'] = [fyv('rev', 0), fyv('rev', 3)]
    rets = []
    for i in range(3):
        d, b, iss = fyv('div', i), fyv('bb', i), fyv('iss', i)
        has_cf = fyv('cfo', i) is not None
        if d is None and has_cf: d = 0.0
        if b is None and has_cf: b = 0.0
        if iss is None: iss = 0.0                  # 발행 대금 미보고 = 0으로 봄(해석)
        # v0.7: 순자사주 = 매입 − 주식 발행 대금(스톡옵션 행사 등), 0 아래로는 내리지 않음(G05)
        rets.append(None if d is None or b is None else abs(d) + max(abs(b) - abs(iss), 0.0))
    m['ret'] = rets
    # 밸류: 시가총액 = 가격 × 발행주식수(dei, 종류주 합산)
    basis = (px or {}).get('share_basis') or {}
    dei, wv = shares_series(cf), wavg_shares(cf)
    if basis.get('src') == 'wavg':                 # 예: BRK-B — 가중평균 주식 수(A주 환산) × 배수 = B주 환산
        sh = {e: v * float(basis.get('mult', 1)) for e, v in wv.items()}; m['shares_src'] = 'wavg×%s' % basis.get('mult', 1)
    else:
        # v0.7.3: 종류주 회사(GOOG 등)는 dei 값이 최근 몇 년만 있어 과거 PER 표본이 모자람 → dei가 없는 해는 가중평균으로 채움
        sh = dict(wv); sh.update(dei)
        m['shares_src'] = 'dei' if dei and not wv else ('wavg' if not dei else 'dei+wavg')
    if px and px.get('splits'):
        sh = normalize_shares(sh, px['splits'])
    m['shares_now'] = sh[max(sh)] if sh else None          # v0.8.9j 자동 가격밴드용(가격과 무관한 주식 수)
    # v0.9.0 가치 재료용 주식 수 점검(가격 없이): 최신 공시 주식 수 vs 최근 가중평균 기본 주식 수. 종류주 수(같은 날짜 값 개수)
    m['shares_wavg_last'] = wv[max(wv)] if wv else None
    m['share_classes'] = share_class_count(cf)
    m['per_now'] = m['pbr_now'] = m['per_pct'] = m['pbr_pct'] = None
    m['mcap'] = None
    if px and px.get('price'):
        last_sh = sh[max(sh)] if sh else None
        if last_sh:
            mc = px['price'] * last_sh
            m['mcap'] = mc
            m['per_now'] = mc / m['ni_ttm'] if m['ni_ttm'] and m['ni_ttm'] > 0 else None
            m['pbr_now'] = mc / eq if eq and eq > 0 else None
            # v0.8.9i: EV/EBIT(비지배지분 미포함 — 미국은 지배지분 자기자본 기준) · 체감 PER = 시총 ÷ 최근 사업연도 배당 총액(R010)
            oi = m.get('oi_ttm')
            m['ev_ebit'] = (mc + m['netdebt']) / oi if (oi and oi > 0 and m.get('netdebt') is not None) else None
            d0 = annual_value(D['div'], fys[0])
            m['div_per'] = mc / abs(d0) if d0 else None
        per_h, pbr_h = [], []
        for i, fe in enumerate(fys[:10]):
            p = px.get('yearend', {}).get(fe[:7])        # 회계연도 마지막 달 종가(분할 반영), 주식 수도 분할 후 기준
            s = shares_near(sh, fe)
            if not p or not s:
                continue
            mc = p * s
            ni = annual_value(D['nip'], fe)
            e = instant_at(I['eqp'], fe)
            per_h.append(mc / ni if ni and ni > 0 else None)
            pbr_h.append(mc / e if e and e > 0 else None)
        m['per_pct'] = low_pct(per_h, m['per_now'])
        m['pbr_pct'] = low_pct(pbr_h, m['pbr_now'])
        m['per_hist_n'] = sum(1 for x in per_h if x)
        m['diag'] = {'fys': fys[:10], 'per_h': [round(x, 1) if x else None for x in per_h], 'pbr_h': [round(x, 2) if x else None for x in pbr_h], 'shares_n': len(sh), 'px_months': px.get('months')}
    return m

def clamp(x, lo, hi):
    return lo if x < lo else (hi if x > hi else x)

def median(a):
    b = sorted(a)
    if not b:
        return None
    k = len(b) // 2
    return b[k] if len(b) % 2 else (b[k - 1] + b[k]) / 2

def major_sector_us(sic):
    """SIC → 8개 산업 대분류(섹터 평균 표본이 모자랄 때의 대체 그룹, 한국 majorSectorKR과 같은 이름). 경계는 추정"""
    s = str(sic or '')
    try:
        n2 = int(s[:2])
    except ValueError:
        return '서비스·기타'
    if s[:3] == '283' or n2 in (38, 80): return '바이오·헬스케어'
    if n2 in (35, 36, 48, 73) or s[:3] == '357': return '반도체·IT'
    if n2 in (34, 37): return '자동차·기계'
    if n2 in (20, 21, 22, 23, 25, 27, 31, 39, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 70, 72, 78, 79): return '소비재·유통'
    if n2 in (10, 12, 13, 14, 24, 26, 28, 29, 30, 32, 33, 49): return '에너지·화학·소재'
    if n2 in (15, 16, 17, 40, 41, 42, 44, 45, 46, 47, 65): return '건설·운송·인프라'
    if n2 == 67: return '건설·운송·인프라'                      # 리츠·투자회사(SIC 67)는 금융업 점수 대상이 아니므로 부동산 쪽으로
    if 60 <= n2 <= 64: return '금융'
    return '서비스·기타'

def judge_value(pct, now, med, vp):
    """v0.8.9i: 자기 과거 백분위와 업종 중앙값을 둘 다 볼 수 있으면 둘 다 통과해야 1(한국 FLib.judgeValue와 같음)"""
    has_self, has_sec = pct is not None, bool(now and now > 0 and med and med > 0)
    if has_self and has_sec: return 1 if (pct <= vp and now <= med) else 0
    if has_self: return 1 if pct <= vp else 0
    if has_sec: return 1 if now <= med * 0.85 else 0
    return 'N/A'

def score_value(pct, now, med, vp, vz):
    """v0.8.9i: 자기 과거 점수와 업종 점수 중 낮은 쪽(한국 FLib.scoreValue와 같음)"""
    span = max(0.05, vz - vp)
    own = clamp((vz - pct) / span, 0, 1) if pct is not None else None
    sec = clamp((1.2 - now / med) / 0.4, 0, 1) if (now and now > 0 and med and med > 0) else None
    if own is not None and sec is not None: return min(own, sec)
    if own is not None: return own
    if sec is not None: return sec
    return 'N/A'

def flags_of(m, sector_roe, sector_roa, fin, vp=0.3):
    """v0.8.9i 점검 배지(점수 미반영·기준은 해석) — 한국 FLib.flagsOf와 같음"""
    f = []
    ni, oi = m.get('ni_ttm'), m.get('oi_ttm')
    if not fin and ni and ni > 0 and oi is not None and ni > oi: f.append('영업외이익')
    pp, bp = m.get('per_pct'), m.get('pbr_pct')
    if pp is not None and bp is not None and pp <= vp and bp >= 1 - vp: f.append('이익정점의심')
    roe, roa = m.get('roe'), m.get('roa')
    if not fin and roe is not None and sector_roe is not None and roe >= sector_roe and roa is not None and sector_roa is not None and roa < sector_roa:
        f.append('레버리지ROE')
    return f

def judge(m, sector_roe, fin, vp=0.3, smin=0.4, ndmax=3, sec_per=None, sec_pbr=None):
    """0/1/N/A 판정(전진 검증 비교용으로 유지). v0.7.3: 한국 Fund v0.7.1 P3 보완과 같은 규칙"""
    J = {}
    n3 = m.get('nip3', [None] * 3)
    J['P1'] = 'N/A' if None in n3 else (1 if all(x > 0 for x in n3) else 0)
    J['P2'] = 'N/A' if m.get('roe') is None or sector_roe is None else (1 if m['roe'] >= sector_roe else 0)
    J['Q1'] = (1 if m['cfo_sum'] >= m['ni_sum'] else 0) if m.get('cfo_years', 0) >= 3 else 'N/A'
    nd, oi, eb = m.get('netdebt'), m.get('oi_ttm'), m.get('ebitda')
    if nd is None or oi is None: J['Q2'] = 'N/A'
    elif nd <= 0 and oi > 0: J['Q2'] = 1
    elif nd > 0 and oi <= 0: J['Q2'] = 0                     # 빚이 있는데 영업적자
    elif eb is not None: J['Q2'] = 1 if eb > 0 and nd / eb <= ndmax else 0
    elif oi > 0 and nd / oi <= ndmax: J['Q2'] = 1
    else: J['Q2'] = 'N/A'
    r0, r3 = m.get('rev3', [None, None])
    J['G1'] = 'N/A' if r0 is None or r3 is None or not r3 > 0 else (1 if r0 > r3 else 0)
    t, t1, t2 = m.get('rev_ttm'), m.get('rev_ttm1'), m.get('rev_ttm2')
    if t is None or not (t1 and t1 > 0) or not (t2 and t2 > 0):
        J['G2'] = 'N/A'
    else:
        g_now, g_prev = t / t1 - 1, t1 / t2 - 1
        cagr3 = (r0 / r3) ** (1 / 3) - 1 if (r0 and r3 and r0 > 0 and r3 > 0) else None
        J['G2'] = 1 if g_now > 0 and (g_now > g_prev or (cagr3 is not None and cagr3 >= 0.10)) else 0
    for k, pct, now, med in (('V1', m.get('per_pct'), m.get('per_now'), sec_per), ('V2', m.get('pbr_pct'), m.get('pbr_now'), sec_pbr)):
        J[k] = judge_value(pct, now, med, vp)
    ret, ni0 = m.get('ret', [None] * 3), n3[0]
    if ret[0] is None: J['S1'] = 'N/A'
    elif not (ni0 and ni0 > 0): J['S1'] = 0 if ret[0] == 0 else 'N/A'                  # 적자 + 무환원 → 0
    else: J['S1'] = 1 if ret[0] / ni0 >= smin else 0
    J['S2'] = 'N/A' if None in ret else (1 if ret[2] > 0 and ret[1] >= ret[2] and ret[0] >= ret[1] else 0)
    if fin:
        return {'F1': J['P1'], 'F2': J['P2'], 'F3': J['V2'], 'F4': J['S1']}
    return J

def score_continuous(m, sector_roe, fin, sc, sec_per=None, sec_pbr=None):
    """v0.7.3 연속 점수(조건당 0.0~1.0, 모르면 'N/A') — 한국 Fund v0.7.2 scoreContinuous와 같은 식. sc: 경계값(config score)"""
    S = {}
    vp, vz, smin, ndmax = sc['value_pct'], sc['val_zero'], sc['shr_min'], sc['nd_max']
    q2f, q2m, g1m = sc['q2_full'], sc['q2_max'], sc['g1_cagr_max']
    n3 = m.get('nip3', [None] * 3)
    S['P1'] = 'N/A' if None in n3 else sum(1 for x in n3 if x > 0) / len(n3)
    roe = m.get('roe')
    if roe is None or sector_roe is None: S['P2'] = 'N/A'
    elif roe <= 0: S['P2'] = 0
    elif sector_roe <= 0: S['P2'] = 1
    else: S['P2'] = clamp(roe / sector_roe, 0, 1)
    if m.get('cfo_years', 0) < 3: S['Q1'] = 'N/A'
    elif m['ni_sum'] <= 0: S['Q1'] = 0.5 if m['cfo_sum'] > 0 else 0
    else: S['Q1'] = clamp(m['cfo_sum'] / m['ni_sum'], 0, 1)
    nd, oi, eb = m.get('netdebt'), m.get('oi_ttm'), m.get('ebitda')
    if nd is None or oi is None: S['Q2'] = 'N/A'
    elif nd <= 0 and oi > 0: S['Q2'] = 1
    elif nd > 0 and oi <= 0: S['Q2'] = 0
    else:
        den = eb if eb is not None else (oi if oi > 0 and nd / oi <= ndmax else None)
        if den is None: S['Q2'] = 'N/A'
        elif den <= 0: S['Q2'] = 0
        else:
            ratio = nd / den
            S['Q2'] = 1 if ratio <= q2f else clamp((q2m - ratio) / max(0.1, q2m - q2f), 0, 1)
    r0, r3 = m.get('rev3', [None, None])
    S['G1'] = 'N/A' if not (r0 and r3 and r0 > 0 and r3 > 0) else clamp(((r0 / r3) ** (1 / 3) - 1) / g1m, 0, 1)
    t, t1, t2 = m.get('rev_ttm'), m.get('rev_ttm1'), m.get('rev_ttm2')
    if t is None or not (t1 and t1 > 0) or not (t2 and t2 > 0): S['G2'] = 'N/A'
    else:
        g_now, g_prev = t / t1 - 1, t1 / t2 - 1
        S['G2'] = 0 if g_now <= 0 else clamp(0.5 + (min(0.5, (g_now - g_prev) / 0.10 * 0.5) if g_now > g_prev else 0), 0, 1)
    for k, pct, now, med in (('V1', m.get('per_pct'), m.get('per_now'), sec_per), ('V2', m.get('pbr_pct'), m.get('pbr_now'), sec_pbr)):
        S[k] = score_value(pct, now, med, vp, vz)
    ret, ni0 = m.get('ret', [None] * 3), n3[0]
    if ret[0] is None: S['S1'] = 'N/A'
    elif not (ni0 and ni0 > 0): S['S1'] = 0 if ret[0] == 0 else 'N/A'
    else: S['S1'] = clamp((ret[0] / ni0) / smin, 0, 1)
    if None in ret: S['S2'] = 'N/A'
    elif not ret[2] > 0: S['S2'] = 0.5 if (ret[0] > 0 and ret[0] >= ret[1]) else 0
    else: S['S2'] = ((1 if ret[1] >= ret[2] else 0) + (1 if ret[0] >= ret[1] else 0)) / 2
    if fin:
        return {'F1': S['P1'], 'F2': S['P2'], 'F3': S['V2'], 'F4': S['S1']}
    return S

def fill_na(S, peer):
    """v0.7.4: 모르는 조건(N/A)만 동종 중앙값으로 채운다. 돌려줌 (채운 S, 채운 조건 목록). 한국 FLib.fillNA와 같음"""
    out, filled = {}, []
    for k, v in S.items():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out[k] = v; continue
        p = peer(k)
        if p is not None:
            out[k] = p; filled.append(k)
        else:
            out[k] = v
    return out, filled

CATS = {
    'general': [('수익성', ['P1', 'P2']), ('이익의 질·재무', ['Q1', 'Q2']), ('성장성', ['G1', 'G2']), ('저평가', ['V1', 'V2']), ('주주환원', ['S1', 'S2'])],
    'financial': [('수익성', ['F1', 'F2']), ('저평가', ['F3']), ('주주환원', ['F4'])],
}

def total(S, typ, min_judged=7, max_empty=1):
    """v0.7.3 연속 점수 합계(일반 10.0점·분류별 2.0점, 금융 4.0점). 순위 자격: 일반 judged≥7 & 빈 분류≤1, 금융 judged≥3 & 빈 분류 0"""
    subs, judged, empty, tot = [], 0, 0, 0.0
    for name, keys in CATS[typ]:
        vals = [S[k] for k in keys if isinstance(S[k], (int, float)) and not isinstance(S[k], bool)]
        judged += len(vals)
        if not vals:
            empty += 1; subs.append(None); continue
        tot += sum(vals); subs.append(round(sum(vals), 1))
    need, max_e = (min_judged, max_empty) if typ == 'general' else (3, 0)
    ok = judged >= need and empty <= max_e
    return subs, judged, ok, (round(tot, 1) if judged else None)

def is_financial(sic):
    try:
        s = int(sic)
    except (TypeError, ValueError):
        return False
    return 6000 <= s <= 6499

def reit_like(cf, date):
    """v0.8.9h: 업종 코드가 6798(리츠)이 아니어도(예: 65xx 부동산) 투자부동산이 총자산의 50% 이상이면 리츠로 본다(추정 규칙)."""
    if not date:
        return False
    rp = instant_at(instants(cf, ['RealEstateInvestmentPropertyNet', 'RealEstateInvestmentPropertyAtCost']), date, tol=40)
    at = instant_at(instants(cf, ['Assets']), date, tol=40)
    return bool(rp and at and at > 0 and rp / at >= 0.5)

def exclude_reason(sec_row, nt, sic, forms):
    """sec_row: (cik, name, ticker, exchange), nt: Nasdaq Trader 행(dict) 또는 None"""
    name = sec_row[1] or ''
    if nt is None:
        return '거래소 목록에 없음(장외 등)'
    if nt.get('etf') == 'Y':
        return 'ETF'
    if nt.get('test') == 'Y':
        return '시험 종목'
    if nt.get('fin_status') not in (None, '', 'N'):
        return '거래소 재무 상태 경고(' + nt['fin_status'] + ')'
    if re.search(r'preferred|warrant|right|unit|depositary|% notes|debenture', nt.get('name', ''), re.I):
        return '우선주·워런트·유닛·예탁증서'
    if str(sic) == '6798':
        return '리츠'
    if str(sic) == '6770':
        return '스팩'
    if forms and any(f in ('20-F', '40-F') for f in forms) and '10-K' not in forms:
        return '외국 발행인(20-F·40-F)'
    return ''

def yahoo_yearend(chart):
    """Yahoo 월봉 응답 → yf_frame_to_px와 같은 모양(가격은 분할 반영 값, 분할 목록 따로)"""
    try:
        r = chart['chart']['result'][0]
    except (KeyError, IndexError, TypeError):
        return None
    ts = r.get('timestamp') or []
    q = (r.get('indicators', {}).get('quote') or [{}])[0]
    closes = q.get('close') or []
    splits = (r.get('events') or {}).get('splits') or {}
    sp = sorted((dt.datetime.fromtimestamp(int(v['date']), dt.timezone.utc).date().isoformat(), v['numerator'] / v['denominator']) for v in splits.values() if v.get('denominator'))
    out = {}
    for t, c in zip(ts, closes):
        if c is None:
            continue
        out[dt.datetime.fromtimestamp(t, dt.timezone.utc).date().strftime('%Y-%m')] = c
    price = r.get('meta', {}).get('regularMarketPrice')
    return {'price': price, 'yearend': out, 'splits': sp, 'months': len(out)}

# ------------------------------------------------------------
# 3. 전체 흐름
# ------------------------------------------------------------
SCORE_HEAD = ['market', 'code', 'name', 'sector', 'type', 'status', 'total', 'rank_pct', 'sector_rank', 'sub_profit', 'sub_quality', 'sub_growth', 'sub_value', 'sub_return', 'judged',
    'P1_흑자3년', 'P2_ROE섹터이상', 'Q1_현금흐름≥순이익', 'Q2_순차입금EBITDA', 'G1_매출3년성장', 'G2_매출가속', 'V1_PER하위30', 'V2_PBR하위30', 'S1_주주환원40', 'S2_환원유지증가',
    'F1_흑자3년', 'F2_ROE업종이상', 'F3_PBR하위30', 'F4_주주환원40',
    'roe', 'per_now', 'pbr_now', 'per_pct', 'pbr_pct', 'netdebt_ebitda', 'shr', 'rev_ttm', 'ni_ttm', 'fs_div', 'latest_report', 'mcap_asof', 'sector_n', 'badge', 'note',
    'total_known', 'total_max', 'na_filled'] + ['s_' + k for k in ('P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2', 'S1', 'S2', 'F1', 'F2', 'F3', 'F4')] + ['ev_ebit', 'div_per', 'roa', 'flags']
UNI_HEAD = ['market', 'code', 'name', 'cik', 'exchange', 'float_usd', 'mcap_usd', 'rank', 'excluded', 'exclude_reason', 'listed_1y', 'as_of']

def load_nasdaq_trader():
    out = {}
    for url, kind in (('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt', 'nasdaq'), ('https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt', 'other')):
        d = http_get(url, 'Mozilla/5.0 StockWatch personal', min_gap=0.5)
        rows = list(csv.reader(io.StringIO(d.decode('utf-8', 'replace')), delimiter='|'))
        head = rows[0]
        for r in rows[1:]:
            if len(r) != len(head):
                continue
            x = dict(zip(head, r))
            if kind == 'nasdaq':
                sym = x['Symbol']; out[norm_t(sym)] = {'name': x['Security Name'], 'etf': x['ETF'], 'test': x['Test Issue'], 'fin_status': x['Financial Status'], 'exch': 'NASDAQ'}
            else:
                sym = x['ACT Symbol']; out[norm_t(sym)] = {'name': x['Security Name'], 'etf': x['ETF'], 'test': x['Test Issue'], 'fin_status': '', 'exch': {'N': 'NYSE', 'A': 'NYSEAMERICAN', 'P': 'NYSEARCA', 'Z': 'BATS', 'V': 'IEX'}.get(x['Exchange'], x['Exchange'])}
    return out

def norm_t(t):
    return str(t).upper().replace('.', '-').replace('/', '-').strip()

def latest_floats():
    """최근 8개 분기의 EntityPublicFloat frames → {cik: (값, 날짜)}"""
    today = dt.date.today()
    out = {}
    y, q = today.year, (today.month - 1) // 3 + 1
    for _ in range(8):
        q -= 1
        if q == 0: q, y = 4, y - 1
        j = sec_json('/api/xbrl/frames/dei/EntityPublicFloat/USD/CY%dQ%dI.json' % (y, q))
        for x in (j or {}).get('data', []):
            c = int(x['cik'])
            if c not in out or x['end'] > out[c][1]:
                out[c] = (x['val'], x['end'])
    return out

# v0.8.9j: 자동 가격밴드(프로젝트 지침 B7) 재료 — 한국 FLib.valInputs와 같은 키. 계산은 웹 앱(Valuation.gs)이 종목 상세를 열 때 한다.
VAL_C = {
    'tax': ['IncomeTaxExpenseBenefit', 'IncomeTaxExpenseBenefitContinuingOperations'],
    'pretax': ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
               'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
               'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'],
    'capex': ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
    'intang': ['PaymentsToAcquireIntangibleAssets'],
    'int': ['InterestPaidNet', 'InterestPaid', 'InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt'],
}
VAL_STI = ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']
VAL_NCI = ['MinorityInterest']

def val_inputs(cf, m, sic, fin):
    """회사 1개의 가치 재료(금액은 USD 그대로, 모르면 None). 금융업은 {'fin': True}만."""
    if fin:
        return {'v': 1, 'fin': True}
    fys = m.get('fys') or []
    D = {k: durations(cf, v) for k, v in VAL_C.items()}
    rev_d, oi_d = durations(cf, C['rev']), durations(cf, C['oi'])
    yr = lambda dur, i: annual_value(dur, fys[i]) if i < len(fys) else None
    ttm = lambda k: ttm_series(D[k], fys)[0] if fys else None
    capex, intang, intp = ttm('capex'), ttm('intang'), ttm('int')
    end = m.get('bs_date')
    sti = instant_at(instants(cf, VAL_STI), end, tol=40) if end else None
    nci = instant_at(instants(cf, VAL_NCI), end, tol=40) if end else None
    rnd = lambda x: None if x is None else round(x)
    # 영업이익 태그(OperatingIncomeLoss)가 없는 회사(LLY·XOM·JNJ 등)는 세전이익 + 이자비용을 영업이익 대용으로 쓴다(가치 재료에만, 점수는 그대로)
    oi_ttm, oi_a, oi_note = m.get('oi_ttm'), [yr(oi_d, i) for i in range(5)], ''
    if oi_ttm is None:
        pt = ttm('pretax')
        if pt is not None:
            oi_ttm = pt + abs(intp or 0)
            oi_a = [None if yr(D['pretax'], i) is None else yr(D['pretax'], i) + abs(yr(D['int'], i) or 0) for i in range(5)]
            oi_note = '영업이익 항목이 없어 세전이익 + 이자비용을 영업이익 대용으로 썼어요(영업외 손익이 섞일 수 있음).'
    shares, sh_note = val_shares(m)       # v0.9.0: 가격(시가총액) 대신 주식 수끼리 대조 — 가격 격벽
    return {
        'v': 1, 'cur': 'USD', 'sic': str(sic), 'period_end': m.get('period_end'), 'src': 'SEC companyfacts · ' + str(m.get('period_end') or ''),
        'rev_ttm': rnd(m.get('rev_ttm')), 'oi_ttm': rnd(oi_ttm), 'oi_note': oi_note, 'da_ttm': rnd(m.get('da_ttm')),
        'capex_ttm': None if capex is None else round(abs(capex) + abs(intang or 0)), 'int_ttm': None if intp is None else round(abs(intp)),
        'rev_a': [rnd(yr(rev_d, i)) for i in range(5)], 'oi_a': [rnd(x) for x in oi_a],
        'tax_a': [rnd(yr(D['tax'], i)) for i in range(3)], 'pretax_a': [rnd(yr(D['pretax'], i)) for i in range(3)],
        'cash': rnd(m.get('cash_now')), 'sti': rnd(sti), 'debt': rnd(m.get('debt_now')),
        'nci': 0 if nci is None else round(nci),          # 비지배지분 태그가 없으면 공시상 없음으로 봄(해석)
        'shares': None if not shares else round(shares),
        'shares_note': sh_note,
    }

def main():
    global UA_SEC
    email = os.environ.get('SEC_EMAIL', '').strip()
    if not email:
        sys.exit('SEC_EMAIL 비밀값이 없습니다(저장소 Settings → Secrets → Actions).')
    UA_SEC = 'StockWatch personal research ' + email
    cfg = json.load(open('config.json', encoding='utf-8'))
    N = int(cfg.get('universe_n', 1000))
    # v0.7: 보유·관심 티커는 공개 저장소에 적지 않고 비밀값 EXTRA_TICKERS(쉼표 구분)로 받는다(G17)
    extra = [x for x in os.environ.get('EXTRA_TICKERS', '').replace(' ', '').split(',') if x]
    must = [norm_t(t) for t in extra + list(cfg.get('must_include', []))]
    aliases = {norm_t(k): [int(c) for c in v] for k, v in (cfg.get('ticker_aliases') or {}).items()}
    started = time.time()
    today = dt.date.today().isoformat()

    tick = sec_json('https://www.sec.gov/files/company_tickers_exchange.json')
    rows = [tuple(r) for r in tick['data']]          # cik, name, ticker, exchange
    nt = load_nasdaq_trader()
    floats = latest_floats()
    log('SEC 종목', len(rows), '· Nasdaq Trader', len(nt), '· 유동 시가 있는 회사', len(floats))

    by_cik = {}
    for cik, name, t, ex in rows:
        if ex in (None, 'OTC'):
            continue
        t = norm_t(t)
        by_cik.setdefault(cik, []).append((cik, name, t, ex))
    cands = []
    for cik, lst in by_cik.items():
        pick = next((r for r in lst if r[2] in must), None) or next((r for r in lst if r[2] in nt and nt[r[2]]['etf'] != 'Y'), None) or lst[0]
        fl = floats.get(int(cik))
        if not fl:                                   # 새 CIK라 유동 시가 공시가 아직 없으면 옛 CIK 값(G25)
            fl = next((floats.get(c) for c in aliases.get(pick[2], []) if floats.get(c)), None)
        cands.append((pick, fl[0] if fl else None, pick[2] in must))
    cands.sort(key=lambda x: -(x[1] or 0))
    chosen, uni_rows, n_normal = [], [], 0
    for pick, fl, is_must in cands:
        if fl is None and not is_must:
            continue
        if n_normal >= int(N * 1.08) and not is_must:     # 제외될 몫(ETF·외국 발행인 등)을 생각해 8% 더 받는다
            continue
        chosen.append((pick, fl, is_must))
        if not is_must:
            n_normal += 1
    log('후보', len(chosen))
    yfpx = prices_yf([c[0][2] for c in chosen])
    checkpoint('running', done=0, total=len(chosen), prices=len(yfpx))

    results = []
    for i, (pick, fl, is_must) in enumerate(chosen):
        cik, name, t, ex = pick
        try:
            sub = sec_json('/submissions/CIK%010d.json' % int(cik)) or {}
            sic = sub.get('sic', '')
            forms = set((sub.get('filings', {}).get('recent', {}) or {}).get('form', [])[:200])
            why = exclude_reason(pick, nt.get(t), sic, forms)
            if why and not is_must:
                uni_rows.append(['US', t, name, cik, ex, fl or '', '', '제외', 'Y', why, '', today]); continue
            cf = sec_json('/api/xbrl/companyfacts/CIK%010d.json' % int(cik))
            for old_cik in aliases.get(t, []):
                if old_cik != int(cik):
                    cf = merge_facts(cf, sec_json('/api/xbrl/companyfacts/CIK%010d.json' % old_cik))
            if not cf:
                uni_rows.append(['US', t, name, cik, ex, fl or '', '', '제외', 'Y', 'XBRL 재무 없음', '', today]); continue
            px = yfpx.get(t) or yahoo_chart(t)
            if px and t in (cfg.get('share_basis') or {}):       # v0.7.3 종류주 예외(BRK-B 등): 주식 수 출처·배수 지정
                px = dict(px, share_basis=cfg['share_basis'][t])
            m = company_metrics(cf, px)
            if not is_must and str(sic)[:2] in ('65', '67') and reit_like(cf, m.get('bs_date')):
                uni_rows.append(['US', t, name, cik, ex, fl or '', '', '제외', 'Y', '리츠(투자부동산 50% 이상)', '', today]); continue
            if m.get('mcap') and fl and not (0.4 <= m['mcap'] / fl <= 25):     # 종류주 가격·주식 수가 안 맞으면(예: BRK) 밸류 칸 N/A
                for k in ('per_now', 'pbr_now', 'per_pct', 'pbr_pct', 'mcap', 'ev_ebit', 'div_per'):
                    m[k] = None
                m['val_note'] = '주식 수·가격 불일치(종류주) — 밸류 N/A'
            fin = is_financial(sic)
            try:
                vin = val_inputs(cf, m, sic, fin)
            except Exception as e:                           # 가치 재료는 점수와 별개 — 실패해도 점수는 계속
                vin = None; log('가치 재료 실패', t, repr(e)[:120])
            results.append({'pick': pick, 'float': fl, 'sic': str(sic), 'm': m, 'px': px, 'fin': fin, 'vin': vin})
        except Exception as e:
            log('실패', t, repr(e)[:160])
            uni_rows.append(['US', t, name, cik, ex, fl or '', '', '제외', 'Y', '수집 실패', '', today])
        if (i + 1) % 100 == 0:
            log('진행', i + 1, '/', len(chosen), '·', int(time.time() - started), '초 · 가격 받은 회사', sum(1 for r in results if r['px']))
            if (i + 1) % 300 == 0:
                checkpoint('running', done=i + 1, total=len(chosen))

    results.sort(key=lambda r: -(r['float'] or 0))
    keep, extra = [], []
    for r in results:
        if r['pick'][2] in must or len(keep) < N:
            keep.append(r)
        else:
            extra.append(r)
    results = keep
    log('수집', len(keep), '· 범위 밖으로 뺀 회사', len(extra))

    # 섹터 중앙값 ROE(v0.7.6: 평균 → 중앙값 통일, 일반: SIC 앞 2자리, 금융: 앞 2자리 = 은행 60·신용 61·증권 62·보험 63·64)
    # 섹터 표본이 모자라면 산업 대분류 → (일반 기업) 전체 중앙값으로 대체, PER·PBR도 중앙값(한국 Fund v0.7.6과 같은 방식)
    sc = dict({'value_pct': 0.3, 'val_zero': 0.8, 'shr_min': 0.4, 'nd_max': 3, 'q2_full': 1, 'q2_max': 5, 'g1_cagr_max': 0.10, 'min_judged': 7, 'max_empty_cats': 1}, **(cfg.get('score') or {}))
    groups, majors, all_gen, sper, spbr, mper, mpbr, sroa, mroa = {}, {}, [], {}, {}, {}, {}, {}, {}
    for r in results:
        r['major'] = '금융' if r['fin'] else major_sector_us(r['sic'])
        gk = ('F' if r['fin'] else 'G') + r['sic'][:2]; r['gkey'] = gk
        m = r['m']
        if m.get('roe') is not None:
            groups.setdefault(gk, []).append(m['roe']); majors.setdefault(r['major'], []).append(m['roe'])
            if not r['fin']: all_gen.append(m['roe'])
        if m.get('roa') is not None:
            sroa.setdefault(gk, []).append(m['roa']); mroa.setdefault(r['major'], []).append(m['roa'])
        if m.get('per_now') and m['per_now'] > 0:
            sper.setdefault(gk, []).append(m['per_now']); mper.setdefault(r['major'], []).append(m['per_now'])
        if m.get('pbr_now') and m['pbr_now'] > 0:
            spbr.setdefault(gk, []).append(m['pbr_now']); mpbr.setdefault(r['major'], []).append(m['pbr_now'])
    min_n = int(cfg.get('sector_min_n', 5))
    for r in results:
        g, mg = groups.get(r['gkey'], []), majors.get(r['major'], [])
        sroe = median(g) if len(g) >= min_n else (median(mg) if len(mg) >= min_n else (median(all_gen) if not r['fin'] and len(all_gen) >= min_n else None))
        pick_med = lambda sec, maj: median(sec.get(r['gkey'], [])) if len(sec.get(r['gkey'], [])) >= min_n else (median(maj.get(r['major'], [])) if len(maj.get(r['major'], [])) >= min_n else None)
        sp, sb = pick_med(sper, mper), pick_med(spbr, mpbr)
        r['flags'] = flags_of(r['m'], sroe, pick_med(sroa, mroa), r['fin'], sc['value_pct'])
        r['sector_n'] = len(g)
        r['J'] = judge(r['m'], sroe, r['fin'], sc['value_pct'], sc['shr_min'], sc['nd_max'], sp, sb)
        r['S'] = score_continuous(r['m'], sroe, r['fin'], sc, sp, sb)
        r['T'] = total(r['S'], 'financial' if r['fin'] else 'general', int(sc['min_judged']), int(sc['max_empty_cats']))
    # v0.7.4: 조건별 동종 중앙값(업종 → 대분류 → 같은 점수 종류 전체)으로 모르는 조건을 채워 순위용 총점 계산
    cm = {}
    for r in results:
        ty = 'F' if r['fin'] else 'G'
        for k, v in r['S'].items():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                for key in ('s:' + r['gkey'], 'm:' + ty + r['major'], 'a:' + ty):
                    cm.setdefault((key, k), []).append(v)
    for r in results:
        ty = 'F' if r['fin'] else 'G'
        def peer(k, r=r, ty=ty):
            for key in ('s:' + r['gkey'], 'm:' + ty + r['major'], 'a:' + ty):
                a = cm.get((key, k), [])
                if len(a) >= min_n:
                    return median(a)
            return None
        sf, filled = fill_na(r['S'], peer)
        typ = 'financial' if r['fin'] else 'general'
        tk = r['T']; tf = total(sf, typ, int(sc['min_judged']), int(sc['max_empty_cats']))
        r['Tk'], r['filled'] = tk, filled
        if len(filled) >= 2: r['flags'].append('추정점수')
        r['T'] = (tf[0], tk[1], tk[2], None if tk[3] is None else tf[3])
        px = r['px']
        r['listed_1y'] = (px['months'] >= 12) if px else None
    for typ in (True, False):
        el = sorted([r for r in results if r['fin'] == typ and r['T'][2] and r['T'][3] is not None and r['listed_1y'] is not False], key=lambda r: -r['T'][3])
        for k, r in enumerate(el):
            r['rank_pct'] = round((k + 1) / len(el) * 1000) / 10
        secs = {}
        for r in el:
            secs.setdefault(r['sic'][:2], []).append(r)
        for s, lst in secs.items():
            for k, r in enumerate(lst):
                r['sector_rank'] = '%d/%d' % (k + 1, len(lst))

    def f3(x):
        return 'N/A' if x is None else round(x, 3)
    out = []
    for rank, r in enumerate(sorted(results, key=lambda r: -(r['float'] or 0))):
        cik, name, t, ex = r['pick']; m = r['m']; J = r['J']; subs, judged, ok, tot = r['T']
        cats = [c[0] for c in CATS['financial' if r['fin'] else 'general']]
        sub = lambda nm: ('' if nm not in cats else ('N/A' if subs[cats.index(nm)] is None else subs[cats.index(nm)]))
        status = '판정 불가(상장 1년 미만)' if r['listed_1y'] is False else ('순위' if ok else '판정 부족')
        shr = (m['ret'][0] / m['nip3'][0]) if m.get('ret') and m['ret'][0] is not None and m.get('nip3') and m['nip3'][0] and m['nip3'][0] > 0 else None
        nde = (m['netdebt'] / m['ebitda']) if m.get('netdebt') is not None and m.get('ebitda') and m['ebitda'] > 0 else None
        notes = []
        if not r['px']: notes.append('가격 못 받음(PER·PBR N/A)')
        if m.get('val_note'): notes.append(m['val_note'])
        if m.get('eq_stale'): notes.append('자기자본 자료가 ' + m['eq_stale'] + '에서 멈춤 → ROE·PBR N/A')
        if m.get('shares_src') == 'wavg' and m.get('mcap'): notes.append('주식 수는 가중평균 기본주식수(대용)')
        rep = (m.get('bs_date') or '') + ' 기준(최근 10-K/10-Q)'
        out.append(['US', t, name, r['sic'][:2], '금융' if r['fin'] else '일반', status, tot if (tot is not None and r['listed_1y'] is not False) else '', r.get('rank_pct', ''), r.get('sector_rank', ''),
                    sub('수익성'), sub('이익의 질·재무'), sub('성장성'), sub('저평가'), sub('주주환원'), '%d/%d' % (judged, 4 if r['fin'] else 10)]
                   + [J.get(k, '') for k in ('P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2')] + [J.get(k, '') for k in ('S1', 'S2')] + [J.get(k, '') for k in ('F1', 'F2', 'F3', 'F4')]
                   + [f3(m.get('roe')), f3(m.get('per_now')), f3(m.get('pbr_now')), f3(m.get('per_pct')), f3(m.get('pbr_pct')), f3(nde), f3(shr),
                      'N/A' if m.get('rev_ttm') is None else round(m['rev_ttm']), 'N/A' if m.get('ni_ttm') is None else round(m['ni_ttm']),
                      'US-GAAP', rep, today, r['sector_n'], SCORING_VER + ' 점수(10점)·ROE·N/A 동종 중앙값', '; '.join(notes)]
                   + ['' if r['Tk'][3] is None else r['Tk'][3], '' if r['Tk'][3] is None else round(r['Tk'][3] + ((4 if r['fin'] else 10) - judged), 1), ','.join(r['filled'])]
                   + [('' if k not in r['S'] else ('N/A' if not isinstance(r['S'][k], (int, float)) else round(r['S'][k], 3))) for k in ('P1', 'P2', 'Q1', 'Q2', 'G1', 'G2', 'V1', 'V2', 'S1', 'S2', 'F1', 'F2', 'F3', 'F4')]
                   + [f3(m.get('ev_ebit')), f3(m.get('div_per')), f3(m.get('roa')), ','.join(r.get('flags', []))])
        uni_rows.append(['US', t, name, cik, ex, r['float'] or '', round(m['mcap']) if m.get('mcap') else '', rank + 1, '', '', 'Y' if r['listed_1y'] else ('N' if r['listed_1y'] is False else '?'), today])
    # 순위 행이 먼저 오게
    out.sort(key=lambda x: (x[5] != '순위', -(x[6] if isinstance(x[6], (int, float)) else -1)))
    os.makedirs('out', exist_ok=True)
    with open('out/us_scores.csv', 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh); w.writerow(SCORE_HEAD); w.writerows(out)
    with open('out/us_universe.csv', 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh); w.writerow(UNI_HEAD); w.writerows(uni_rows)
    with open('out/us_valinputs.csv', 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh); w.writerow(['market', 'code', 'as_of', 'data_json'])
        w.writerows([['US', r['pick'][2], today, json.dumps(r['vin'], ensure_ascii=False, separators=(',', ':'))] for r in results if r.get('vin')])
    n_rank = sum(1 for x in out if x[5] == '순위')
    diag = {r['pick'][2]: r['m'].get('diag') for r in results if r['pick'][2] in must}
    status = {'state': 'done', 'scoring_ver': SCORING_VER, 'finished_at': dt.datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%SZ'), 'diag': diag, 'as_of': today, 'scored': len(out), 'ranked': n_rank, 'excluded': sum(1 for u in uni_rows if u[8] == 'Y'),
              'with_price': sum(1 for r in results if r['px']), 'seconds': int(time.time() - started), 'log_tail': LOG[-30:]}
    json.dump(status, open('out/status.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    log('끝', json.dumps({k: v for k, v in status.items() if k != 'log_tail'}, ensure_ascii=False))

if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:                       # 실패해도 원인을 저장소에 남겨 확인할 수 있게
        import traceback
        os.makedirs('out', exist_ok=True)
        json.dump({'as_of': dt.date.today().isoformat(), 'error': repr(e)[:500], 'trace': traceback.format_exc()[-2000:], 'log_tail': LOG[-30:]},
                  open('out/status.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        raise
