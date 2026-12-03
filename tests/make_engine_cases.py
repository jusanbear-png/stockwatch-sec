"""shared/engine_cases.json 생성기 — 원본 B_engine.py로 계산한 기대값(JS 이식본 일치 시험용). 엔진을 바꾸면 다시 실행한다."""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'engine'))
import B_engine as E

BASE = {"rev0": 1000.0, "g": [0.12, 0.1, 0.08, 0.06, 0.04], "margin": [0.18] * 5, "tax": [0.24] * 5, "s2c": 1.8,
        "k": 0.095, "times": [0.75, 1.75, 2.75, 3.75, 4.75], "t_H": 4.75, "g_T": 0.025, "roic_T": 0.095,
        "bridge": {"nonop": 120.0, "debt": 300.0, "nci": 15.0}, "S": 50.0}
CASES = [
    ("base", {}),
    ("margin_up", {"margin": [0.22] * 5}),
    ("no_growth", {"g": [0.0] * 5}),
    ("shrink", {"g": [-0.05] * 5}),
    ("moat", {"roic_T": 0.125}),
    ("k_list", {"k": [0.09, 0.09, 0.1, 0.1, 0.11]}),
    ("integer_times", {"times": [1, 2, 3, 4, 5], "t_H": 5}),
    ("options", {"tranches": [(2.0, 5.0), (1.5, 40.0), (3.0, 200.0)], "rsu": 1.0}),
    ("loss_partial", {"margin": [-0.05] * 5}),
    ("k_le_g", {"k": 0.02}),
    ("equity_negative", {"bridge": {"debt": 99999.0}}),
]

def strip(r):
    o = {"status": r["status"], "fcf": r["fcf"], "terminal_status": r["terminal"]["status"]}
    if r["terminal"]["status"] == "ok":
        o["TV_H"] = r["terminal"]["TV_H"]
    if r["status"] == "ok":
        o.update(EV=r["EV"], equity=r["equity"], terminal_share=r["terminal_share"], ps_status=r["per_share"]["status"],
                 per_share=r["per_share"].get("per_share"), per_share_lower=r["per_share_lower"])
    else:
        o["pv_explicit_only"] = r["pv_explicit_only"]
    return o

out = {"engine": E.ENGINE_VERSION, "base": BASE, "cases": []}
for name, d in CASES:
    out["cases"].append({"name": name, "delta": d, "expect": strip(E.run_case(BASE, d))})
out["tsm"] = [{"E": 10000.0, "S": 100.0, "tr": [(5.0, 40.0), (3.0, 90.0), (4.0, 120.0)], "expect": E.tsm_closed_form(10000.0, 100.0, [(5.0, 40.0), (3.0, 90.0), (4.0, 120.0)])}]
out["terminal"] = [{"args": a, "expect": E.terminal_fcff(*a)} for a in [(100.0, 20.0, 0.12, 0.03, 0.09), (100.0, 0.0, 0.09, 0.02, 0.09), (100.0, 0.0, 0.09, 0.1, 0.09), (-5.0, 0.0, 0.09, 0.02, 0.09)]]
json.dump(out, open(os.path.join(os.path.dirname(__file__), '..', 'shared', 'engine_cases.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('cases', len(out['cases']))
