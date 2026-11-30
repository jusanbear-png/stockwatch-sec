"""한·미 점수식 일치 시험: shared/parity_cases.json 기대값과 미국 score_continuous 결과 비교(한국 쪽은 apps-script/test/parity.test.js)"""
import json, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import sec_scores as S

class Parity(unittest.TestCase):
    def test_cases(self):
        P = json.load(open(os.path.join(os.path.dirname(__file__), '..', 'shared', 'parity_cases.json'), encoding='utf-8'))
        for t in P['cases']:
            m = dict(t['m']); m['nip3'] = m.pop('ni')
            sroe = S.median(t['sector_roe_samples']) if 'sector_roe_samples' in t else t['sector_roe']
            if 'sector_roe_samples' in t: self.assertAlmostEqual(sroe, t['sector_roe'], places=6, msg=t['name'] + ' sector_roe')
            got = S.score_continuous(m, sroe, False, P['cfg'], t['sec_per'], t['sec_pbr'])
            for k, e in t['expect'].items():
                if e == 'N/A': self.assertNotIsInstance(got[k], (int, float), t['name'] + ' ' + k)
                else: self.assertAlmostEqual(got[k], e, places=3, msg=t['name'] + ' ' + k)
