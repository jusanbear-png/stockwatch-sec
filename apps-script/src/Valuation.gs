/**
 * 종목감시 v0.9.0 — 자동 가격밴드(프로젝트 지침 가치 모듈 B1~B7 방식 · 정의판 10 정합)
 *
 * 종목 상세를 열면 계산해서 "시나리오별 가격밴드" 칸에 보여 준다(시트 valuation 직접 입력은 선택 사항).
 *  - 모형: FCFF(영업가치 → 지분가치 → 주당가치). 계산식은 engine/B_engine.py(B_engine 1.0.0)를 그대로 옮긴 VEng.
 *    shared/engine_cases.json(원본 엔진이 만든 기대값)과 일치 시험(valuation.test.js).
 *  - 가격 격벽(B 실행 규약 ②): 현재가·시가총액은 계산 입력이 아니다. 현재가는 계산이 끝난 뒤 "범위 대비 위치"에만 쓴다.
 *  - 기준 시나리오 1개 + 이름 붙인 대안 시나리오. 범위 = 계산된 값의 최소~최대(확률 구간·보장된 하한 아님, 확률 가중 없음).
 *  - 금융업은 가치평가 미지원(P8) → 보류 안내.
 *  - 자동 가정은 회사별 가이던스·수주잔고 같은 근거가 없어 "근거 약함"으로 표시한다(실행 규약 ⑤).
 *
 * 재료: 한국 = 상세를 열 때 DART에서 그 회사만 받아 val_inputs 탭에 저장(30일·새 보고서 전까지 재사용)
 *       미국 = GitHub(sec_scores.py)가 만든 us_valinputs.csv → "⑩ 미국 점수 가져오기" 때 val_inputs_us 탭
 */

// ============================================================
// 1. 엔진(B_engine 1.0.0 JS 이식본) — 함수 이름·식·상태 문구는 원본과 같다
// ============================================================
var VEng = (function () {
  var VERSION = '1.0.0';
  function finite() { for (var i = 0; i < arguments.length; i++) { var x = arguments[i]; if (typeof x !== 'number' || !isFinite(x)) return false; } return true; }
  function isNumK(k) { return typeof k === 'number'; }

  function discFactors(times, k) {
    if (isNumK(k)) return times.map(function (t) { return Math.pow(1 + k, t); });
    if (k.length !== times.length) throw new Error('구간별 k 길이 불일치');
    var out = [], acc = 1.0, prev = 0.0;
    for (var i = 0; i < times.length; i++) {
      if (times[i] < prev) throw new Error('times 오름차순 아님');
      acc *= Math.pow(1 + k[i], times[i] - prev);
      prev = times[i];
      out.push(acc);
    }
    return out;
  }
  function dfAt(t, times, k) {
    if (isNumK(k)) return Math.pow(1 + k, t);
    var acc = 1.0, prev = 0.0;
    for (var i = 0; i < times.length; i++) {
      if (times[i] >= t) return acc * Math.pow(1 + k[i], t - prev);
      acc *= Math.pow(1 + k[i], times[i] - prev);
      prev = times[i];
    }
    return acc * Math.pow(1 + k[k.length - 1], t - prev);
  }
  function driversPath(rev0, g, margin, tax, s2c, J) {
    var rev = [], N = [], Js = [], r = rev0;
    for (var t = 0; t < g.length; t++) {
      var rn = r * (1 + g[t]);
      rev.push(rn);
      N.push(rn * margin[t] * (1 - tax[t]));
      if (J !== null && J !== undefined) Js.push(J[t]);
      else if (s2c) Js.push((rn - r) / s2c);
      else throw new Error('J 또는 s2c 필요');
      r = rn;
    }
    return { rev: rev, N: N, J: Js };
  }
  function terminalFcff(N_H, J_H, roic_T, g_T, k) {
    if (!finite(N_H, J_H, roic_T, g_T, k) || roic_T <= 0) return { status: 'calculation_undefined', why: '비유한 입력 또는 ROIC_T ≤ 0' };
    if (k <= g_T) return { status: 'calculation_undefined', why: 'k ≤ g_T' };
    var RR = g_T / roic_T, N1 = N_H + roic_T * J_H;
    if (N1 <= 0 || !(RR >= 0 && RR < 1)) return { status: 'calculation_undefined', why: 'N_{H+1} ≤ 0 또는 RR_T ∉ [0,1)' };
    var CF1 = N1 * (1 - RR);
    return { status: 'ok', N_H1: N1, RR_T: RR, CF_H1: CF1, TV_H: CF1 / (k - g_T), transition: Math.abs(J_H - RR * N_H) > 1e-9 * Math.max(1.0, Math.abs(N_H)) };
  }
  function pvValue(cf, times, k, tv, t_H) {
    var dfs = discFactors(times, k), pvCf = 0;
    for (var i = 0; i < cf.length; i++) pvCf += cf[i] / dfs[i];
    var pvTv = tv / dfAt(t_H, times, k), tot = pvCf + pvTv;
    return { value: tot, pv_explicit: pvCf, pv_terminal: pvTv, terminal_share: tot ? pvTv / tot : NaN };
  }
  function equityBridgeFcff(EV, b) {
    b = b || {};
    return EV + (b.nonop || 0) - (b.debt || 0) - (b.lease || 0) - (b.nci || 0) - (b.pref || 0);
  }
  function tsmClosedForm(E, S, tranches) {
    if (!finite(E, S) || S <= 0) return { status: 'calculation_undefined', why: 'S ≤ 0 또는 비유한' };
    if (E <= 0) return { status: 'calculation_undefined', why: '지분가치 ≤ 0 — 주당가치 보류, 총액만 표시' };
    var tr = (tranches || []).slice().sort(function (a, b) { return a[1] - b[1]; });
    for (var m = tr.length; m >= 0; m--) {
      var inc = tr.slice(0, m), exc = tr.slice(m), sNK = 0, sN = 0;
      inc.forEach(function (x) { sNK += x[0] * x[1]; sN += x[0]; });
      var P = (E + sNK) / (S + sN);
      if (inc.every(function (x) { return x[1] < P; }) && exc.every(function (x) { return x[1] >= P; })) {
        var shares = S;
        inc.forEach(function (x) { shares += x[0] * (1 - x[1] / P); });
        return { status: 'ok', per_share: P, diluted_shares: shares, itm_tranches: m, check_residual: Math.abs(E / shares - P) };
      }
    }
    return { status: 'not_solved', why: '일관 포함 집합 없음' };
  }
  function allSharesLower(E, S, tranches, rsu) {
    var n = 0; (tranches || []).forEach(function (x) { n += x[0]; });
    return E / (S + (rsu || 0) + n);
  }
  function runFcff(p) {
    var path = driversPath(p.rev0, p.g, p.margin, p.tax, p.s2c, p.J);
    var cf = path.N.map(function (n, i) { return n - path.J[i]; });
    var kH = isNumK(p.k) ? p.k : p.k[p.k.length - 1];
    var term = terminalFcff(path.N[path.N.length - 1], path.J[path.J.length - 1], p.roic_T, p.g_T, kH);
    var out = { engine: VERSION, path: path, fcf: cf, terminal: term };
    if (term.status !== 'ok') {
      out.pv_explicit_only = pvValue(cf, p.times, p.k, 0.0, p.t_H).pv_explicit;
      out.status = 'partial';
      return out;
    }
    var v = pvValue(cf, p.times, p.k, term.TV_H, p.t_H);
    var E = equityBridgeFcff(v.value, p.bridge);
    var S = p.S + (p.rsu || 0);
    var tsm = tsmClosedForm(E, S, p.tranches || []);
    out.status = 'ok'; out.EV = v.value; out.terminal_share = v.terminal_share; out.equity = E; out.per_share = tsm;
    out.per_share_lower = E > 0 ? allSharesLower(E, p.S, p.tranches || [], p.rsu || 0) : null;
    return out;
  }
  function runCase(base, delta) {
    var q = {};
    Object.keys(base).forEach(function (k) { q[k] = base[k]; });
    Object.keys(delta || {}).forEach(function (k) { q[k] = delta[k]; });
    return runFcff(q);
  }
  return { VERSION: VERSION, discFactors: discFactors, dfAt: dfAt, driversPath: driversPath, terminalFcff: terminalFcff, pvValue: pvValue,
    equityBridgeFcff: equityBridgeFcff, tsmClosedForm: tsmClosedForm, allSharesLower: allSharesLower, runFcff: runFcff, runCase: runCase };
})();

// ============================================================
// 2. 공표 위험 입력·업종 표(근거·기준일 고정). 설정 탭에 같은 키를 적으면 그 값이 우선(예: VAL_RF_KR 0.04)
// ============================================================
var VAL_RISK = {
  asof: '2026-12-02', H: 5,
  US: { rf: 0.0496, erp: 0.0462, taxm: 0.25, gT: 0.025,
    rf_src: '미 국채 10년물 4.96%(Damodaran 내재 ERP 계산 기준, 2026-12-01)',
    erp_src: 'Damodaran 내재 ERP 4.62%(2026-12-01, 지난 12개월·조정 배당 기준)',
    taxm_src: '연방 21% + 주세 평균 약 4%(추정)',
    gT_src: '장기 명목 성장 2.5%(물가 목표 2% 수준 + 실질 일부, 추정)' },
  KR: { rf: 0.0393, erp: 0.0503, taxm: 0.275, gT: 0.02,
    rf_src: '국고채 10년물 3.930%(2026-12-02 종가, 금융투자협회)',
    erp_src: '미국 내재 ERP 4.62% − 미국 국가위험 0.23% + 한국 국가위험 0.64%(Damodaran 2026-01 국가표)',
    taxm_src: '법인세 최고세율 25%(법인세법 제55조, 2026 사업연도부터) + 지방소득세 2.5%',
    gT_src: '장기 명목 성장 2.0%(한국은행 물가 목표 2%, 실질 성장 0 가정 — 추정)' }
};

/** Damodaran 2026-01 미국 업종 자료: [무차입 베타(현금 보정), 시가 D/E, 매출÷투하자본]. 한국에도 같은 업종 값을 쓴다(근거 약함). */
var VAL_DMD_ASOF = 'Damodaran 미국 업종 자료 2026-01(베타·D/E·매출/투하자본)';
// 지침 B5 사이클 산업 예시(메모리·반도체 장비·화학·해운·철강)를 업종표 이름으로 옮긴 목록(해석)
var VAL_CYCLE = ['Semiconductor', 'Semiconductor Equip', 'Chemical (Basic)', 'Steel', 'Metals & Mining', 'Shipbuilding & Marine',
  'Oil/Gas (Integrated)', 'Oil/Gas (Production and Exploration)', 'Oilfield Svcs/Equip.', 'Paper/Forest Products', 'Coal & Related Energy'];
var VAL_DMD = {
  'Advertising': [1.01, 0.4020, 3.85], 'Aerospace/Defense': [0.87, 0.1556, 2.74], 'Air Transport': [0.76, 0.9117, 1.80],
  'Apparel': [0.79, 0.3129, 1.77], 'Auto & Truck': [1.31, 0.1970, 1.08], 'Auto Parts': [1.13, 0.4146, 2.39],
  'Beverage (Alcoholic)': [0.63, 0.4334, 0.79], 'Beverage (Soft)': [0.58, 0.2059, 1.54], 'Broadcasting': [0.32, 0.8585, 1.28],
  'Building Materials': [0.96, 0.2600, 2.06], 'Business & Consumer Services': [0.81, 0.1972, 2.80], 'Cable TV': [0.36, 1.4694, 0.74],
  'Chemical (Basic)': [0.64, 0.9935, 1.49], 'Chemical (Specialty)': [0.82, 0.2988, 1.11], 'Coal & Related Energy': [1.18, 0.0714, 1.29],
  'Computer Services': [0.96, 0.2510, 5.19], 'Computers/Peripherals': [1.32, 0.0462, 3.62], 'Construction Supplies': [1.05, 0.1762, 1.45],
  'Diversified': [0.84, 0.1555, 0.68], 'Drugs (Biotechnology)': [1.08, 0.1304, 0.82], 'Drugs (Pharmaceutical)': [0.92, 0.1454, 1.11],
  'Education': [0.72, 0.2438, 1.63], 'Electrical Equipment': [1.19, 0.1200, 2.03], 'Electronics (Consumer & Office)': [0.93, 0.0580, 5.57],
  'Electronics (General)': [0.94, 0.1101, 2.38], 'Engineering/Construction': [1.14, 0.1401, 4.36], 'Entertainment': [0.76, 0.1591, 1.39],
  'Environmental & Waste Services': [0.82, 0.2145, 2.30], 'Farming/Agriculture': [0.85, 0.5185, 1.48], 'Food Processing': [0.47, 0.4373, 1.71],
  'Food Wholesalers': [0.65, 0.4697, 7.71], 'Furn/Home Furnishings': [0.65, 0.4233, 1.96], 'Green & Renewable Energy': [0.47, 1.1311, 0.20],
  'Healthcare Products': [0.86, 0.1279, 1.48], 'Healthcare Support Services': [0.74, 0.3543, 11.75], 'Heathcare Information and Technology': [1.02, 0.1574, 1.25],
  'Homebuilding': [0.85, 0.2134, 1.42], 'Hospitals/Healthcare Facilities': [0.56, 0.5992, 1.95], 'Hotel/Gaming': [0.88, 0.3975, 1.04],
  'Household Products': [0.74, 0.1815, 2.21], 'Information Services': [0.76, 0.3317, 2.51], 'Machinery': [0.89, 0.1469, 1.95],
  'Metals & Mining': [1.01, 0.1098, 1.18], 'Office Equipment & Services': [1.04, 0.4810, 2.21], 'Oil/Gas (Integrated)': [0.28, 0.1385, 1.02],
  'Oil/Gas (Production and Exploration)': [0.58, 0.3759, 0.57], 'Oil/Gas Distribution': [0.47, 0.5853, 0.52], 'Oilfield Svcs/Equip.': [0.79, 0.3736, 2.79],
  'Packaging & Container': [0.75, 0.5511, 1.84], 'Paper/Forest Products': [0.77, 0.4369, 1.73], 'Power': [0.31, 0.7415, 0.37],
  'Precious Metals': [0.83, 0.0728, 0.68], 'Publishing & Newspapers': [0.51, 0.2394, 2.16], 'Real Estate (Development)': [0.56, 1.0183, 0.35],
  'Real Estate (General/Diversified)': [0.63, 0.5356, 0.25], 'Real Estate (Operations & Services)': [0.86, 0.2464, 2.52], 'Recreation': [0.74, 0.6299, 1.24],
  'Restaurant/Dining': [0.78, 0.2722, 1.51], 'Retail (Automotive)': [0.71, 0.4536, 2.34], 'Retail (Building Supply)': [1.32, 0.2329, 3.41],
  'Retail (Distributors)': [0.80, 0.2824, 1.83], 'Retail (General)': [0.78, 0.0794, 3.51], 'Retail (Grocery and Food)': [0.85, 0.5195, 4.65],
  'Retail (Special Lines)': [1.00, 0.1976, 2.99], 'Semiconductor': [1.50, 0.0259, 1.21], 'Semiconductor Equip': [1.39, 0.0486, 1.85],
  'Shipbuilding & Marine': [0.66, 0.2255, 0.94], 'Shoe': [1.00, 0.1194, 2.62], 'Software (Entertainment)': [1.02, 0.0204, 1.34],
  'Software (Internet)': [1.59, 0.1230, 1.35], 'Software (System & Application)': [1.25, 0.0558, 1.54], 'Steel': [0.94, 0.2351, 1.80],
  'Telecom (Wireless)': [0.39, 0.5195, 0.55], 'Telecom. Equipment': [0.89, 0.0922, 2.57], 'Telecom. Services': [0.38, 0.9606, 0.60],
  'Tobacco': [0.69, 0.2297, 1.82], 'Transportation': [0.71, 0.3645, 1.98], 'Transportation (Railroads)': [0.81, 0.2779, 0.46],
  'Trucking': [0.87, 0.2523, 1.47], 'Utility (General)': [0.15, 0.8148, 0.30], 'Utility (Water)': [0.28, 0.6236, 0.24],
  'Total Market (without financials)': [0.90, 0.1729, 1.43]
};
/** 이자보상배율(영업이익 ÷ 이자) → 신용등급·가산 금리(Damodaran 2026-01, 대형 비금융 기업 표) */
var VAL_RATING = [
  [8.5, 'AAA', 0.0040], [6.5, 'AA', 0.0055], [5.5, 'A+', 0.0070], [4.25, 'A', 0.0078], [3, 'A-', 0.0089], [2.5, 'BBB', 0.0111],
  [2.25, 'BB+', 0.0138], [2, 'BB', 0.0184], [1.75, 'B+', 0.0275], [1.5, 'B', 0.0321], [1.25, 'B-', 0.0509], [0.8, 'CCC', 0.0885],
  [0.65, 'CC', 0.1261], [0.2, 'C', 0.16], [-1e9, 'D', 0.19]
];

/** 접두어 목록에서 가장 긴 일치를 고른다. table: [[접두어, 업종], ...] */
function valPrefixPick_(code, table) {
  var s = String(code || ''), best = null, bl = -1;
  table.forEach(function (p) { if (s.indexOf(p[0]) === 0 && p[0].length > bl) { best = p[1]; bl = p[0].length; } });
  return best;
}
/** 미국 SIC → Damodaran 업종(경계는 해석). 모르면 전체 시장(금융 제외) */
function valIndustryUS_(sic) {
  var T = [
    ['10', 'Metals & Mining'], ['104', 'Precious Metals'], ['12', 'Coal & Related Energy'], ['13', 'Oilfield Svcs/Equip.'], ['131', 'Oil/Gas (Production and Exploration)'],
    ['14', 'Metals & Mining'], ['15', 'Homebuilding'], ['16', 'Engineering/Construction'], ['17', 'Engineering/Construction'],
    ['20', 'Food Processing'], ['208', 'Beverage (Soft)'], ['2082', 'Beverage (Alcoholic)'], ['2083', 'Beverage (Alcoholic)'], ['2084', 'Beverage (Alcoholic)'], ['2085', 'Beverage (Alcoholic)'],
    ['21', 'Tobacco'], ['22', 'Apparel'], ['23', 'Apparel'], ['24', 'Paper/Forest Products'], ['25', 'Furn/Home Furnishings'], ['26', 'Paper/Forest Products'], ['265', 'Packaging & Container'],
    ['27', 'Publishing & Newspapers'], ['28', 'Chemical (Specialty)'], ['281', 'Chemical (Basic)'], ['282', 'Chemical (Basic)'], ['286', 'Chemical (Basic)'], ['287', 'Farming/Agriculture'],
    ['283', 'Drugs (Pharmaceutical)'], ['2836', 'Drugs (Biotechnology)'], ['284', 'Household Products'], ['29', 'Oil/Gas (Integrated)'],
    ['30', 'Chemical (Specialty)'], ['31', 'Shoe'], ['32', 'Building Materials'], ['324', 'Construction Supplies'], ['327', 'Construction Supplies'], ['33', 'Metals & Mining'], ['331', 'Steel'],
    ['34', 'Machinery'], ['35', 'Machinery'], ['357', 'Computers/Peripherals'], ['3559', 'Semiconductor Equip'],
    ['36', 'Electronics (General)'], ['362', 'Electrical Equipment'], ['361', 'Electrical Equipment'], ['363', 'Electronics (Consumer & Office)'], ['365', 'Electronics (Consumer & Office)'],
    ['366', 'Telecom. Equipment'], ['3674', 'Semiconductor'], ['37', 'Auto Parts'], ['3711', 'Auto & Truck'], ['372', 'Aerospace/Defense'], ['376', 'Aerospace/Defense'], ['373', 'Shipbuilding & Marine'],
    ['38', 'Electronics (General)'], ['384', 'Healthcare Products'], ['385', 'Healthcare Products'], ['3827', 'Semiconductor Equip'], ['39', 'Recreation'],
    ['40', 'Transportation (Railroads)'], ['41', 'Transportation'], ['42', 'Trucking'], ['44', 'Shipbuilding & Marine'], ['45', 'Air Transport'], ['46', 'Oil/Gas Distribution'], ['47', 'Transportation'],
    ['48', 'Telecom. Services'], ['4812', 'Telecom (Wireless)'], ['483', 'Broadcasting'], ['484', 'Cable TV'],
    ['49', 'Utility (General)'], ['4922', 'Oil/Gas Distribution'], ['4923', 'Oil/Gas Distribution'], ['4924', 'Oil/Gas Distribution'], ['4941', 'Utility (Water)'], ['495', 'Environmental & Waste Services'],
    ['50', 'Retail (Distributors)'], ['51', 'Retail (Distributors)'], ['514', 'Food Wholesalers'], ['52', 'Retail (Building Supply)'], ['53', 'Retail (General)'], ['54', 'Retail (Grocery and Food)'],
    ['55', 'Retail (Automotive)'], ['56', 'Apparel'], ['57', 'Retail (Special Lines)'], ['58', 'Restaurant/Dining'], ['59', 'Retail (Special Lines)'],
    ['65', 'Real Estate (Operations & Services)'], ['70', 'Hotel/Gaming'], ['72', 'Business & Consumer Services'], ['73', 'Business & Consumer Services'], ['7311', 'Advertising'],
    ['737', 'Computer Services'], ['7370', 'Software (Internet)'], ['7371', 'Computer Services'], ['7372', 'Software (System & Application)'], ['7374', 'Computer Services'],
    ['78', 'Entertainment'], ['79', 'Recreation'], ['7990', 'Hotel/Gaming'], ['80', 'Healthcare Support Services'], ['806', 'Hospitals/Healthcare Facilities'], ['82', 'Education'], ['87', 'Business & Consumer Services']
  ];
  return valPrefixPick_(String(sic || '').replace(/\D/g, ''), T) || 'Total Market (without financials)';
}
/** 한국 표준산업분류(KSIC, DART induty_code) → Damodaran 업종(경계는 해석) */
function valIndustryKR_(induty) {
  var T = [
    ['10', 'Food Processing'], ['11', 'Beverage (Soft)'], ['111', 'Beverage (Alcoholic)'], ['12', 'Tobacco'], ['13', 'Apparel'], ['14', 'Apparel'], ['15', 'Shoe'],
    ['16', 'Paper/Forest Products'], ['17', 'Paper/Forest Products'], ['18', 'Publishing & Newspapers'], ['19', 'Oil/Gas (Integrated)'],
    ['20', 'Chemical (Basic)'], ['202', 'Farming/Agriculture'], ['204', 'Household Products'], ['205', 'Chemical (Specialty)'],
    ['21', 'Drugs (Pharmaceutical)'], ['22', 'Chemical (Specialty)'], ['23', 'Building Materials'], ['233', 'Construction Supplies'], ['24', 'Steel'], ['242', 'Metals & Mining'],
    ['25', 'Machinery'], ['26', 'Electronics (General)'], ['261', 'Semiconductor'], ['263', 'Computers/Peripherals'], ['264', 'Telecom. Equipment'], ['265', 'Electronics (Consumer & Office)'],
    ['27', 'Electronics (General)'], ['271', 'Healthcare Products'], ['28', 'Electrical Equipment'], ['29', 'Machinery'], ['2927', 'Semiconductor Equip'],
    ['30', 'Auto Parts'], ['301', 'Auto & Truck'], ['31', 'Shipbuilding & Marine'], ['313', 'Aerospace/Defense'], ['32', 'Furn/Home Furnishings'], ['33', 'Recreation'],
    ['35', 'Utility (General)'], ['352', 'Oil/Gas Distribution'], ['36', 'Utility (Water)'], ['37', 'Environmental & Waste Services'], ['38', 'Environmental & Waste Services'], ['39', 'Environmental & Waste Services'],
    ['41', 'Engineering/Construction'], ['42', 'Engineering/Construction'], ['45', 'Retail (Automotive)'], ['46', 'Retail (Distributors)'], ['47', 'Retail (General)'],
    ['49', 'Trucking'], ['491', 'Transportation (Railroads)'], ['50', 'Transportation'], ['51', 'Air Transport'], ['52', 'Transportation'], ['55', 'Hotel/Gaming'], ['56', 'Restaurant/Dining'],
    ['58', 'Publishing & Newspapers'], ['582', 'Software (System & Application)'], ['5821', 'Software (Entertainment)'], ['59', 'Entertainment'], ['60', 'Broadcasting'],
    ['61', 'Telecom. Services'], ['612', 'Telecom (Wireless)'], ['62', 'Computer Services'], ['63', 'Information Services'], ['631', 'Software (Internet)'], ['68', 'Real Estate (Operations & Services)'],
    ['70', 'Drugs (Biotechnology)'], ['71', 'Business & Consumer Services'], ['713', 'Advertising'], ['715', 'Diversified'], ['72', 'Engineering/Construction'], ['73', 'Business & Consumer Services'],
    ['74', 'Business & Consumer Services'], ['75', 'Business & Consumer Services'], ['85', 'Education'], ['86', 'Hospitals/Healthcare Facilities'], ['90', 'Recreation'], ['91', 'Recreation'], ['9124', 'Hotel/Gaming']
  ];
  return valPrefixPick_(String(induty || '').replace(/\D/g, ''), T) || 'Total Market (without financials)';
}

function valRisk_(m) {
  var base = VAL_RISK[m], o = { H: VAL_RISK.H, asof: VAL_RISK.asof };
  Object.keys(base).forEach(function (k) { o[k] = base[k]; });
  var map = {};
  try { readTable_('settings').forEach(function (r) { map[r.key] = r.value; }); } catch (e) {}
  [['rf', 'VAL_RF_'], ['erp', 'VAL_ERP_'], ['taxm', 'VAL_TAXM_'], ['gT', 'VAL_GT_']].forEach(function (p) {
    var v = Lib.toNum(map[p[1] + m]);
    if (v !== null && v > -0.5 && v < 0.5) { o[p[0]] = v; o[p[0] + '_src'] = '설정 탭 ' + p[1] + m + ' 값(직접 입력)'; }
  });
  return o;
}

// ============================================================
// 3. 시나리오 구성과 계산(순수 함수 — 시험 대상)
// ============================================================
function valNum_(x) { return (typeof x === 'number' && isFinite(x)) ? x : null; }
function valPct_(x, d) { return x === null || x === undefined || !isFinite(x) ? 'N/A' : (x * 100).toFixed(d === undefined ? 1 : d) + '%'; }
function valYears_(fromYmd, toYmd) {
  var a = Date.parse(String(fromYmd) + 'T00:00:00Z'), b = Date.parse(String(toYmd) + 'T00:00:00Z');
  return (isFinite(a) && isFinite(b)) ? (b - a) / (365.25 * 86400000) : null;
}

/**
 * vin(한·미 공통 재료) + risk(시장 위험 입력) + indName(업종) + today(YYYY-MM-DD) → 시나리오 결과.
 * 현재가를 받지 않는다(가격 격벽).
 */
function valuationFromInputs_(vin, risk, indName, today) {
  var notes = [];
  var rev0 = valNum_(vin.rev_ttm), oi0 = valNum_(vin.oi_ttm);
  if (!(rev0 > 0) || oi0 === null) return { ok: false, hold: '최근 4분기 매출·영업이익 자료가 없어 계산하지 못했어요.' };
  var ind = VAL_DMD[indName] ? indName : 'Total Market (without financials)', D = VAL_DMD[ind];
  var H = risk.H || 5;
  var fill = function (v) { var a = []; for (var i = 0; i < H; i++) a.push(v); return a; };

  // 영업이익률: 최근 4분기 / 과거 사업연도 평균(3년 이상 있을 때)
  var mTtm = oi0 / rev0, ms = [];
  for (var i = 0; i < 5; i++) {
    var r = valNum_((vin.rev_a || [])[i]), o = valNum_((vin.oi_a || [])[i]);
    if (r !== null && r > 0 && o !== null) ms.push(o / r);
  }
  var mAvg = ms.length >= 3 ? ms.reduce(function (s, v) { return s + v; }, 0) / ms.length : null;

  // 성장: 최근 사업연도 매출 연평균 성장률에서 장기 성장률로 H년간 직선 수렴(자동 가정)
  var ra = (vin.rev_a || []).map(valNum_), g0 = null, gSrc = '';
  [[3, '3년'], [1, '1년']].some(function (p) {
    if (ra[0] > 0 && ra[p[0]] > 0) { g0 = Math.pow(ra[0] / ra[p[0]], 1 / p[0]) - 1; gSrc = '최근 ' + p[1] + ' 매출 연평균 성장률'; return true; }
    return false;
  });
  if (g0 === null) { g0 = 0; gSrc = '매출 이력 부족 → 0%에서 출발'; notes.push('매출 이력이 모자라 성장률 출발점을 0%로 뒀어요.'); }
  // 기저율 대조(B5): 자르지 않고 경고만 — 연 50% 넘는 성장이 5년 이어지는 회사는 드물다(경계는 해석)
  var gOutlier = Math.abs(g0) > 0.5;
  if (gOutlier) notes.push('출발 성장률 ' + valPct_(g0) + '는 보통 기업 분포 밖이에요. 기준 시나리오가 이 가정에 크게 기대니 "성장 0%" 시나리오와 함께 보세요.');
  var gT = risk.gT, gPath = [];
  for (var t = 1; t <= H; t++) gPath.push(g0 + (gT - g0) * t / H);

  // 영업 세율
  var ts = 0, ps = 0, nT = 0;
  for (var j = 0; j < 3; j++) {
    var tx = valNum_((vin.tax_a || [])[j]), pt = valNum_((vin.pretax_a || [])[j]);
    if (tx !== null && pt !== null) { ts += tx; ps += pt; nT++; }
  }
  var eff = (nT && ps > 0) ? ts / ps : null, taxOp, taxSrc;
  if (eff !== null && eff >= 0.05 && eff <= 0.45) { taxOp = eff; taxSrc = '최근 ' + nT + '년 실효세율(법인세 ÷ 세전이익)'; }
  else { taxOp = risk.taxm; taxSrc = '법정 한계세율(실효세율 자료 없음 또는 5~45% 밖)'; }
  // B2: 첫해 실효세율 → H년째 법정 한계세율로 직선 수렴(터미널은 마지막 해 = 한계세율)
  var taxPath = []; for (var tt = 1; tt <= H; tt++) taxPath.push(H > 1 ? taxOp + (risk.taxm - taxOp) * (tt - 1) / (H - 1) : risk.taxm);

  // 할인율(B4): 업종 무차입 베타 → 업종 자본구조로 재레버리지, 시총 가중 아님
  var bu = D[0], de = D[1], s2c = D[2], taxm = risk.taxm;
  var bl = bu * (1 + (1 - taxm) * de), ke = risk.rf + bl * risk.erp;
  var intP = valNum_(vin.int_ttm), debt = valNum_(vin.debt), cov = null, rating, spread;
  if (intP !== null && intP > 0) {
    cov = oi0 / intP;
    for (var q = 0; q < VAL_RATING.length; q++) if (cov >= VAL_RATING[q][0]) { rating = VAL_RATING[q][1]; spread = VAL_RATING[q][2]; break; }
  } else if (debt !== null && debt > 0) { rating = 'BBB(이자 자료 없음 → 가정)'; spread = 0.0111; notes.push('이자 지급액을 찾지 못해 차입 금리를 BBB 등급 가산 금리로 가정했어요.'); }
  else { rating = 'AAA(차입·이자 없음)'; spread = 0.0040; }
  notes.push('공시 차입 금리는 가져오지 않아 합성 등급(이자보상배율 → 대형 기업 표)으로 차입 금리를 정했어요. 규모별 표 구분은 대상 시가총액이 필요해 적용하지 않았어요(가격 격벽).');
  var kd = risk.rf + spread, wD = de / (1 + de), wE = 1 - wD;
  var wacc = wE * ke + wD * kd * (1 - taxm);

  // 시점(B4): 재무 기준일부터 지난 기간만큼 앞당겨 할인, 1년 넘으면 보류
  var el = valYears_(vin.period_end, today);
  if (el === null) return { ok: false, hold: '재무 기준일을 알 수 없어 계산하지 못했어요.' };
  if (el < 0) el = 0;
  if (el >= 1) return { ok: false, hold: '재무 기준일(' + vin.period_end + ')이 1년 넘게 지나 계산을 보류했어요. 새 보고서가 들어오면 다시 계산돼요.' };
  var times = []; for (var k1 = 1; k1 <= H; k1++) times.push(k1 - el);

  // 청구권(B6): 현금성(현금 + 단기금융상품) 전액 가산·총차입금·비지배지분 차감, 리스부채·희석 증권 미반영
  var cash = valNum_(vin.cash), sti = valNum_(vin.sti), nci = valNum_(vin.nci), shares = valNum_(vin.shares);
  if (cash === null || debt === null) return { ok: false, hold: '현금·차입금 자료가 없어 지분가치를 계산하지 못했어요(0으로 채우지 않아요).' };
  if (nci === null) { nci = 0; notes.push('비지배지분 자료가 없어 차감하지 않았어요.'); }
  var nonop = cash + (sti || 0);

  var base = { rev0: rev0, g: gPath, margin: fill(mTtm), tax: taxPath, s2c: s2c, k: wacc, times: times, t_H: H - el,
    g_T: gT, roic_T: wacc, bridge: { nonop: nonop, debt: debt, nci: nci }, S: shares > 0 ? shares : 1 };
  var isCycle = VAL_CYCLE.indexOf(ind) >= 0;
  var mMax = ms.length >= 3 ? Math.max.apply(null, ms) : null;
  var nearPeak = isCycle && mMax !== null && mTtm > 0 && mTtm >= mMax;   // 해석: 최근 4분기 마진 ≥ 확보한 연간 마진 최고값
  var deficit = !(mTtm > 0);
  var lowVsAvg = !deficit && mAvg !== null && mAvg > 0 && mTtm < mAvg * 0.5;   // 해석: 과거 평균의 절반 미만 → 일회성·인수 상각 가능성(지침 A2) — 값은 바꾸지 않고 표시만
  var avgLabel = (isCycle ? '사이클 평균 영업이익률(최근 ' + ms.length + '년 · 1사이클 포함 여부 미확인) ' : '과거 ' + ms.length + '년 평균 영업이익률 ') + valPct_(mAvg);
  var defs = [];
  if (deficit) {
    // B5: 최근 4분기 영업이익률 ≤ 0이면 마진 기본 경로를 쓰지 않는다 → 기준 시나리오 미성립(부분 결과)
    defs.push(['base', '기준 시나리오(기본 가정)', null, '최근 4분기 영업적자라 마진 기본 경로를 쓰지 않아요(흑자 전환 근거 없음)']);
    if (mAvg !== null && mAvg > 0) defs.push(['avg_margin', avgLabel, { margin: fill(mAvg) }]);
    notes.push('최근 4분기 영업이익률이 ' + valPct_(mTtm) + '라 기준 시나리오를 세우지 않았어요. 적자 마진을 그대로 쓰는 대안(성장 0%·할인율 ±1%p·초과수익 지속)도 계산하지 않았어요.');
  } else {
    defs.push(['base', '기준 시나리오(기본 가정' + (nearPeak ? ' · 정점 근처 마진 기준' : '') + ')', {}]);
    if (mAvg !== null && Math.abs(mAvg - mTtm) >= 0.005) defs.push(['avg_margin', avgLabel, { margin: fill(mAvg) }]);
    if (Math.abs(g0) > 1e-9) defs.push(['no_growth', '명시 기간 매출 성장 0%', { g: fill(0) }]);
    defs.push(['k_up', '할인율 +1%p', { k: wacc + 0.01, roic_T: wacc + 0.01 }]);
    if (wacc - 0.01 > gT + 0.005) defs.push(['k_down', '할인율 −1%p', { k: wacc - 0.01, roic_T: wacc - 0.01 }]);
    defs.push(['moat', '초과수익 지속(터미널 ROIC = 할인율 + 3%p)', { roic_T: wacc + 0.03 }]);
    if (lowVsAvg) notes.push('최근 4분기 영업이익률(' + valPct_(mTtm) + ')이 과거 평균(' + valPct_(mAvg) + ')의 절반도 안 돼요. 일회성 비용·인수 상각 때문일 수 있어 기준 시나리오가 낮게(또는 지분가치 0 이하로) 나올 수 있어요. 평균 마진 시나리오와 함께 보세요(일회성 조정은 근거 확인 전까지 하지 않아요).');
    if (nearPeak) notes.push('사이클 업종인데 최근 4분기 영업이익률(' + valPct_(mTtm) + ')이 확보한 연간 최고치(' + valPct_(mMax) + ') 이상이라 기준 시나리오에 "정점 근처 마진 기준"을 붙였어요. 사이클 평균 마진 시나리오와 함께 보세요.');
  }

  var cases = defs.map(function (d) {
    if (d[2] === null) return { id: d[0], label: d[1], delta: null, status: 'not_run', per_share: null, equity: null, ev: null, terminal_share: null, why: d[3] };
    var r = VEng.runCase(base, d[2]), ps = null, why = '';
    if (r.status === 'ok' && r.per_share.status === 'ok' && shares > 0) ps = r.per_share.per_share;
    else if (r.status !== 'ok') why = '터미널 계산 불가(' + r.terminal.why + ')';
    else if (!(shares > 0)) why = '주식 수 없음 — 지분가치 총액만';
    else why = r.per_share.why;
    return { id: d[0], label: d[1], delta: d[2], status: r.status, per_share: ps, equity: r.status === 'ok' ? r.equity : null,
      ev: r.status === 'ok' ? r.EV : null, terminal_share: r.status === 'ok' ? r.terminal_share : null, why: why };
  });
  // 민감도(B5·B7): 결과에 가장 큰 두 가정 = 할인율 × 터미널 초과수익(ROIC − 할인율 스프레드). 실제로 계산한 칸만
  var sens = { rows: [0, 0.015, 0.03], cols: [-0.01, 0, 0.01], vals: [] };
  sens.rows.forEach(function (sp) {
    sens.vals.push(sens.cols.map(function (dk) {
      var kk = wacc + dk;
      if (deficit || kk <= gT + 0.005 || !(shares > 0)) return null;
      var r = VEng.runCase(base, { k: kk, roic_T: kk + sp });
      return (r.status === 'ok' && r.per_share.status === 'ok') ? r.per_share.per_share : null;
    }));
  });
  var okc = cases.filter(function (c) { return c.per_share !== null; }), b0 = cases[0];
  var range = null;
  if (okc.length) {
    var lo = okc[0], hi = okc[0];
    okc.forEach(function (c) { if (c.per_share < lo.per_share) lo = c; if (c.per_share > hi.per_share) hi = c; });
    range = { low: lo.per_share, high: hi.per_share, low_id: lo.id, high_id: hi.id, low_label: lo.label, high_label: hi.label, n: okc.length, single: okc.length === 1 };
  }
  if (b0.per_share === null) notes.push('기준 시나리오는 ' + (b0.why || '성립하지 않아') + ' 기준값을 비워 뒀어요(다른 시나리오를 기준으로 올리지 않아요).');
  notes.push('운전자본 증감은 업종 매출÷투하자본 비율 안에 들어 있다고 보고 따로 계산하지 않았어요.');
  notes.push('리스부채·스톡옵션 등 희석 증권은 반영하지 않았어요.');
  if (vin.shares_note) notes.push(vin.shares_note);
  if (!vin.pref_target && /우선주\(종류주\)/.test(String(vin.shares_note || ''))) notes.push('보통주 대상의 의결권 프리미엄 민감도(우선주 시가총액을 뺀 값)는 이번 버전에서 계산하지 않아요.');
  if (vin.oi_note) notes.push(vin.oi_note);
  return {
    ok: true, cur: vin.cur, engine: 'B_engine ' + VEng.VERSION + '(JS 이식)', model: 'FCFF',
    growth_outlier: gOutlier, near_peak: nearPeak, deficit: deficit, cycle: isCycle, low_vs_avg: lowVsAvg,
    reference: b0.per_share, reference_meaning: '기준 시나리오 결과예요. 기대값·확률상 중앙값이 아니에요.',
    range: range, range_meaning: '계산된 시나리오 값의 최소~최대예요. 확률 구간이나 보장된 바닥이 아니에요.',
    cases: cases.map(function (c) { return { id: c.id, label: c.label, per_share: c.per_share, equity: c.equity, terminal_share: c.terminal_share, why: c.why }; }),
    terminal_share: b0.terminal_share, sens: sens,
    a: { industry: ind, industry_src: VAL_DMD_ASOF, rev0: rev0, margin_ttm: mTtm, margin_avg: mAvg, margin_n: ms.length, g0: g0, g_src: gSrc, gT: gT, gT_src: risk.gT_src, H: H,
      tax_op: taxOp, tax_src: taxSrc + ' → 5년째 법정 한계세율로 직선 수렴(터미널 = 한계세율)', tax_path: taxPath, taxm: taxm, taxm_src: risk.taxm_src, s2c: s2c, beta_u: bu, de: de, beta_l: bl, rf: risk.rf, rf_src: risk.rf_src, erp: risk.erp, erp_src: risk.erp_src,
      ke: ke, kd: kd, rating: rating, coverage: cov, wacc: wacc, roic_T: wacc, period_end: vin.period_end, elapsed: el,
      cash: cash, sti: sti, debt: debt, nci: nci, shares: shares, src: vin.src || '', risk_asof: risk.asof },
    weak: ['성장 경로(최근 성장률 → 장기 성장률 직선 수렴, 자동 가정)', '업종 베타·자본구조·재투자 효율(' + (vin.cur === 'KRW' ? '미국 업종 값을 한국에 적용' : '업종 평균') + ')',
      '영업이익률 유지(최근 4분기 수준)'],
    notes: notes,
    log: { engine: VEng.VERSION, base: base, cases: defs.map(function (d) { return { id: d[0], delta: d[2] }; }) }
  };
}

/** 계산이 끝난 결과에 현재가 위치를 붙인다(BP → B8, 같은 통화·주당 기준일 때만) */
function valAttachPrice_(res, px) {
  if (!res || !res.ok) return res;
  var out = JSON.parse(JSON.stringify(res));
  var p = valNum_(Number(px));
  if (!(p > 0) || !out.range) { out.price = null; return out; }
  var pos = p < out.range.low ? '범위 아래' : (p > out.range.high ? '범위 위' : '범위 안');
  out.price = { value: p, position: pos, vs_ref: out.reference > 0 ? (out.reference - p) / out.reference : null };
  return out;
}

// ============================================================
// 4. 재료 조달(한국 DART 즉시 · 미국 GitHub 탭) — 구글 서비스 사용
// ============================================================
var VAL_INPUT_HEAD = ['market', 'code', 'name', 'fetched_at', 'latest_report', 'data_json', 'note'];
var VAL_Q_END = { '11013': '-03-31', '11012': '-06-30', '11014': '-09-30', '11011': '-12-31' };

function valInputSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('val_inputs');
  if (!sh) {
    sh = ss.insertSheet('val_inputs');
    sh.getRange(1, 1, 1, VAL_INPUT_HEAD.length).setValues([VAL_INPUT_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(2, 2, 999, 1).setNumberFormat('@');
  }
  return sh;
}

/** DART 주식의 총수 현황 → 유통주식수(발행 − 자기주식). 우선주가 있으면 합산하고 가정으로 표시 */
function valSharesFromDart_(list) {
  if (!list || !list.length) return { shares: null, note: '' };
  var n = function (v) { return FLib.num(v); };
  var common = null, pref = 0, total = null;
  list.forEach(function (r) {
    var se = String(r.se || ''), d = n(r.distb_stock_co);
    if (d === null) { var is = n(r.istc_totqy), ts = n(r.tesstk_co); if (is !== null) d = is - (ts || 0); }
    if (d === null) return;
    if (/합계/.test(se)) total = d;
    else if (/보통/.test(se)) common = d;
    else if (/우선|종류/.test(se)) pref += d;
  });
  if (common === null && total === null) return { shares: null, note: '' };
  if (pref > 0) return { shares: (common || 0) + pref, note: '우선주(종류주) ' + Math.round(pref).toLocaleString() + '주를 보통주와 같은 몫으로 보고 주식 수에 더했어요(가정).' };
  return { shares: common !== null ? common : total, note: '' };
}

/** 한국 종류주 코드(앞 5자리 = 보통주) → 보통주 코드. 권리가 다른 종류주(우B·전환·상환)는 hold */
function valPrefCommonKR_(code, name) {
  var c = String(code || '');
  if (c.length !== 6 || c.charAt(5) === '0') return null;
  var nm = String(name || '');
  if (!/우/.test(nm)) return null;
  if (/우B|우\(|전환|상환|누적/.test(nm)) return { hold: '전환·상환·최저배당(우B 등) 종류주는 현금흐름 권리가 보통주와 달라 주당가치를 계산하지 않아요(지침 B6 보류).' };
  return { common: c.slice(0, 5) + '0' };
}

function valInputsKR_(code, name) {
  var f = safeTable_('fundamentals').filter(function (r) { return r.market === 'KR' && Lib.normCode('KR', r.code) === code; })[0];
  if (!f || !f.corp_code) {
    var pc = valPrefCommonKR_(code, name);
    if (pc && pc.hold) return { hold: pc.hold };
    if (pc && pc.common) {
      var v = valInputsKR_(pc.common, '');
      if (v && !v.hold && !v.fin) {
        v = JSON.parse(JSON.stringify(v));
        v.pref_target = true;
        v.shares_note = (v.shares_note ? v.shares_note + ' ' : '') + '이 종목은 보통주(' + pc.common + ')와 현금흐름 권리가 같은 우선주로 보고, 회사 전체 가치를 보통주·우선주 합산 주식 수로 나눈 값(클래스 동등 가정)을 이 우선주 가격과 비교해요.';
      }
      return v;
    }
    return { hold: '한국 재무 수집 목록에 없는 종목이에요(ETF·제외 종목 등).' };
  }
  var d = {}; try { d = JSON.parse(f.data_json || '{}'); } catch (e) {}
  var srow = safeTable_('scores').filter(function (r) { return Lib.normCode('KR', r.code) === code; })[0];
  var holdKw = String(getSetting_('FIN_HOLDING_KEYWORDS', '') || '').split(',');
  var fin = srow ? srow.type === '금융' : FLib.isFinancialKR(d.induty, f.name, holdKw);
  if (fin) return { fin: true };
  var label = String(f.latest_report || '');
  var sh = valInputSheet_(), rows = readTable_('val_inputs');
  var hit = rows.filter(function (r) { return r.market === 'KR' && Lib.normCode('KR', r.code) === code; })[0];
  if (hit && String(hit.latest_report) === label && valYears_(String(hit.fetched_at).slice(0, 10), todayLocal_('KR')) < 30 / 365.25) {
    try { var v0 = JSON.parse(hit.data_json); v0.induty = v0.induty || d.induty; return v0; } catch (e) {}
  }
  var A = Number(f.fy_end_year), mq = label.match(/^(\d{4})\s*(1분기보고서|반기보고서|3분기보고서|사업보고서)/);
  var qYear = null, qcode = '';
  if (mq && mq[2] !== '사업보고서') { qYear = Number(mq[1]); qcode = { '1분기보고서': '11013', '반기보고서': '11012', '3분기보고서': '11014' }[mq[2]]; }
  var cc = f.corp_code;
  var mk = function (fs) {
    var reqs = [{ k: 'a' + A, u: dartUrl_('fnlttSinglAcntAll.json', { corp_code: cc, bsns_year: String(A), reprt_code: '11011', fs_div: fs }) },
      { k: 'a' + (A - 2), u: dartUrl_('fnlttSinglAcntAll.json', { corp_code: cc, bsns_year: String(A - 2), reprt_code: '11011', fs_div: fs }) }];
    if (qcode) reqs.push({ k: 'q' + qYear, u: dartUrl_('fnlttSinglAcntAll.json', { corp_code: cc, bsns_year: String(qYear), reprt_code: qcode, fs_div: fs }) });
    return reqs;
  };
  var run = function (reqs) {
    var resp = UrlFetchApp.fetchAll(reqs.map(function (r) { return { url: r.u, muteHttpExceptions: true }; })), o = {};
    reqs.forEach(function (r, i) {
      var p = dartParse_(resp[i]);
      if (DART_FATAL.indexOf(p.status) >= 0) throw new Error('DART ' + (DART_STATUS[p.status] || p.status));
      o[r.k] = p;
    });
    return o;
  };
  var shareReq = { k: 'sh', u: dartUrl_('stockTotqySttus.json', { corp_code: cc, bsns_year: String(qcode ? qYear : A), reprt_code: qcode || '11011' }) };
  var fs = 'CFS', got = run(mk('CFS').concat([shareReq]));
  if (!got['a' + A] || got['a' + A].status === '013') {
    var again = run(mk('OFS')); Object.keys(again).forEach(function (k) { got[k] = again[k]; }); fs = 'OFS';
  }
  var raw = { fs: fs, annual: {}, quarter: {}, tsk: {}, qcode: '' };
  [A, A - 2].forEach(function (Y) { if (got['a' + Y] && got['a' + Y].status === '000') raw.annual[Y] = got['a' + Y].list; });
  if (qcode && got['q' + qYear] && got['q' + qYear].status === '000') { raw.quarter[qYear] = got['q' + qYear].list; raw.qcode = qcode; }
  if (!raw.annual[A]) return { hold: 'DART에서 ' + A + ' 사업보고서 재무를 받지 못했어요.' };
  var c = FLib.buildCompany(raw), vin = FLib.valInputs(c, A);
  var sh2 = valSharesFromDart_(got.sh && got.sh.status === '000' ? got.sh.list : null);
  vin.shares = sh2.shares; vin.shares_note = sh2.note;
  var accMt = String(d.acc_mt || '12');
  vin.period_end = raw.qcode ? qYear + VAL_Q_END[raw.qcode] : A + VAL_Q_END['11011'];
  if (accMt !== '12') vin.shares_note = (vin.shares_note ? vin.shares_note + ' ' : '') + accMt + '월 결산 회사라 기준일이 실제와 몇 달 다를 수 있어요.';
  vin.src = 'DART ' + (fs === 'CFS' ? '연결' : '별도') + ' · ' + (raw.qcode ? qYear + ' ' + FUND.REPORT_NAMES[raw.qcode] : A + ' 사업보고서');
  vin.induty = d.induty || '';
  var rowVals = ['KR', code, name || f.name || '', nowLocal_('KR', 'yyyy-MM-dd HH:mm'), label, JSON.stringify(vin), ''];
  if (hit) sh.getRange(hit._row, 1, 1, rowVals.length).setValues([rowVals]);
  else appendRows_(sh, [rowVals]);
  return vin;
}

function valInputsUS_(code) {
  var row = safeTable_('val_inputs_us').filter(function (r) { return Lib.normCode('US', r.code) === code; })[0];
  if (!row) return { hold: '미국 가치 재료가 아직 없어요. GitHub 미국 점수가 갱신된 뒤 시트 메뉴 "⑩ 미국 점수 가져오기"를 한 번 눌러 주세요.' };
  var vin; try { vin = JSON.parse(row.data_json); } catch (e) { return { hold: '미국 가치 재료를 읽지 못했어요.' }; }
  if (vin.fin) return { fin: true };
  return vin;
}

/** 웹 앱 호출: 종목 상세를 열 때. curPx는 계산이 끝난 뒤 위치 비교에만 쓴다. */
function getValuationBand(market, code, name, curPx) {
  var m = String(market || '').toUpperCase();
  if (m !== 'KR' && m !== 'US') return { ok: false, hold: '시장 구분을 알 수 없어요.' };
  var c = Lib.normCode(m, code), key = 'valband_v1_' + m + '_' + c, cache = null, res = null;
  try { cache = CacheService.getScriptCache(); var h = cache.get(key); if (h) res = JSON.parse(h); } catch (e) {}
  if (!res) {
    try {
      var vin = m === 'KR' ? valInputsKR_(c, name) : valInputsUS_(c);
      if (vin.fin) res = { ok: false, hold: '금융업(은행·보험·증권)은 자동 가치평가를 하지 않아요. 예금·차입이 "원재료"라 영업현금흐름과 부채를 나눌 수 없어 현금흐름 할인 모형이 맞지 않고, 프로젝트 지침도 금융업 가치평가는 미지원(P8)이에요. 대신 아래 PBR 위치와 금융 점수(ROE·PBR)로 상대 위치를 보세요.', fin: true };
      else if (vin.hold) res = { ok: false, hold: vin.hold };
      else {
        var ind = m === 'KR' ? valIndustryKR_(vin.induty) : valIndustryUS_(vin.sic);
        res = valuationFromInputs_(vin, valRisk_(m), ind, todayLocal_(m));
      }
      res.computed_at = nowLocal_('KR', 'yyyy-MM-dd HH:mm');
    } catch (e) {
      res = { ok: false, hold: '가격밴드 계산 중 오류가 났어요: ' + String(e && e.message || e).slice(0, 140), error: true };
    }
    // 계산된 결과·금융업 보류만 6시간 재사용(재료 없음 보류는 가져오기 직후 바로 다시 보이게 저장하지 않음)
    if (cache && (res.ok || res.fin)) { try { cache.put(key, JSON.stringify(res), 21600); } catch (e2) {} }
  }
  return valAttachPrice_(res, curPx);
}
