import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import sec_scores as S

def fact(start, end, val, form='10-K', filed='2026-02-01', fp='FY'):
    d = {'end': end, 'val': val, 'form': form, 'filed': filed, 'fp': fp, 'accn': 'a-' + end + form}
    if start:
        d['start'] = start
    return d

def make_cf(div_zero=False):
    """매년 매출 10% 성장, 순이익 흑자, 순현금. 회계연도 = 달력 연도. 2026년 9개월 누적 있음."""
    g = {}
    def add(c, f):
        g.setdefault(c, {'units': {'USD': []}})['units']['USD'].append(f)
    for i, y in enumerate(range(2016, 2026)):
        k = 1 + 0.1 * i
        s, e = '%d-01-01' % y, '%d-12-31' % y
        add('Revenues', fact(s, e, 1000 * k))
        add('OperatingIncomeLoss', fact(s, e, 200 * k))
        add('NetIncomeLoss', fact(s, e, 100 * k))
        add('ProfitLoss', fact(s, e, 110 * k))
        add('NetCashProvidedByUsedInOperatingActivities', fact(s, e, 150 * k))
        add('DepreciationDepletionAndAmortization', fact(s, e, 50 * k))
        if not div_zero:
            add('PaymentsOfDividendsCommonStock', fact(s, e, 40 * k))
            add('PaymentsForRepurchaseOfCommonStock', fact(s, e, 20 * k))
        add('StockholdersEquity', fact(None, e, 800 * k))
        add('CashAndCashEquivalentsAtCarryingValue', fact(None, e, 300))
        add('LongTermDebt', fact(None, e, 100))
    # 9개월 누적(올해 가속: +30%, 작년 +10%, 재작년 +5%)
    for (y, rev) in ((2026, 1560), (2025, 1200), (2024, 1090), (2023, 1040)):
        s, e = '%d-01-01' % y, '%d-09-30' % y
        add('Revenues', fact(s, e, rev, '10-Q', '%d-11-01' % y, 'Q3'))
        add('NetIncomeLoss', fact(s, e, rev / 10, '10-Q', '%d-11-01' % y, 'Q3'))
        add('OperatingIncomeLoss', fact(s, e, rev / 5, '10-Q', '%d-11-01' % y, 'Q3'))
        add('DepreciationDepletionAndAmortization', fact(s, e, rev / 20, '10-Q', '%d-11-01' % y, 'Q3'))
    add('StockholdersEquity', fact(None, '2026-09-30', 2000, '10-Q', '2026-11-01', 'Q3'))
    add('CashAndCashEquivalentsAtCarryingValue', fact(None, '2026-09-30', 400, '10-Q', '2026-11-01', 'Q3'))
    add('LongTermDebt', fact(None, '2026-09-30', 50, '10-Q', '2026-11-01', 'Q3'))
    dei = {'EntityCommonStockSharesOutstanding': {'units': {'shares': [
        {'end': '%d-01-31' % (y + 1), 'val': 10.0, 'form': '10-K', 'accn': 'x%d' % y} for y in range(2016, 2026)] + [
        {'end': '2026-10-20', 'val': 6.0, 'form': '10-Q', 'accn': 'q1'}, {'end': '2026-10-20', 'val': 4.0, 'form': '10-Q', 'accn': 'q1'}]}}}
    return {'facts': {'us-gaap': g, 'dei': dei}}

class Core(unittest.TestCase):
    def test_fys(self):
        self.assertEqual(S.fiscal_year_ends(make_cf())[:3], ['2025-12-31', '2024-12-31', '2023-12-31'])

    def test_ttm(self):
        cf = make_cf(); fys = S.fiscal_year_ends(cf)
        d = S.durations(cf, S.C['rev'])
        t = S.ttm_series(d, fys)
        self.assertAlmostEqual(t[0], 1900 + 1560 - 1200)
        self.assertAlmostEqual(t[1], 1800 + 1200 - 1090)
        self.assertAlmostEqual(t[2], 1700 + 1090 - 1040)

    def test_shares_sum_classes(self):
        sh = S.shares_series(make_cf())
        self.assertEqual(sh['2026-10-20'], 10.0)

    def test_metrics_and_judge(self):
        cf = make_cf()
        # 해마다 PER 20배가 되도록 연말 가격 = 20 × 순이익 ÷ 10주, 지금은 PER 15배
        ye = {'%d-12' % y: 20 * 100 * (1 + 0.1 * (y - 2016)) / 10 for y in range(2016, 2026)}
        ni_ttm = 190 + 156 - 120
        px = {'price': 15 * ni_ttm / 10, 'yearend': ye, 'months': 130}
        m = S.company_metrics(cf, px)
        self.assertAlmostEqual(m['ni_ttm'], ni_ttm)
        self.assertAlmostEqual(m['per_now'], 15)
        self.assertEqual(m['per_pct'], 0.0)
        self.assertEqual(m['debt_now'], 50); self.assertEqual(m['cash_now'], 400)
        J = S.judge(m, 0.05, False)
        self.assertEqual(J, {'P1': 1, 'P2': 1, 'Q1': 1, 'Q2': 1, 'G1': 1, 'G2': 1, 'V1': 1, 'V2': 1, 'S1': 1, 'S2': 1})
        subs, judged, ok, tot = S.total(J, 'general')
        self.assertTrue(ok); self.assertEqual(tot, 10); self.assertEqual(judged, 10)   # v0.7.3: 10점 만점

    def test_stale_equity_not_used(self):
        """v0.8.9h: 자기자본 태그가 옛날에 멈추면(예: 2019년) 그 값으로 ROE·PBR을 만들지 않는다"""
        cf = make_cf()
        eqs = cf['facts']['us-gaap']['StockholdersEquity']['units']['USD']
        cf['facts']['us-gaap']['StockholdersEquity']['units']['USD'] = [x for x in eqs if x['end'] <= '2019-12-31']
        m = S.company_metrics(cf, {'price': 30, 'yearend': {}, 'months': 10})
        self.assertIsNone(m['eq_now']); self.assertIsNone(m['roe']); self.assertIsNone(m['pbr_now'])
        self.assertEqual(m['eq_stale'], '2019-12-31')
        self.assertEqual(m['bs_date'], '2026-09-30')
        self.assertEqual(m['cash_now'], 400)

    def test_equity_fallback_tag(self):
        """v0.8.9h: StockholdersEquity가 없으면 총자본(비지배 포함) 태그로 이어 쓴다"""
        cf = make_cf()
        g = cf['facts']['us-gaap']
        eqs = g.pop('StockholdersEquity')['units']['USD']
        g['StockholdersEquity'] = {'units': {'USD': [x for x in eqs if x['end'] <= '2019-12-31']}}
        g['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'] = {'units': {'USD': [x for x in eqs if x['end'] > '2019-12-31']}}
        m = S.company_metrics(cf, {'price': 30, 'yearend': {}, 'months': 10})
        self.assertEqual(m['eq_now'], 2000); self.assertNotIn('eq_stale', m)

    def test_reit_like(self):
        cf = make_cf()
        g = cf['facts']['us-gaap']
        g['Assets'] = {'units': {'USD': [fact(None, '2026-09-30', 1000, '10-Q')]}}
        g['RealEstateInvestmentPropertyNet'] = {'units': {'USD': [fact(None, '2026-09-30', 700, '10-Q')]}}
        self.assertTrue(S.reit_like(cf, '2026-09-30'))
        g['RealEstateInvestmentPropertyNet'] = {'units': {'USD': [fact(None, '2026-09-30', 100, '10-Q')]}}
        self.assertFalse(S.reit_like(cf, '2026-09-30'))

    def test_shares_fallback(self):
        cf = make_cf(); del cf['facts']['dei']['EntityCommonStockSharesOutstanding']
        cf['facts']['us-gaap']['WeightedAverageNumberOfSharesOutstandingBasic'] = {'units': {'shares': [
            {'start': '%d-01-01' % y, 'end': '%d-12-31' % y, 'val': 10.0, 'form': '10-K', 'filed': '2026-02-01'} for y in range(2016, 2026)] + [
            {'start': '2026-07-01', 'end': '2026-09-30', 'val': 10.0, 'form': '10-Q', 'filed': '2026-11-01'}]}}
        ye = {'%d-12' % y: 20 * 100 * (1 + 0.1 * (y - 2016)) / 10 for y in range(2016, 2026)}
        m = S.company_metrics(cf, {'price': 15 * 226 / 10, 'yearend': ye, 'months': 130})
        self.assertEqual(m['shares_src'], 'wavg'); self.assertAlmostEqual(m['per_now'], 15); self.assertEqual(m['per_pct'], 0.0)

    def test_normalize_shares_after_split(self):
        sh = {'2021-12-31': 100.0, '2022-12-31': 2000.0, '2023-12-31': 2010.0, '2020-12-31': 1980.0}
        out = S.normalize_shares(sh, [('2022-07-18', 20.0)])
        self.assertEqual(out['2021-12-31'], 2000.0)      # 분할 전 기준 값만 20배
        self.assertEqual(out['2020-12-31'], 1980.0)      # 이미 분할 후 기준(재작성)인 값은 그대로
        self.assertEqual(out['2023-12-31'], 2010.0)

    def test_no_price(self):
        m = S.company_metrics(make_cf(), None)
        J = S.judge(m, None, False)
        self.assertEqual(J['V1'], 'N/A'); self.assertEqual(J['P2'], 'N/A')
        subs, judged, ok, tot = S.total(J, 'general')
        self.assertEqual(judged, 7); self.assertTrue(ok)   # v0.7.3: 판정 7개·빈 분류 1개(저평가)까지는 순위 자격

    def test_zero_return(self):
        m = S.company_metrics(make_cf(div_zero=True), None)
        J = S.judge(m, None, False)
        self.assertEqual(J['S1'], 0); self.assertEqual(J['S2'], 0)

    def test_financial(self):
        self.assertTrue(S.is_financial('6022')); self.assertFalse(S.is_financial('6798')); self.assertFalse(S.is_financial(''))
        J = S.judge(S.company_metrics(make_cf(), None), 0.05, True)
        self.assertEqual(set(J), {'F1', 'F2', 'F3', 'F4'})

    def test_exclude(self):
        nt = {'name': 'Apple Inc. - Common Stock', 'etf': 'N', 'test': 'N', 'fin_status': 'N'}
        r = (320193, 'Apple', 'AAPL', 'Nasdaq')
        self.assertEqual(S.exclude_reason(r, nt, '3571', {'10-K'}), '')
        self.assertEqual(S.exclude_reason(r, None, '3571', {'10-K'}), '거래소 목록에 없음(장외 등)')
        self.assertEqual(S.exclude_reason(r, dict(nt, etf='Y'), '', set()), 'ETF')
        self.assertEqual(S.exclude_reason(r, nt, '6798', {'10-K'}), '리츠')
        self.assertEqual(S.exclude_reason(r, nt, '3571', {'20-F', '6-K'}), '외국 발행인(20-F·40-F)')
        self.assertTrue(S.exclude_reason(r, dict(nt, name='Foo Corp 6.5% Preferred'), '', {'10-K'}))

    def test_yahoo_split_unadjust(self):
        import calendar, datetime as dt
        ts = [calendar.timegm(dt.date(2023, 12, 1).timetuple()), calendar.timegm(dt.date(2025, 12, 1).timetuple())]
        split_t = calendar.timegm(dt.date(2024, 6, 10).timetuple())
        ch = {'chart': {'result': [{'meta': {'regularMarketPrice': 120}, 'timestamp': ts, 'indicators': {'quote': [{'close': [50.0, 110.0]}]},
               'events': {'splits': {str(split_t): {'date': split_t, 'numerator': 10, 'denominator': 1}}}}]}}
        y = S.yahoo_yearend(ch)
        self.assertEqual(y['yearend']['2023-12'], 50.0)     # 가격은 분할 반영 값 그대로
        self.assertEqual(y['splits'], [('2024-06-10', 10.0)])
        self.assertEqual(y['price'], 120)

if __name__ == '__main__':
    unittest.main()


class V07(unittest.TestCase):
    def test_merge_facts_adds_old_cik_history(self):
        new = {'facts': {'us-gaap': {'Revenues': {'units': {'USD': [{'accn': 'n1', 'end': '2026-09-30', 'start': '2026-07-01', 'val': 5}]}}}}}
        old = {'facts': {'us-gaap': {'Revenues': {'units': {'USD': [{'accn': 'o1', 'end': '2025-12-31', 'start': '2025-01-01', 'val': 20}]}}},
                         'dei': {'EntityCommonStockSharesOutstanding': {'units': {'shares': [{'accn': 'o1', 'end': '2026-02-01', 'val': 7}]}}}}}
        m = S.merge_facts(new, old)
        self.assertEqual(len(m['facts']['us-gaap']['Revenues']['units']['USD']), 2)
        self.assertIn('dei', m['facts'])
        self.assertEqual(len(S.merge_facts(m, old)['facts']['us-gaap']['Revenues']['units']['USD']), 2, '중복은 다시 넣지 않음')


class V073(unittest.TestCase):
    SC = {'value_pct': 0.3, 'val_zero': 0.8, 'shr_min': 0.4, 'nd_max': 3, 'q2_full': 1, 'q2_max': 5, 'g1_cagr_max': 0.10}
    def base(self, **o):
        m = {'nip3': [10, -5, 10], 'roe': 0.06, 'cfo_years': 5, 'cfo_sum': 80, 'ni_sum': 100, 'netdebt': 30, 'oi_ttm': 10, 'ebitda': 10,
             'rev3': [133.1, 100], 'rev_ttm': 110, 'rev_ttm1': 100, 'rev_ttm2': 95, 'per_pct': 0.55, 'pbr_pct': None, 'per_now': 10, 'pbr_now': 0.9,
             'ret': [4, 4, 2]}
        m.update(o); return m
    def test_continuous_matches_kr_formula(self):
        S2 = S.score_continuous(self.base(), 0.12, False, self.SC, sec_per=12, sec_pbr=1.0)
        self.assertAlmostEqual(S2['P1'], 2 / 3)
        self.assertAlmostEqual(S2['P2'], 0.5)                 # 0.06 / 0.12
        self.assertAlmostEqual(S2['Q1'], 0.8)
        self.assertAlmostEqual(S2['Q2'], 0.5)                 # 3배: (5-3)/(5-1)
        self.assertAlmostEqual(S2['G1'], 1.0, places=6)       # CAGR 10%
        self.assertAlmostEqual(S2['G2'], 0.5 + (0.1 - (100 / 95 - 1)) / 0.10 * 0.5)
    def test_g2_and_value_fallback(self):
        S2 = S.score_continuous(self.base(rev_ttm=104, rev_ttm1=100, rev_ttm2=98, nip3=[-5, 10, 10]), None, False, self.SC, sec_pbr=1.0)
        g_now, g_prev = 0.04, 100 / 98 - 1
        self.assertAlmostEqual(S2['G2'], 0.5 + min(0.5, (g_now - g_prev) / 0.10 * 0.5))
        self.assertAlmostEqual(S2['V1'], (0.8 - 0.55) / 0.5)   # 역사 백분위
        self.assertAlmostEqual(S2['V2'], (1.2 - 0.9) / 0.4)    # 표본 부족 → 업종 중앙값 폴백
        self.assertEqual(S2['P2'], 'N/A')
        self.assertEqual(S2['S1'], 'N/A', '최근 연도 적자 + 환원 있음 → 모름')
        self.assertEqual(S.score_continuous(self.base(ret=[0, 0, 0], nip3=[-5, 10, 10]), None, False, self.SC)['S1'], 0, '적자 + 무환원 → 0')
    def test_total_and_financial(self):
        subs, judged, ok, tot = S.total({'P1': 1, 'P2': 0.5, 'Q1': 'N/A', 'Q2': 'N/A', 'G1': 1, 'G2': 0, 'V1': 0.5, 'V2': 'N/A', 'S1': 1, 'S2': 0.5}, 'general')
        self.assertEqual((judged, ok, tot), (7, True, 4.5), '판정 7개·빈 분류 1개 → 순위 자격')
        self.assertFalse(S.total({'F1': 1, 'F2': 'N/A', 'F3': 'N/A', 'F4': 1}, 'financial')[2], '금융은 3개 이상 + 빈 분류 0')
    def test_shares_merge_and_major(self):
        self.assertEqual(S.major_sector_us('2834'), '바이오·헬스케어'); self.assertEqual(S.major_sector_us('3674'), '반도체·IT')
        self.assertEqual(S.major_sector_us('6022'), '금융'); self.assertEqual(S.major_sector_us('6798'), '건설·운송·인프라')


class V074(unittest.TestCase):
    def test_fill_na(self):
        sf, filled = S.fill_na({'P1': 1, 'P2': 'N/A', 'Q2': 'N/A'}, lambda k: 0.6 if k == 'P2' else None)
        self.assertEqual(filled, ['P2']); self.assertEqual(sf['P2'], 0.6); self.assertEqual(sf['Q2'], 'N/A')
    def test_head_len(self):
        self.assertEqual(len(S.SCORE_HEAD), 65)

class V089i(unittest.TestCase):
    def test_value_both(self):
        self.assertEqual(S.judge_value(0.1, 15, 10, 0.3), 0)      # 자기 과거는 싸도 업종보다 비싸면 0
        self.assertEqual(S.judge_value(0.1, 9, 10, 0.3), 1)
        self.assertEqual(S.judge_value(None, 8, 10, 0.3), 1)      # 과거 표본 없으면 업종 15% 할인 보조 기준
        self.assertEqual(S.judge_value(None, None, None, 0.3), 'N/A')
        self.assertAlmostEqual(S.score_value(0.1, 15, 10, 0.3, 0.8), 0.0)
    def test_flags(self):
        f = S.flags_of({'ni_ttm': 120, 'oi_ttm': 100, 'per_pct': 0.1, 'pbr_pct': 0.8, 'roe': 0.3, 'roa': 0.02}, 0.1, 0.05, False)
        self.assertEqual(f, ['영업외이익', '이익정점의심', '레버리지ROE'])
        self.assertEqual(S.flags_of({'ni_ttm': 120, 'oi_ttm': 100}, 0.1, 0.05, True), [])   # 금융은 영업외이익·레버리지 배지 없음
    def test_ev_ebit_and_div_per(self):
        cf = make_cf()
        ye = {'%d-12' % y: 20 * 100 * (1 + 0.1 * (y - 2016)) / 10 for y in range(2016, 2026)}
        m = S.company_metrics(cf, {'price': 30, 'yearend': ye, 'months': 130})
        self.assertAlmostEqual(m['ev_ebit'], (300 + (50 - 400)) / m['oi_ttm'])
        self.assertAlmostEqual(m['div_per'], 300 / (40 * 1.9))
