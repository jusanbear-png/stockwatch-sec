import json, os, sys, tempfile, unittest, csv, shutil
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import sec_scores as S
from test_core import make_cf

class Main(unittest.TestCase):
    def test_full_run_with_fake_network(self):
        tmp = tempfile.mkdtemp(); cwd = os.getcwd()
        shutil.copy(os.path.join(cwd, 'config.json'), tmp)
        os.chdir(tmp); os.environ['SEC_EMAIL'] = 'me@example.com'; os.environ['EXTRA_TICKERS'] = 'GOOG'
        tick = {'fields': ['cik', 'name', 'ticker', 'exchange'], 'data': [
            [1, 'Alpha', 'AAA', 'Nasdaq'], [2, 'Beta Fund', 'BBB', 'NYSE'], [3, 'Gamma Bank', 'GGG', 'NYSE'], [4, 'Otc Co', 'OOO', 'OTC'],
            [5, 'Google', 'GOOGL', 'Nasdaq'], [5, 'Google', 'GOOG', 'Nasdaq'], [6, 'Foreign', 'FFF', 'NYSE']]}
        nas = 'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares\nAAA|Alpha Common|Q|N|N|100|N|N\nGOOG|Alphabet C|Q|N|N|100|N|N\nGOOGL|Alphabet A|Q|N|N|100|N|N\nFile Creation Time: x||||||\n'
        oth = 'ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol\nBBB|Beta ETF|P|BBB|Y|100|N|BBB\nGGG|Gamma Bank Common|N|GGG|N|100|N|GGG\nFFF|Foreign ADS|N|FFF|N|100|N|FFF\n'
        frame = {'data': [{'cik': 1, 'val': 5e9, 'end': '2026-06-30'}, {'cik': 2, 'val': 9e9, 'end': '2026-06-30'}, {'cik': 3, 'val': 3e9, 'end': '2026-06-30'}, {'cik': 6, 'val': 1e9, 'end': '2026-06-30'}]}
        sics = {1: '3571', 3: '6022', 5: '7370', 6: '3571', 2: '6726'}
        def fake(url, ua, accept_json=True, tries=3, min_gap=0.13):
            assert 'me@example.com' in ua or 'nasdaqtrader' in url or 'yahoo' in url
            if 'company_tickers_exchange' in url: return json.dumps(tick).encode()
            if 'nasdaqlisted' in url: return nas.encode()
            if 'otherlisted' in url: return oth.encode()
            if '/frames/' in url: return json.dumps(frame if 'CY2026Q2I' in url else {'data': []}).encode()
            if '/submissions/' in url:
                c = int(url.split('CIK')[1][:10]); forms = ['20-F', '6-K'] if c == 6 else ['10-K', '10-Q']
                return json.dumps({'sic': sics.get(c, ''), 'filings': {'recent': {'form': forms}}}).encode()
            if '/companyfacts/' in url: return json.dumps(make_cf()).encode()
            if 'yahoo' in url:
                return json.dumps({'chart': {'result': [{'meta': {'regularMarketPrice': 30.0}, 'timestamp': [1700000000 + 2600000 * i for i in range(30)], 'indicators': {'quote': [{'close': [20.0] * 30}]}}]}}).encode()
            raise AssertionError(url)
        S.http_get = fake
        S.prices_yf = lambda tickers: {}
        try:
            S.main()
            rows = list(csv.DictReader(open('out/us_scores.csv', encoding='utf-8')))
            uni = list(csv.DictReader(open('out/us_universe.csv', encoding='utf-8')))
            st = json.load(open('out/status.json', encoding='utf-8'))
        finally:
            os.chdir(cwd)
        codes = {r['code']: r for r in rows}
        self.assertIn('AAA', codes); self.assertIn('GGG', codes); self.assertIn('GOOG', codes, '보유 종목은 유동 시가가 없어도 포함, GOOGL 대신 GOOG')
        self.assertNotIn('BBB', codes); self.assertNotIn('FFF', codes); self.assertNotIn('OOO', codes)
        self.assertEqual(codes['GGG']['type'], '금융')
        self.assertTrue(any(u['code'] == 'BBB' and u['exclude_reason'] == 'ETF' for u in uni))
        self.assertTrue(any(u['code'] == 'FFF' and '외국' in u['exclude_reason'] for u in uni))
        self.assertEqual(st['scored'], 3)
        self.assertEqual(rows[0]['market'], 'US')

if __name__ == '__main__':
    unittest.main()
