"""B_engine 1.0.0 — 가치·시점 B v4.3.0 계산 엔진 (정의판 9).
사용법: 이 파일 전체를 Python 실행 환경에 붙여 실행한다. 마지막 줄의 _selftest()가 "selftest ok"를 출력해야 결과를 쓴다.
B 파일의 산문 규칙이 이 코드와 다르면 산문 규칙이 우선이며, 차이를 결과의 validation_status에 적는다.
금액 단위·통화는 호출자가 하나로 맞춘다. 비율은 소수(0.09 = 9%)로 넣는다. 시점은 평가 기준일부터의 연 단위.
"""
import math

ENGINE_VERSION = "1.0.0"


def _finite(*xs):
    return all(isinstance(x, (int, float)) and math.isfinite(x) for x in xs)


def disc_factors(times, k):
    """흐름 시점 times(오름차순, 연 단위)의 할인인자. k = 고정 연 실효율 또는 구간별 연 실효율 리스트(len == len(times))."""
    if isinstance(k, (int, float)):
        return [(1 + k) ** t for t in times]
    if len(k) != len(times):
        raise ValueError("구간별 k 길이 불일치")
    out, acc, prev = [], 1.0, 0.0
    for t, kj in zip(times, k):
        if t < prev:
            raise ValueError("times 오름차순 아님")
        acc *= (1 + kj) ** (t - prev)
        prev = t
        out.append(acc)
    return out


def df_at(t, times, k):
    """임의 시점 t의 할인인자(터미널 기준시점 등). 구간별 k면 t 이전 구간을 누적하고 마지막 구간율로 연장한다."""
    if isinstance(k, (int, float)):
        return (1 + k) ** t
    acc, prev = 1.0, 0.0
    for tj, kj in zip(times, k):
        if tj >= t:
            return acc * (1 + kj) ** (t - prev)
        acc *= (1 + kj) ** (tj - prev)
        prev = tj
    return acc * (1 + k[-1]) ** (t - prev)


def drivers_path(rev0, g, margin, tax, s2c=None, J=None):
    """매출 성장률 g·영업이익률 margin·영업 세율 tax(각 길이 H 리스트)로 N 경로를 만든다.
    재투자 J는 직접 주거나(B2 정의의 순현금 재투자 가정), s2c(매출/투하자본 증분비)로 J_t = ΔRev_t / s2c 를 쓴다(가정 표기 필수)."""
    H = len(g)
    rev, N, Js = [], [], []
    r = rev0
    for t in range(H):
        rn = r * (1 + g[t])
        rev.append(rn)
        N.append(rn * margin[t] * (1 - tax[t]))
        if J is not None:
            Js.append(J[t])
        elif s2c:
            Js.append((rn - r) / s2c)
        else:
            raise ValueError("J 또는 s2c 필요")
        r = rn
    return {"rev": rev, "N": N, "J": Js}


def terminal_fcff(N_H, J_H, roic_T, g_T, k):
    """B5 전환 조건: N_{H+1} = N_H + ROIC_T·J_H, CF_{H+1} = N_{H+1}(1 − g_T/ROIC_T), TV_H = CF_{H+1}/(k − g_T)."""
    if not _finite(N_H, J_H, roic_T, g_T, k) or roic_T <= 0:
        return {"status": "calculation_undefined", "why": "비유한 입력 또는 ROIC_T ≤ 0"}
    if k <= g_T:
        return {"status": "calculation_undefined", "why": "k ≤ g_T"}
    RR = g_T / roic_T
    N1 = N_H + roic_T * J_H
    if N1 <= 0 or not (0 <= RR < 1):
        return {"status": "calculation_undefined", "why": "N_{H+1} ≤ 0 또는 RR_T ∉ [0,1)"}
    CF1 = N1 * (1 - RR)
    return {"status": "ok", "N_H1": N1, "RR_T": RR, "CF_H1": CF1, "TV_H": CF1 / (k - g_T),
            "transition": abs(J_H - RR * N_H) > 1e-9 * max(1.0, abs(N_H))}


def terminal_fcfe(N_H, J_H, roic_T, g_T, ke, kd, D_H, tax_m, shield_realized=True):
    """FCFE 터미널(부채비율 일정): CF^E = N_{H+1}(1−RR_T) − Kd·D_H + S + g_T·D_H, S = 한계세율·Kd·D_H(실현될 때만). Ke로 할인.
    roic_T는 영업자본 기준(무해자면 WACC 수준) — Ke에 맞추지 않는다."""
    base = terminal_fcff(N_H, J_H, roic_T, g_T, ke)
    if base["status"] != "ok":
        return base
    interest = kd * D_H
    S = tax_m * interest if shield_realized else 0.0
    CF1 = base["N_H1"] * (1 - base["RR_T"]) - interest + S + g_T * D_H
    return {**base, "CF_H1": CF1, "TV_H": CF1 / (ke - g_T), "interest_H1": interest, "S_H1": S}


def pv_value(cf, times, k, tv, t_H):
    """V_0 = Σ CF_t / DF_t + TV_H / DF(t_H). 반환: 총액과 터미널 비중."""
    dfs = disc_factors(times, k)
    pv_cf = sum(c / d for c, d in zip(cf, dfs))
    pv_tv = tv / df_at(t_H, times, k)
    return {"value": pv_cf + pv_tv, "pv_explicit": pv_cf, "pv_terminal": pv_tv,
            "terminal_share": pv_tv / (pv_cf + pv_tv) if pv_cf + pv_tv else float("nan")}


def equity_bridge_fcff(EV, nonop=0.0, debt=0.0, lease=0.0, nci=0.0, pref=0.0):
    """B6 FCFF 연결: 영업가치 + 비영업자산 − 총차입금 − 리스부채(금융 방식만) − 비지배지분 − 선순위 청구권."""
    return EV + nonop - debt - lease - nci - pref


def tsm_closed_form(E, S, tranches):
    """자기주식법 고정점의 닫힌 해. tranches = [(수량, 행사가)], 모형 주당가치 기준(시장가 아님).
    행사가 오름차순으로 포함 집합을 바꿔 가며 P = (E + Σn·K)/(S + Σn) 이 포함(K < P)·제외(K ≥ P) 조건을 함께 만족하는 해를 찾는다."""
    if not _finite(E, S) or S <= 0:
        return {"status": "calculation_undefined", "why": "S ≤ 0 또는 비유한"}
    if E <= 0:
        return {"status": "calculation_undefined", "why": "지분가치 ≤ 0 — 주당가치 보류, 총액만 표시"}
    tr = sorted(tranches, key=lambda x: x[1])
    for m in range(len(tr), -1, -1):
        inc, exc = tr[:m], tr[m:]
        P = (E + sum(n * K for n, K in inc)) / (S + sum(n for n, _ in inc))
        if all(K < P for _, K in inc) and all(K >= P for _, K in exc):
            shares = S + sum(n * (1 - K / P) for n, K in inc)
            return {"status": "ok", "per_share": P, "diluted_shares": shares, "itm_tranches": m,
                    "check_residual": abs(E / shares - P)}
    return {"status": "not_solved", "why": "일관 포함 집합 없음"}


def all_shares_lower(E, S, tranches, rsu=0.0):
    """하한 쪽 민감도: 모든 옵션을 행사가 없이 주식으로 센 값. RSU 등 무상 증권 rsu는 항상 주식으로 센다."""
    return E / (S + rsu + sum(n for n, _ in tranches))


def run_fcff(p):
    """FCFF 시나리오 1회 계산. p 키: rev0, g, margin, tax, (s2c 또는 J), k, times, t_H, g_T, roic_T,
    bridge{nonop, debt, lease, nci, pref}, S, tranches(선택), rsu(선택, 무상 보상 증권 수)."""
    path = drivers_path(p["rev0"], p["g"], p["margin"], p["tax"], p.get("s2c"), p.get("J"))
    cf = [n - j for n, j in zip(path["N"], path["J"])]
    k_H = p["k"] if isinstance(p["k"], (int, float)) else p["k"][-1]
    term = terminal_fcff(path["N"][-1], path["J"][-1], p["roic_T"], p["g_T"], k_H)
    out = {"engine": ENGINE_VERSION, "path": path, "fcf": cf, "terminal": term}
    if term["status"] != "ok":
        out["pv_explicit_only"] = pv_value(cf, p["times"], p["k"], 0.0, p["t_H"])["pv_explicit"]
        out["status"] = "partial"
        return out
    v = pv_value(cf, p["times"], p["k"], term["TV_H"], p["t_H"])
    E = equity_bridge_fcff(v["value"], **p.get("bridge", {}))
    S = p["S"] + p.get("rsu", 0.0)
    tsm = tsm_closed_form(E, S, p.get("tranches", []))
    out.update({"status": "ok", "EV": v["value"], "terminal_share": v["terminal_share"], "equity": E, "per_share": tsm,
                "per_share_lower": all_shares_lower(E, p["S"], p.get("tranches", []), p.get("rsu", 0.0)) if E > 0 else None})
    return out


def run_case(base, delta):
    """B-LOG 재현용: 기준 입력 base에 변경분 delta만 덮어써 같은 엔진으로 다시 계산한다."""
    q = dict(base)
    q.update(delta)
    return run_fcff(q)


def grid(fn, xs, ys):
    """가격 내재 조건 격자(B8): 순방향 계산 fn(x, y)을 격자 전체에 적용. 역산이 아니며 결과를 가정으로 되돌리지 않는다."""
    return [[fn(x, y) for y in ys] for x in xs]


def inverse_linear(fn, lo, hi, target, tol):
    """B9 단일 변수 역산. 3점 선형 확인 → 해 → 역대입 잔차. 상태: unique / multiple / no_root_in_domain / not_solved."""
    if not _finite(lo, hi, target, tol) or tol < 0:
        return {"status": "not_solved", "why": "비유한 입력 또는 음수 허용오차"}
    if lo > hi:
        return {"status": "not_solved", "why": "빈 범위"}
    if lo == hi:
        v = fn(lo)
        if not _finite(v):
            return {"status": "not_solved", "why": "비유한 함수값"}
        return {"status": "unique" if abs(v - target) <= tol else "no_root_in_domain", "x": lo, "residual": v - target}
    mid = (lo + hi) / 2
    a, b, c = fn(lo), fn(mid), fn(hi)
    if not _finite(a, b, c):
        return {"status": "not_solved", "why": "비유한 함수값"}
    if abs((a + c) / 2 - b) > tol:
        return {"status": "not_solved", "why": "선형성 미확인"}
    if abs(c - a) <= tol:
        ins = [abs(v - target) <= tol for v in (a, c)]
        if all(ins):
            return {"status": "multiple", "why": "허용오차 내 전 영역"}
        if not any(ins):
            return {"status": "no_root_in_domain"}
        return {"status": "not_solved", "why": "허용오차 경계 걸침"}
    x = lo + (target - a) * (hi - lo) / (c - a)
    if not (lo <= x <= hi):
        return {"status": "no_root_in_domain", "x_outside": x}
    r = fn(x) - target
    if abs(r) > tol:
        return {"status": "not_solved", "why": "역대입 잔차 초과", "residual": r}
    return {"status": "unique", "x": x, "residual": r}


def _selftest():
    W, N1 = 0.09, 100.0
    # 1) ROIC_T = WACC 이면 g_T가 터미널 가치에서 소거된다
    tvs = [terminal_fcff(N1, 0.0, W, g, W)["TV_H"] for g in (0.0, 0.02, 0.03)]
    assert max(tvs) - min(tvs) < 1e-9 and abs(tvs[0] - N1 / W) < 1e-9
    # 2) 터미널 할인 두 방법 동일: TV_H/DF_H == CF_{H+1}/DF_{H+1} + TV_{H+1}/DF_{H+1}
    t = terminal_fcff(100.0, 20.0, 0.12, 0.03, 0.09)
    H, k = 5, 0.09
    m1 = t["TV_H"] / (1 + k) ** H
    m2 = t["CF_H1"] / (1 + k) ** (H + 1) + t["CF_H1"] * 1.03 / (k - 0.03) / (1 + k) ** (H + 1)
    assert abs(m1 - m2) < 1e-9
    # 3) 자기주식법 닫힌 해 == 반복 고정점
    E, S, tr = 10000.0, 100.0, [(5.0, 40.0), (3.0, 90.0), (4.0, 120.0)]
    cf = tsm_closed_form(E, S, tr)
    P = E / S
    for _ in range(500):
        P = E / (S + sum(n * (1 - K / P) for n, K in tr if K < P))
    assert cf["status"] == "ok" and abs(cf["per_share"] - P) < 1e-9 and cf["check_residual"] < 1e-9
    assert all_shares_lower(E, S, tr) <= cf["per_share"]
    # 4) 구간별 할인율 누적
    assert abs(disc_factors([1, 2], [0.1, 0.2])[1] - 1.1 * 1.2) < 1e-12
    # 5) 역산 상태
    assert inverse_linear(lambda x: 2 * x + 1, 0, 10, 9, 1e-9)["status"] == "unique"
    assert inverse_linear(lambda x: 5.0, 0, 10, 5.0, 1e-9)["status"] == "multiple"
    assert inverse_linear(lambda x: 5.0, 0, 10, 7.0, 1e-9)["status"] == "no_root_in_domain"
    assert inverse_linear(lambda x: x * x, 0, 10, 9, 1e-9)["status"] == "not_solved"
    # 6) 시나리오 delta 재현
    base = {"rev0": 1000.0, "g": [0.1] * 3, "margin": [0.2] * 3, "tax": [0.22] * 3, "s2c": 2.0, "k": 0.09,
            "times": [1, 2, 3], "t_H": 3, "g_T": 0.02, "roic_T": 0.09, "bridge": {"debt": 100.0}, "S": 10.0}
    r0, r1 = run_fcff(base), run_case(base, {"margin": [0.25] * 3})
    assert r0["status"] == r1["status"] == "ok" and r1["equity"] > r0["equity"]
    print("selftest ok", ENGINE_VERSION)


_selftest()
