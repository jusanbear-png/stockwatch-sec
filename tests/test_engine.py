"""v0.8.9j: 원본 엔진(engine/B_engine.py) selftest + shared/engine_cases.json 재현(JS 이식본과 같은 기대값) + 미국 가치 재료"""
import json, os, sys, unittest
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, '..', 'engine'))
sys.path.insert(0, os.path.join(HERE, '..'))
import B_engine as E          # 가져올 때 selftest가 돌고, 실패하면 AssertionError
import sec_scores as S
from test_core import make_cf, fact

class Engine(unittest.TestCase):
    def test_cases_reproduce(self):
        d = json.load(open(os.path.join(HERE, '..', 'shared', 'engine_cases.json'), encoding='utf-8'))
        self.assertEqual(d['engine'], E.ENGINE_VERSION)
        for c in d['cases']:
            delta = {k: ([tuple(x) for x in v] if k == 'tranches' else v) for k, v in c['delta'].items()}
            r, x = E.run_case(d['base'], delta), c['expect']
            self.assertEqual(r['status'], x['status'], c['name'])
            if x['status'] == 'ok':
                self.assertAlmostEqual(r['EV'], x['EV'], places=6)
                self.assertEqual(r['per_share']['status'], x['ps_status'])
                if x['per_share'] is not None:
                    self.assertAlmostEqual(r['per_share']['per_share'], x['per_share'], places=9)

class ValInputsUS(unittest.TestCase):
    def cf(self):
        cf = make_cf()
        g = cf['facts']['us-gaap']
        def add(c, f): g.setdefault(c, {'units': {'USD': []}})['units']['USD'].append(f)
        for i, y in enumerate(range(2016, 2026)):
            k = 1 + 0.1 * i; s, e = '%d-01-01' % y, '%d-12-31' % y
            add('IncomeTaxExpenseBenefit', fact(s, e, 30 * k))
            add('IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', fact(s, e, 140 * k))
            add('PaymentsToAcquirePropertyPlantAndEquipment', fact(s, e, 70 * k))
            add('InterestPaidNet', fact(s, e, 5.0))
        add('ShortTermInvestments', fact(None, '2026-09-30', 25, '10-Q', '2026-11-01', 'Q3'))
        return cf
    def test_keys_and_values(self):
        cf = self.cf()
        m = S.company_metrics(cf, {'price': 30, 'yearend': {}, 'months': 130})
        v = S.val_inputs(cf, m, '3674', False)
        for k in ('rev_ttm', 'oi_ttm', 'rev_a', 'oi_a', 'tax_a', 'pretax_a', 'cash', 'sti', 'debt', 'nci', 'shares', 'period_end', 'sic', 'cur'):
            self.assertIn(k, v)
        self.assertEqual(v['cur'], 'USD'); self.assertEqual(v['sic'], '3674')
        self.assertEqual(v['rev_a'][0], round(1000 * 1.9)); self.assertEqual(v['tax_a'][0], round(30 * 1.9))
        self.assertEqual(v['sti'], 25); self.assertEqual(v['nci'], 0); self.assertEqual(v['shares'], 10)
        self.assertEqual(v['period_end'], '2026-09-30')
        self.assertEqual(v['capex_ttm'], round(70 * 1.9))           # 분기 누적이 없으면 사업연도 값
        json.dumps(v)                                                  # CSV에 넣을 수 있음
    def test_oi_fallback(self):
        cf = self.cf(); del cf['facts']['us-gaap']['OperatingIncomeLoss']
        m = S.company_metrics(cf, {'price': 30, 'yearend': {}, 'months': 130})
        v = S.val_inputs(cf, m, '2834', False)
        self.assertEqual(v['oi_a'][0], round(140 * 1.9 + 5)); self.assertTrue(v['oi_note'])
        self.assertIsNotNone(v['oi_ttm'])
    def test_financial_and_share_mismatch(self):
        self.assertEqual(S.val_inputs({}, {}, '6021', True), {'v': 1, 'fin': True})
        cf = self.cf(); m = S.company_metrics(cf, {'price': 30, 'yearend': {}, 'months': 130})
        # v0.9.0: 가격(시가총액) 불일치 표시는 가치 재료 주식 수에 쓰지 않는다(가격 격벽)
        m['val_note'] = 'x'
        v = S.val_inputs(cf, m, '3674', False)
        self.assertEqual(v['shares'], None if not m.get('shares_now') else round(m['shares_now']))
        # 공시 주식 수가 가중평균의 1.5배를 넘게 다르면 보류 + 사유
        m2 = dict(m, shares_now=1000.0, shares_wavg_last=3000.0, shares_src='dei+wavg', share_classes=1)
        v2 = S.val_inputs(cf, m2, '3674', False)
        self.assertIsNone(v2['shares']); self.assertTrue(v2['shares_note'])
        # 종류주 여러 개면 합산 + 클래스 동등 가정 표시
        self.assertIn('클래스 동등', S.val_shares(dict(m2, shares_now=2900.0, share_classes=2))[1])

if __name__ == '__main__':
    unittest.main()
