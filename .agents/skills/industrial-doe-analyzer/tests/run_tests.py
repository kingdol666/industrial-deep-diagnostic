#!/usr/bin/env python
"""Test runner for industrial-doe-analyzer (plan AC1-AC8).

Usage (from repo root, inside the uv venv):
  uv run --project .claude/shared/scripts python \
      .claude/skills/industrial-doe-analyzer/tests/run_tests.py [case|all]

Cases:
  F1  2^3 full factorial x2 replicates (seed 42)   -> AC1 + gate + headless
  F2  2^(4-1) fractional, D=ABC, resolution IV     -> AC2 (aliasing disclosure)
  F3  CCD with quadratic ground truth              -> AC7 (stationary point recovery)
  F4  observational AR(1) lag-3 truth + trend trap -> AC3 (anti-spurious chain)
  F5  stability/capability with planted drift      -> AC4 (change point + Cp/Cpk)
  F6  unbalanced 2^2 with interaction              -> P0-5 (ss_extra_ss = independent
      reduced-model refit; UNBALANCED_DESIGN caveat)
  F7  observational minimize-goal                  -> P0-1 (delta>0, ci95 brackets it)
  F8  dual-response observational                  -> P0-2 (per-target dR2 contribution)
  F9  constant response, designed                  -> P0-3 (strict JSON, adj_r2 null)
  F10 6-row tiny data                              -> P0-4 (0 plots legal, gate PASS)
  F11 "Runtime (s)" + real date col                -> P0-6 (time axis picks the date)
  F12 2^3 single rep + constant factor             -> P0-8 (model_spec.term_status
                                                      reason codes: insufficient_df /
                                                      aliased / zero_variance)
  tamper  G1/G3/G4 gate negative battery           -> AC5
  conflict  same-factor disjoint windows           -> P0-7 (chosen = higher |delta|)
  report-D designed report (F3 CCD)                -> Phase C (sections trim + G7 + tamper)
  report-O observational report (F4)               -> Phase C (mode trim + G7)
  trend-block observational trend_confounded pair  -> Phase C fix (no window, watchlist)
  conc-rules grade checklist v2 + limitations      -> Phase C fix (balanced None,
                                                      model_adequacy, model/corr inheritance)
"""

import itertools
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
SCRIPTS = SKILL / "scripts"
REPO = SKILL.parents[2]
SHARED = REPO / ".claude" / "shared"
# The suite writes run artifacts and adapter outputs next to its fixtures.
# Run against a private copy so the committed fixtures stay pristine. Keep the
# copy inside the repo — path-containment guards reject system temp dirs.
_SOURCE_FIXTURES = (HERE / "fixtures").resolve()
FIXTURES = Path(tempfile.mkdtemp(prefix=".tmp-fixtures-", dir=HERE)).resolve()
if _SOURCE_FIXTURES.is_dir():
    shutil.copytree(_SOURCE_FIXTURES, FIXTURES, dirs_exist_ok=True)

ANALYZE = SCRIPTS / "analyze.py"
GATE = SCRIPTS / "quality_gate.mjs"

RESULTS = []


def record(case, ok, detail=""):
    RESULTS.append((case, ok, detail))
    print(f"  {'PASS' if ok else 'FAIL'}  {case}  {'' if ok else detail}")


def make_run(name, df, ctx):
    """Fixture dir is ALWAYS a direct child of the fixtures root (containment
    guard before any directory creation)."""
    safe_name = Path(str(name)).name
    run_dir = (FIXTURES / safe_name / "run").resolve()
    if FIXTURES not in run_dir.parents:
        raise ValueError(f"fixture path escaped fixtures root: {name}")
    (run_dir / "00_input").mkdir(parents=True, exist_ok=True)
    df.to_csv(run_dir / "00_input" / "data.csv", index=False)
    if ctx is not None:
        ctx_payload = json.dumps(ctx, ensure_ascii=False, indent=2)
        (run_dir / "00_input" / "analysis_context.json").write_text(
            ctx_payload, encoding="utf-8")
    return run_dir


def run_analyze(run_dir):
    return subprocess.run(
        [sys.executable, str(ANALYZE), "all", "--run-dir", str(run_dir)],
        capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=600, shell=False)


def run_gate(run_dir):
    return subprocess.run(
        ["node", str(GATE), str(run_dir),
         "--skill-path", str(SKILL), "--shared-path", str(SHARED)],
        capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300, shell=False)


def read(run_dir, rel):
    return json.loads((Path(run_dir) / rel).read_text(encoding="utf-8"))


# ---------------------------------------------------------------- fixtures

def fixture_f1():
    rng = np.random.default_rng(42)
    rows = []
    for _rep in range(2):
        for a, b, c in itertools.product([-1, 1], repeat=3):
            y = 50 + 2.0 * a - 1.5 * b + 0.0 * c + 0.3 * a * b + rng.normal(0, 0.3)
            rows.append({"A": a, "B": b, "C": c, "quality": round(float(y), 4)})
    df = pd.DataFrame(rows)
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "quality", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "A", "type": "numeric"}, {"col": "B", "type": "numeric"},
                       {"col": "C", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F1 fixture"]}}
    return make_run("F1", df, ctx), ctx


def fixture_f2():
    rng = np.random.default_rng(7)
    rows = []
    for _rep in range(2):
        for a, b, c in itertools.product([-1, 1], repeat=3):
            d = a * b * c
            y = 40 + 1.5 * a - 0.8 * b + 0.3 * c + rng.normal(0, 0.4)
            rows.append({"A": a, "B": b, "C": c, "D": d, "yield": round(float(y), 4)})
    df = pd.DataFrame(rows)
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "yield", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": n, "type": "numeric"} for n in "ABCD"],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F2 fixture"]}}
    return make_run("F2", df, ctx), ctx


def fixture_f3():
    rng = np.random.default_rng(11)
    alpha = 1.682
    rows = []
    for a, b, c in itertools.product([-1, 1], repeat=3):
        rows.append((a, b, c))
    for f in [-1, 1]:  # axial
        rows.append((f * alpha, 0, 0))
        rows.append((0, f * alpha, 0))
        rows.append((0, 0, f * alpha))
    for _ in range(6):  # center
        rows.append((0, 0, 0))
    data = []
    for a, b, c in rows:
        y = 60 + 2 * a - 3 * b + 1 * c - 2 * a * a - 1.5 * b * b - 1 * c * c \
            + rng.normal(0, 0.5)
        data.append({"temp": a, "pressure": b, "flow": c, "purity": round(float(y), 4)})
    df = pd.DataFrame(data)
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "purity", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": n, "type": "numeric"}
                       for n in ("temp", "pressure", "flow")],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F3 fixture"]}}
    return make_run("F3", df, ctx), ctx


def fixture_f4():
    rng = np.random.default_rng(13)
    n = 600
    t = np.arange(n, dtype=float)
    x1 = np.zeros(n)
    x1[0] = rng.normal()
    for i in range(1, n):
        x1[i] = 0.9 * x1[i - 1] + rng.normal()
    x1_lag = np.empty(n)
    x1_lag[:3] = x1[:3]
    x1_lag[3:] = x1[:-3]
    y = 0.8 * x1_lag + 0.02 * t + rng.normal(0, 0.3, n)
    x2 = 0.05 * t + rng.normal(0, 0.5, n)   # shared trend -> spurious pair
    x3 = rng.normal(0, 1, n)                 # independent control
    df = pd.DataFrame({"t": t, "x1": x1, "x2": x2, "x3": x3, "y": y})
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "y", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "x1", "type": "numeric"}, {"col": "x2", "type": "numeric"},
                       {"col": "x3", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": "t",
           "group_col": None, "run_order_col": None, "max_lag": 10, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F4 fixture"]}}
    return make_run("F4", df, ctx), ctx


def fixture_f5():
    rng = np.random.default_rng(17)
    n = 300
    mean = np.where(np.arange(n) < 100, 50.0, 52.0)
    y = mean + rng.normal(0, 1.0, n)
    p = 20 + rng.normal(0, 0.8, n)
    df = pd.DataFrame({"t": np.arange(n, dtype=float), "p": p, "y": np.round(y, 4)})
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "y", "goal": "target", "lsl": 46.0,
                          "usl": 54.0, "target": 50.0, "weight": None}],
           "factors": [{"col": "p", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": "t",
           "group_col": None, "run_order_col": None, "max_lag": 10, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F5 fixture"]}}
    return make_run("F5", df, ctx), ctx


# ---------------------------------------------------------------- strict JSON

def _no_nonfinite_constant(tok):
    raise AssertionError(f"non-standard JSON constant in artifact: {tok}")


def strict_parse(path):
    """json.loads that rejects Infinity/-Infinity/NaN literals + walk check."""
    text = Path(path).read_text(encoding="utf-8")
    obj = json.loads(text, parse_constant=_no_nonfinite_constant)

    def walk(v):
        if isinstance(v, dict):
            return all(walk(x) for x in v.values())
        if isinstance(v, list):
            return all(walk(x) for x in v)
        if isinstance(v, float):
            return v == v and v not in (float("inf"), float("-inf"))
        return True
    assert walk(obj), "non-finite float survived strict parse"
    return obj


ARTIFACTS = [
    "00_input/analysis_context.json",
    "01_profile/data_profile.json",
    "02_analysis/effect_table.json",
    "02_analysis/model.json",
    "02_analysis/correlation_report.json",
    "02_analysis/stability_report.json",
    "03_figures/plot_manifest.json",
    "conclusions/recommendations.json",
    "conclusions/doe_conclusion.json",
]


# ---------------------------------------------------------------- fixtures

def fixture_f6():
    """Unbalanced 2^2 with an interaction, deterministic (noise-free) response."""
    rows, reps = [], {(-1, -1): 3, (-1, 1): 2, (1, -1): 5, (1, 1): 2}
    for (a, b), k in reps.items():
        for _ in range(k):
            y = 50.0 + 2.0 * a - 1.5 * b + 1.2 * a * b
            rows.append({"A": a, "B": b, "yield": round(y, 6)})
    df = pd.DataFrame(rows)
    ctx = {"data_path": "00_input/data.csv", "mode_override": "designed",
           "responses": [{"col": "yield", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "A", "type": "numeric"},
                       {"col": "B", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F6 fixture"]}}
    return make_run("F6", df, ctx), df


def fixture_f7():
    rng = np.random.default_rng(23)
    n = 400
    t = np.arange(n, dtype=float)
    x = 60.0 + 0.05 * t + rng.normal(0, 1.0, n)
    y = 200.0 - 1.5 * x + rng.normal(0, 0.8, n)   # x up -> y down (minimize goal)
    df = pd.DataFrame({"t": t, "x": np.round(x, 3), "y": np.round(y, 4)})
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "y", "goal": "minimize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "x", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": "t",
           "group_col": None, "run_order_col": None, "max_lag": 10, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F7 fixture"]}}
    return make_run("F7", df, ctx), ctx


def fixture_f8():
    rng = np.random.default_rng(29)
    n = 300
    t = np.arange(n, dtype=float)
    x1 = rng.normal(50, 5, n)
    x2 = rng.normal(10, 2, n)
    y1 = 3.0 * x1 + rng.normal(0, 0.5, n)
    y2 = 2.0 * x2 + rng.normal(0, 0.5, n)
    df = pd.DataFrame({"t": t, "x1": np.round(x1, 3), "x2": np.round(x2, 3),
                       "y1": np.round(y1, 4), "y2": np.round(y2, 4)})
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "y1", "goal": "maximize", "lsl": None, "usl": None,
                          "target": None, "weight": None},
                         {"col": "y2", "goal": "maximize", "lsl": None, "usl": None,
                          "target": None, "weight": None}],
           "factors": [{"col": "x1", "type": "numeric"},
                       {"col": "x2", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": "t",
           "group_col": None, "run_order_col": None, "max_lag": 10, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F8 fixture"]}}
    return make_run("F8", df, ctx), ctx


def fixture_f9():
    rows = []
    for _rep in range(2):
        for a, b in itertools.product([-1, 1], repeat=2):
            rows.append({"A": a, "B": b, "quality": 88.0})   # constant response
    df = pd.DataFrame(rows)
    ctx = {"data_path": "00_input/data.csv", "mode_override": None,
           "responses": [{"col": "quality", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "A", "type": "numeric"}, {"col": "B", "type": "numeric"}],
           "blocks": [], "covariates": [], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F9 fixture"]}}
    return make_run("F9", df, ctx), ctx


def fixture_f10():
    df = pd.DataFrame({
        "speed": ["lo", "hi", "lo", "hi", "lo", "hi"],
        "yield": [4.9, 7.2, 5.1, 6.8, 5.0, 7.5]})
    return make_run("F10", df, None)   # no context -> auto-inference path


def fixture_f11():
    n = 40
    dates = pd.date_range("2026-01-01", periods=n, freq="D").strftime("%Y-%m-%d")
    runtime = np.linspace(500, 2500, n).round(1)   # numeric, name contains "time"
    temp = np.linspace(140, 200, n).round(1)
    yld = (50 + 0.4 * (temp - 140)).round(2)
    df = pd.DataFrame({"Runtime (s)": runtime, "日期": dates,
                       "temp": temp, "yield": yld})
    return make_run("F11", df, None)   # no context -> auto-inference path


def fixture_f12():
    """2^3 single-rep full factorial + one covariate + one constant factor.
    The extra covariate column saturates the 8-run design (df_resid=0) so the
    saturation guard pools A:B (insufficient_df); the 3-way interaction is
    dropped at matrix build (aliased); Z is not estimable (zero_variance).
    All three model_spec.term_status reason codes from one fixture."""
    rng = np.random.default_rng(31)
    rows = []
    # hand-picked (NON factor-linear) covariate values: a linspace over the
    # factorial run order would be exactly 2A + B + C/2 + const -> rank-deficient
    ambient = [21.3, 18.7, 24.9, 19.2, 23.1, 18.1, 25.0, 20.4]
    for i, (a, b, c) in enumerate(itertools.product([-1, 1], repeat=3)):
        rows.append({"A": a, "B": b, "C": c, "Z": 42.0, "ambient": ambient[i],
                     "yield": round(50.0 + 2.0 * a - 1.5 * b + 0.1 * ambient[i]
                                    + float(rng.normal(0, 0.3)), 4)})
    df = pd.DataFrame(rows)
    ctx = {"data_path": "00_input/data.csv", "mode_override": "designed",
           "responses": [{"col": "yield", "goal": "maximize", "lsl": None,
                          "usl": None, "target": None, "weight": None}],
           "factors": [{"col": "A", "type": "numeric"}, {"col": "B", "type": "numeric"},
                       {"col": "C", "type": "numeric"}, {"col": "Z", "type": "numeric"}],
           "blocks": [], "covariates": ["ambient"], "index_cols": [], "time_col": None,
           "group_col": None, "run_order_col": None, "max_lag": 20, "alpha": 0.05,
           "effect_size_threshold": 0.01, "constraints": [],
           "inference": {"assigned_by": "user", "notes": ["F12 fixture"]}}
    return make_run("F12", df, ctx)


# ---------------------------------------------------------------- cases

def case_f1():
    print("== F1: 2^3 full factorial x2 replicates (AC1) ==")
    run_dir, _ = fixture_f1()
    proc = run_analyze(run_dir)
    record("F1.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    eff = read(run_dir, "02_analysis/effect_table.json")
    fam = eff["families"][0]
    tests = {t["term"]: t for t in fam["tests"]}
    record("F1.sign_A_positive", tests["A"]["coefficient"] > 1.0,
           f"coefA={tests['A']['coefficient']}")
    record("F1.sign_B_negative", tests["B"]["coefficient"] < -1.0,
           f"coefB={tests['B']['coefficient']}")
    record("F1.q_A_sig", tests["A"]["q_value_bh"] < 0.05, str(tests["A"]["q_value_bh"]))
    record("F1.q_B_sig", tests["B"]["q_value_bh"] < 0.05, str(tests["B"]["q_value_bh"]))
    record("F1.q_C_not_sig", (tests["C"]["q_value_bh"] or 1) > 0.05,
           str(tests["C"]["q_value_bh"]))
    truth = {"A": 2.0, "B": -1.5, "C": 0.0, "A:B": 0.3, "A:C": 0.0, "B:C": 0.0}
    est = {k: abs(tests[k]["coefficient"]) for k in truth if k in tests}
    from scipy.stats import spearmanr
    keys = sorted(est)
    rho = spearmanr([est[k] for k in keys],
                    [abs(truth[k]) for k in keys]).statistic
    record("F1.effect_rank_corr>=0.9", rho >= 0.9, f"rho={rho}")
    top2 = sorted(est, key=est.get, reverse=True)[:2]
    record("F1.top2_are_A_B", set(top2) == {"A", "B"}, str(top2))
    recs = read(run_dir, "conclusions/recommendations.json")
    wfact = {w["factor"] for w in recs["operating_windows"]}
    record("F1.window_A_present", "A" in wfact, str(wfact))
    conc = read(run_dir, "conclusions/doe_conclusion.json")
    record("F1.authored_by_script", conc["authored_by"] == "script", "")
    record("F1.grade_A_or_A-", conc["evidence_grade"] in ("A", "A-"),
           conc["evidence_grade"])
    gate = run_gate(run_dir)
    record("F1.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f2():
    print("== F2: 2^(4-1) fractional factorial, resolution IV (AC2) ==")
    run_dir, _ = fixture_f2()
    proc = run_analyze(run_dir)
    record("F2.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    profile = read(run_dir, "01_profile/data_profile.json")
    design = profile["design"]
    record("F2.design_fractional", design["design_type"] == "fractional_factorial",
           design["design_type"])
    record("F2.resolution_IV", design.get("resolution") == 4,
           str(design.get("resolution")))
    record("F2.generator_D=ABC", "D = ABC" in (design.get("generators") or []),
           str(design.get("generators")))
    ab_aliases = (design.get("alias_chains") or {}).get("AB", [])
    record("F2.AB_aliased_with_CD", "CD" in ab_aliases, str(ab_aliases))
    eff = read(run_dir, "02_analysis/effect_table.json")
    fam = eff["families"][0]
    aliased_2fi = [t for t in fam["tests"] if ":" in t["term"]
                   and t.get("estimable") is False]
    record("F2.aliased_2fi_marked", len(aliased_2fi) >= 1,
           json.dumps([(t["term"], t.get("estimable"),
                        t.get("reason_code")) for t in fam["tests"]]))
    record("F2.aliased_reason_code",
           all(t.get("reason_code") == "aliased" for t in aliased_2fi),
           str([(t["term"], t.get("reason_code")) for t in aliased_2fi]))
    record("F2.aliased_rows_no_q",
           all(t.get("q_value_bh") is None for t in aliased_2fi),
           str([(t["term"], t.get("q_value_bh")) for t in aliased_2fi]))
    record("F2.main_estimable",
           any(t["term"] == "A" and t.get("estimable") and t.get("p_value") is not None
               for t in fam["tests"]),
           json.dumps([(t["term"], t.get("p_value")) for t in fam["tests"]]))
    # P0-8: every DECLARED term absent from the estimates carries a reason code
    spec = eff["model_spec"]
    ts = spec.get("term_status") or {}
    declared = (set(spec["main_effects"]) | set(spec["interactions"])
                | set(spec.get("quadratic") or []) | set(spec.get("blocks") or [])
                | set(spec.get("covariates") or []))
    record("F2.term_status_covers_declared", set(ts) == declared,
           f"declared={sorted(declared)} status={sorted(ts)}")
    dropped = sorted(k for k, v in ts.items()
                     if not v.get("estimated") and v.get("reason_code") == "aliased")
    record("F2.aliased_drops_reasoned",
           dropped == ["B:C", "B:D", "C:D"],
           f"dropped={dropped} status={json.dumps(ts, ensure_ascii=False)[:300]}")
    record("F2.estimated_mains",
           all(ts.get(t, {}).get("estimated") for t in ("A", "B", "C", "D")),
           str({t: ts.get(t) for t in ("A", "B", "C", "D")}))
    gate = run_gate(run_dir)
    record("F2.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f3():
    print("== F3: CCD quadratic recovery (AC7) ==")
    run_dir, _ = fixture_f3()
    proc = run_analyze(run_dir)
    record("F3.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    profile = read(run_dir, "01_profile/data_profile.json")
    record("F3.detected_ccd", profile["design"]["design_type"] == "rsm_ccd",
           profile["design"]["design_type"])
    model = read(run_dir, "02_analysis/model.json")[0]
    st = model.get("stationary_point")
    record("F3.stationary_present", st is not None, "no stationary point")
    if not st:
        return
    expected_raw = {"temp": 0.5, "pressure": -1.0, "flow": 0.5}
    errs = {k: abs(st["raw"][k] - v) for k, v in expected_raw.items()}
    tol = 0.05 * 2 * 1.682  # 5% of the raw factor range
    record("F3.stationary_within_5pct", max(errs.values()) <= tol,
           f"errs={errs} tol={round(tol, 3)}")
    record("F3.classified_max", st["classification"] == "max", st["classification"])
    record("F3.inside_region", st["inside_design_region"] is True, "")
    # Phase C grade rules: CCD balanced is None (not a fail) and the quadratic
    # ground truth leaves lack-of-fit non-significant -> every evaluable gate
    # passes -> grade A (recomputed under the new checklist, not the old A-).
    conc = read(run_dir, "conclusions/doe_conclusion.json")
    record("F3.balanced_not_rated", conc["grade_checklist"]["balanced"] is None,
           str(conc["grade_checklist"]))
    record("F3.model_adequacy_ok", conc["grade_checklist"]["model_adequacy_ok"] is True,
           str(conc["grade_checklist"]))
    record("F3.grade_A_under_new_rules", conc["evidence_grade"] == "A",
           conc["evidence_grade"])
    gate = run_gate(run_dir)
    record("F3.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f4():
    print("== F4: observational lag-3 truth + trend trap (AC3) ==")
    run_dir, _ = fixture_f4()
    proc = run_analyze(run_dir)
    record("F4.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    corr = read(run_dir, "02_analysis/correlation_report.json")
    pairs = {(p["target"], p["parameter"]): p for p in corr["pairs"]}
    p1 = pairs.get(("y", "x1"))
    record("F4.pair_x1_present", p1 is not None, str(list(pairs)))
    if p1:
        # core_stats CCF convention: best_lag < 0 means the PARAMETER led the
        # target (target(t) ~ param(t+lag)); x1 leads y by 3 -> lag = -3
        record("F4.lag3_detected", p1.get("best_lag") == -3, str(p1.get("best_lag")))
        record("F4.x1_verdict_not_fail",
               p1.get("anti_spurious_verdict") in ("PASS", "CAUTION"),
               p1.get("anti_spurious_verdict"))
    p2 = pairs.get(("y", "x2"))
    record("F4.pair_x2_present", p2 is not None, "")
    if p2:
        record("F4.x2_trend_confounded", p2.get("trend_confounded") is True,
               f"r={p2['r']} detrended={p2.get('detrended_r')}")
        record("F4.x2_not_pass", p2.get("anti_spurious_verdict") in ("CAUTION", "FAIL"),
               p2.get("anti_spurious_verdict"))
    bad = [p for p in corr["pairs"]
           if abs(p.get("r") or 0) >= 0.3 and not p.get("anti_spurious_verdict")]
    record("F4.all_r03_have_verdicts", not bad, str(bad[:2]))
    recs = read(run_dir, "conclusions/recommendations.json")
    wins_ = recs["operating_windows"]
    record("F4.windows_exist", len(wins_) >= 1, str(len(wins_)))
    record("F4.all_confirmation_needed",
           all(w["confirmation_needed"] is True for w in wins_),
           json.dumps([w.get("confirmation_needed") for w in wins_]))
    record("F4.confidence_low", all(w["confidence"] == "low" for w in wins_), "")
    record("F4.confirmations_present", len(recs["confirmations"]) >= 1, "")
    conc = read(run_dir, "conclusions/doe_conclusion.json")
    record("F4.grade_B", conc["evidence_grade"] == "B", conc["evidence_grade"])
    gate = run_gate(run_dir)
    record("F4.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f5():
    print("== F5: stability/capability with planted drift (AC4) ==")
    run_dir, _ = fixture_f5()
    proc = run_analyze(run_dir)
    record("F5.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    stab = read(run_dir, "02_analysis/stability_report.json")
    cps = [c for c in stab["change_points"] if c["response"] == "y"]
    record("F5.change_point_found", bool(cps and cps[0]["positions"]),
           json.dumps(stab["change_points"]))
    if cps and cps[0]["positions"]:
        cp0 = cps[0]["positions"][0]
        record("F5.cp_localized", abs(cp0 - 100) <= 25, f"cp={cp0}")
    cap = next(c for c in stab["capability"] if c["response"] == "y")
    # reference implementation: same formulas recomputed from the raw fixture
    x = pd.to_numeric(pd.read_csv(Path(run_dir) / "00_input" / "data.csv")["y"],
                      errors="coerce").dropna()
    mr = x.diff().abs().dropna().mean()
    sigma_within = float(mr) / 1.128
    mean, s = float(x.mean()), float(x.std(ddof=1))
    exp_cpk = min((54.0 - mean) / (3 * sigma_within), (mean - 46.0) / (3 * sigma_within))
    record("F5.cpk_label_honest", "MRbar" in (cap.get("cpk_label") or ""),
           str(cap.get("cpk_label")))
    record("F5.cpk_matches_reference", cap.get("cpk") is not None
           and abs(cap["cpk"] - exp_cpk) < 1e-6,
           f"got={cap.get('cpk')} exp={round(exp_cpk, 6)}")
    record("F5.ppk_present", cap.get("ppk") is not None, "")
    gate = run_gate(run_dir)
    record("F5.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_tamper():
    print("== tamper: gate negative battery (AC5) ==")
    base = FIXTURES
    base.mkdir(parents=True, exist_ok=True)

    # G1: effect row missing q WITHOUT reason_code -> FAIL
    t1 = (base / "tamper_g1").resolve()
    if FIXTURES not in t1.parents:
        raise ValueError("fixture escaped root")
    (t1 / "01_profile").mkdir(parents=True, exist_ok=True)
    (t1 / "02_analysis").mkdir(parents=True, exist_ok=True)
    (t1 / "01_profile" / "data_profile.json").write_text(json.dumps(
        {"design": {"mode": "designed", "design_type": "full_factorial"}}),
        encoding="utf-8")
    (t1 / "02_analysis" / "effect_table.json").write_text(json.dumps({
        "generated_at": "t", "mode": "designed",
        "model_spec": {"main_effects": [], "interactions": [], "quadratic": []},
        "coding": {"method": "deviation", "continuous_scaling": "x"},
        "families": [{"response": "y", "tests": [{"term": "A", "coefficient": 1.0,
                                                  "estimable": True, "n": 16,
                                                  "p_value": 0.01,
                                                  "q_value_bh": None}],
                      "df_resid": 8, "r_squared": 0.5}],
        "multiple_testing": {"method": "BH", "n_families": 1, "total_tests": 1,
                             "total_significant_q05": 1}}), encoding="utf-8")
    g1 = run_gate(t1)
    record("tamper.G1_fails", g1.returncode == 1 and "G1_" in g1.stdout,
           f"rc={g1.returncode} out={g1.stdout[-300:]}")

    # G3/G4: observational window out of range + confirmation flag off -> FAIL
    t2 = (base / "tamper_g34").resolve()
    if FIXTURES not in t2.parents:
        raise ValueError("fixture escaped root")
    (t2 / "01_profile").mkdir(parents=True, exist_ok=True)
    (t2 / "conclusions").mkdir(parents=True, exist_ok=True)
    (t2 / "01_profile" / "data_profile.json").write_text(json.dumps(
        {"design": {"mode": "observational", "design_type": "observational"}}),
        encoding="utf-8")
    (t2 / "conclusions" / "doe_conclusion.json").write_text(json.dumps(
        {"analysis_mode": "observational"}), encoding="utf-8")
    (t2 / "conclusions" / "recommendations.json").write_text(json.dumps({
        "contract_version": "1.0", "audience": "downstream_agent",
        "operating_windows": [{"id": "OW-001", "factor": "temp",
                               "factor_unit": "C", "response": "y",
                               "range": [500.0, 600.0],
                               "expected_effect": {"delta": 1.0,
                                                   "direction_semantics": "per unit",
                                                   "ci95": None, "unit": None},
                               "confidence": "low", "fdr_q": None,
                               "sample_size": 10, "evidence_refs": [],
                               "extrapolation": False,
                               "confirmation_needed": False}],
        "current_baseline": {"point": {}},
        "response_specs": {}, "confirmations": [], "watchlist": [],
        "constraints": [],
        "applicability_domain": {"n_rows": 10, "time_span": None, "regime": None,
                                 "factor_observed_ranges": {"temp": {"min": 0.0,
                                                                     "max": 100.0}}},
        "invalidation_conditions": [], "usage_rules": [],
        "provenance": {"input_sha256": "x", "script_version": "1", "seed": None,
                       "authored_by": "script"}}), encoding="utf-8")
    g34 = run_gate(t2)
    record("tamper.G3_fails", g34.returncode == 1 and "FAIL G3_" in g34.stdout,
           f"rc={g34.returncode} out={g34.stdout[-300:]}")
    record("tamper.G4_fails", g34.returncode == 1 and "FAIL G4_" in g34.stdout,
           f"rc={g34.returncode} out={g34.stdout[-300:]}")


def case_f6():
    print("== F6: unbalanced 2^2 with interaction (P0-5 extra-SS semantics) ==")
    run_dir, df = fixture_f6()
    proc = run_analyze(run_dir)
    record("F6.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    profile = read(run_dir, "01_profile/data_profile.json")
    record("F6.design_mode_designed", profile["design"].get("mode") == "designed",
           str(profile["design"].get("mode")))
    codes = [c.get("code") for c in profile.get("caveats", [])]
    record("F6.unbalanced_caveat", "UNBALANCED_DESIGN" in codes, str(codes))

    # independent reference: hand-built reduced-model refit (single deletion),
    # deviation coding per method-notes C1 — (x - midrange) / half_range —
    # interaction = product. (Centering convention matters here: unbalanced
    # extra-SS is coding-dependent, which is exactly the documented caveat.)
    a_raw = df["A"].to_numpy(dtype=float)
    b_raw = df["B"].to_numpy(dtype=float)
    y = df["yield"].to_numpy(dtype=float)

    def code(v):
        lo, hi = float(np.min(v)), float(np.max(v))
        return (v - (lo + hi) / 2.0) / ((hi - lo) / 2.0)

    a, b = code(a_raw), code(b_raw)
    ab = a * b

    def rss(cols):
        X = np.column_stack([np.ones(len(y))] + list(cols))
        beta, *_ = np.linalg.lstsq(X, y, rcond=None)
        r = y - X @ beta
        return float(r @ r)

    full = rss([a, b, ab])
    ref = {"A": rss([b, ab]) - full,
           "B": rss([a, ab]) - full,
           "A:B": rss([a, b]) - full}

    eff = read(run_dir, "02_analysis/effect_table.json")
    tests = {t["term"]: t for t in eff["families"][0]["tests"]}
    record("F6.no_ss_type2_key", all("ss_type2" not in t for t in tests.values()),
           str(list(tests.values())[0].keys()))
    for term, expect in ref.items():
        got = tests[term].get("ss_extra_ss")
        record(f"F6.ss_extra_ss[{term}]", got is not None
               and abs(got - expect) <= 1e-5, f"got={got} expect={round(expect, 6)}")
    gate = run_gate(run_dir)
    record("F6.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f7():
    print("== F7: observational minimize-goal window CI consistency (P0-1) ==")
    run_dir, _ = fixture_f7()
    proc = run_analyze(run_dir)
    record("F7.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    recs = read(run_dir, "conclusions/recommendations.json")
    wins_ = recs["operating_windows"]
    record("F7.windows_exist", len(wins_) >= 1, str(len(wins_)))
    if not wins_:
        return
    for w in wins_:
        d = w["expected_effect"]["delta"]
        ci = w["expected_effect"]["ci95"]
        record(f"F7[{w['id']}].delta_positive", d is not None and d > 0,
               f"delta={d} ci95={ci}")
        record(f"F7[{w['id']}].ci_brackets_delta",
               ci is not None and ci[0] <= d <= ci[1],
               f"delta={d} ci95={ci}")
        record(f"F7[{w['id']}].semantics_goal_corrected",
               "方向已按目标校正" in (w["expected_effect"].get("direction_semantics") or ""),
               w["expected_effect"].get("direction_semantics"))
    gate = run_gate(run_dir)
    record("F7.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f8():
    print("== F8: per-target dR2 contribution (P0-2) ==")
    run_dir, _ = fixture_f8()
    proc = run_analyze(run_dir)
    record("F8.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    corr = read(run_dir, "02_analysis/correlation_report.json")
    pairs = {(p["target"], p["parameter"]): p for p in corr["pairs"]}
    record("F8.pairs_present", len(pairs) >= 4, str(list(pairs)))
    if len(pairs) < 4:
        return

    # reference: the SAME _contribution applied per target on the raw fixture
    sys.path.insert(0, str(SCRIPTS))
    from doestats.correlation import _contribution
    df = pd.read_csv(Path(run_dir) / "00_input" / "data.csv")
    refs = {}
    for target in ("y1", "y2"):
        refs[target] = _contribution(df, target, ["x1", "x2"])[0]

    record("F8.refs_discriminate", refs["y1"]["x1"] != refs["y2"]["x1"],
           f"y1={refs['y1']['x1']} y2={refs['y2']['x1']}")
    ok = True
    detail = []
    for (target, param), p in sorted(pairs.items()):
        got = p.get("contribution_delta_r2")
        expect = refs.get(target, {}).get(param)
        if got is None and expect is None:
            continue
        if got is None or expect is None or abs(got - expect) > 1e-9:
            ok = False
            detail.append(f"{target}~{param}: got={got} expect={expect}")
    record("F8.contribution_per_target", ok, "; ".join(detail[:4]))
    gate = run_gate(run_dir)
    record("F8.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_f9():
    print("== F9: constant response -> strict JSON + adj_r_squared null (P0-3) ==")
    run_dir, _ = fixture_f9()
    proc = run_analyze(run_dir)
    record("F9.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    parse_fail = []
    for rel in ARTIFACTS:
        p = Path(run_dir) / rel
        if not p.exists():
            continue
        try:
            strict_parse(p)
        except AssertionError as exc:
            parse_fail.append(f"{rel}: {exc}")
    record("F9.strict_json_all_artifacts", not parse_fail, "; ".join(parse_fail[:3]))
    eff = read(run_dir, "02_analysis/effect_table.json")
    model = read(run_dir, "02_analysis/model.json")
    record("F9.effect_adj_null", all(f.get("adj_r_squared") is None
                                     for f in eff["families"]),
           json.dumps([f.get("adj_r_squared") for f in eff["families"]]))
    record("F9.model_adj_null", all(m.get("adj_r_squared") is None for m in model),
           json.dumps([m.get("adj_r_squared") for m in model]))
    # Phase C: the constant-response report must render with zero leaked tokens
    report = Path(run_dir) / "report.html"
    record("F9.report_built", report.exists() and report.stat().st_size >= 20 * 1024,
           f"size={report.stat().st_size if report.exists() else 0}")
    if report.exists():
        import re as _re
        body = _re.sub(r"<script[\s\S]*?</script>", " ", report.read_text(encoding="utf-8"))
        leak = [w for w in ("NaN", "Infinity", "undefined", "null")
                if _re.search(r"\b" + w + r"\b", body)]
        record("F9.report_no_leaked_tokens", not leak, str(leak))
    gate = run_gate(run_dir)
    # PASS, or an honest figure-gate-only FAIL (degenerate data -> empty ink)
    honest = gate.returncode == 0 or all(
        fid.startswith("G5_") or fid.startswith("FILE_")
        for fid in [line.split(" ")[1] for line in gate.stdout.splitlines()
                    if line.startswith("FAIL ")])
    record("F9.gate_pass_or_honest", honest, gate.stdout[-500:])


def case_f10():
    print("== F10: 6-row tiny data -> 0 plots legal, gate PASS (P0-4) ==")
    run_dir = fixture_f10()
    proc = run_analyze(run_dir)
    record("F10.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    manifest = read(run_dir, "03_figures/plot_manifest.json")
    record("F10.manifest_parses", isinstance(manifest.get("plots"), list),
           str(type(manifest.get("plots"))))
    if manifest.get("plots") == []:
        record("F10.zero_plot_disclosed", bool(manifest.get("notes")),
               str(manifest.get("notes")))
    else:
        record("F10.zero_plot_disclosed", True, f"plots={len(manifest['plots'])}")
    gate = run_gate(run_dir)
    record("F10.gate_exit0", gate.returncode == 0, gate.stdout[-600:])


def case_f11():
    print("== F11: time-column gates pick the real date column (P0-6) ==")
    run_dir = fixture_f11()
    proc = run_analyze(run_dir)
    record("F11.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    ctx = read(run_dir, "00_input/analysis_context.json")
    record("F11.time_col_is_date", ctx.get("time_col") == "日期",
           str(ctx.get("time_col")))
    record("F11.runtime_not_time", ctx.get("time_col") != "Runtime (s)",
           str(ctx.get("time_col")))
    profile = read(run_dir, "01_profile/data_profile.json")
    notes = [n for n in (profile["design"].get("detection_notes") or [])
             if isinstance(n, str) and n.startswith("time_col:")]
    record("F11.detection_notes_written", bool(notes), str(notes[:2]))
    recs = read(run_dir, "conclusions/recommendations.json")
    span = recs["applicability_domain"].get("time_span")
    record("F11.time_span_is_date_span", span is not None and span.startswith("2026-"),
           str(span))


def case_f12():
    print("== F12: model_spec term_status reason codes (dropped-term disclosure) ==")
    run_dir = fixture_f12()
    proc = run_analyze(run_dir)
    record("F12.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    eff = read(run_dir, "02_analysis/effect_table.json")
    spec = eff["model_spec"]
    ts = spec.get("term_status") or {}
    declared = (set(spec["main_effects"]) | set(spec["interactions"])
                | set(spec.get("quadratic") or []) | set(spec.get("blocks") or [])
                | set(spec.get("covariates") or []))
    record("F12.term_status_covers_declared", set(ts) == declared,
           f"declared={sorted(declared)} status={sorted(ts)}")
    record("F12.zero_variance_reason",
           "Z" in spec["main_effects"]
           and ts.get("Z", {}).get("reason_code") == "zero_variance"
           and ts.get("Z", {}).get("estimated") is False,
           f"main_effects={spec['main_effects']} Z={ts.get('Z')}")
    record("F12.insufficient_df_reason",
           ts.get("A:B", {}).get("reason_code") == "insufficient_df"
           and ts.get("A:B", {}).get("estimated") is False,
           str(ts.get("A:B")))
    record("F12.aliased_reason",
           ts.get("A:B:C", {}).get("reason_code") == "aliased"
           and ts.get("A:B:C", {}).get("estimated") is False,
           str(ts.get("A:B:C")))
    record("F12.pooled_row_unchanged",
           any(t["term"] == "A:B" and t.get("reason_code") == "pooled"
               and t.get("estimable") is False
               for f in eff["families"] for t in f["tests"]),
           json.dumps([(t["term"], t.get("reason_code"))
                       for t in eff["families"][0]["tests"]]))
    est = sorted(k for k, v in ts.items() if v.get("estimated"))
    record("F12.estimated_terms", est == ["A", "A:C", "B", "B:C", "C", "ambient"],
           f"estimated={est}")
    allowed = {"insufficient_df", "aliased", "zero_variance"}
    bad = [(k, v.get("reason_code")) for k, v in ts.items()
           if not v.get("estimated") and v.get("reason_code") not in allowed]
    record("F12.unestimated_have_reason", not bad, str(bad))
    gate = run_gate(run_dir)
    record("F12.gate_exit0", gate.returncode == 0, gate.stdout[-500:])


def case_conflict():
    print("== conflict: chosen = higher |delta| window (P0-7) ==")
    sys.path.insert(0, str(SCRIPTS))
    from doestats import windows as wins

    def w(delta, lo, hi):
        return {"id": None, "priority": None, "factor": "temp", "factor_unit": "C",
                "response": "y", "range": [lo, hi], "shape": "connected",
                "expected_effect": {"delta": delta, "direction_semantics": "per unit",
                                    "ci95": None, "unit": None},
                "confidence": "low", "fdr_q": None, "sample_size": 40,
                "evidence_refs": [], "extrapolation": False,
                "confirmation_needed": True, "notes": None}

    # |delta| 9.0 window STARTS LATER (range [30,40]) than the |delta| 5.0 one
    wins_ = [w(5.0, 10.0, 20.0), w(9.0, 30.0, 40.0)]
    df = pd.DataFrame({"temp": [12.0, 35.0], "y": [1.0, 2.0]})
    rec = wins.assemble("observational", wins_, [], [], [], [],
                        {"responses": []}, df, {}, None, "sha", "test", None)
    conflicts = rec["conflicts"]
    record("conflict.detected", len(conflicts) == 1, json.dumps(conflicts))
    if conflicts:
        record("conflict.chosen_is_higher_delta",
               conflicts[0]["chosen"] == "OW-001", json.dumps(conflicts[0]))
        wl = [x for x in rec["watchlist"] if x.get("code") == "WINDOW_CONFLICT_LOSER"]
        record("conflict.loser_demoted",
               len(wl) == 1 and "OW-002" in wl[0]["message"],
               json.dumps([x.get("message") for x in wl]))
    # inverse arrangement: bigger |delta| starts EARLIER -> still chosen
    wins2 = [w(9.0, 10.0, 20.0), w(5.0, 30.0, 40.0)]
    rec2 = wins.assemble("observational", wins2, [], [], [], [],
                         {"responses": []}, df, {}, None, "sha", "test", None)
    if rec2["conflicts"]:
        record("conflict.chosen_when_first",
               rec2["conflicts"][0]["chosen"] == "OW-001",
               json.dumps(rec2["conflicts"][0]))
    else:
        record("conflict.chosen_when_first", False, "no conflict detected")


def case_report_designed():
    print("== report-D: designed HTML report + G7 + post-build tamper (Phase C) ==")
    run_dir, _ = fixture_f3()
    proc = run_analyze(run_dir)
    record("RD.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    report = Path(run_dir) / "report.html"
    record("RD.report_built", report.exists() and report.stat().st_size >= 20 * 1024,
           f"size={report.stat().st_size if report.exists() else 0}")
    html = report.read_text(encoding="utf-8") if report.exists() else ""
    import re as _re
    body = _re.sub(r"<script[\s\S]*?</script>", " ", html) if html else ""
    leak = [w for w in ("NaN", "Infinity", "undefined", "null")
            if _re.search(r"\b" + w + r"\b", body)]
    record("RD.no_leaked_tokens", html and not leak, str(leak))
    record("RD.designed_sections_present", all(f'id="{s}"' in html for s in
           ("sec-hero", "sec-1", "sec-2", "sec-3", "sec-4", "sec-5", "sec-8",
            "sec-9", "sec-10", "sec-appendix")), "")
    record("RD.observational_sections_absent",
           not any(f'id="{s}"' in html for s in ("sec-4b", "sec-6b", "sec-7")),
           "designed report must not contain observational-only sections")
    figs = _re.findall(r'<figure class="chart"[\s\S]*?</figure>', html)
    record("RD.charts_have_readings",
           bool(figs) and all('class="chart-reading"' in f for f in figs),
           f"{len(figs)} figures")
    record("RD.meta_block_present", 'id="report-meta"' in html, "")
    gate = run_gate(run_dir)
    record("RD.gate_exit0_with_G7", gate.returncode == 0 and "G7b" in gate.stdout,
           gate.stdout[-600:])

    # tamper: change one number in an artifact AFTER the build -> G7b must fail
    eff_path = Path(run_dir) / "02_analysis" / "effect_table.json"
    original = eff_path.read_text(encoding="utf-8")
    eff = json.loads(original)
    eff["families"][0]["tests"][0]["coefficient"] = \
        (eff["families"][0]["tests"][0]["coefficient"] or 0) + 1.234
    eff_path.write_text(json.dumps(eff, ensure_ascii=False, indent=2), encoding="utf-8")
    gate_t = run_gate(run_dir)
    record("RD.tamper_G7b_fails", gate_t.returncode == 1 and "FAIL G7b" in gate_t.stdout,
           f"rc={gate_t.returncode} out={gate_t.stdout[-400:]}")
    eff_path.write_text(original, encoding="utf-8")
    gate_r = run_gate(run_dir)
    record("RD.restore_G7b_passes", gate_r.returncode == 0, gate_r.stdout[-400:])


def case_report_observational():
    print("== report-O: observational HTML report mode trim (Phase C) ==")
    run_dir, _ = fixture_f4()
    proc = run_analyze(run_dir)
    record("RO.analyze_exit0", proc.returncode == 0, proc.stderr[-600:])
    if proc.returncode != 0:
        return
    report = Path(run_dir) / "report.html"
    record("RO.report_built", report.exists() and report.stat().st_size >= 20 * 1024,
           f"size={report.stat().st_size if report.exists() else 0}")
    html = report.read_text(encoding="utf-8") if report.exists() else ""
    record("RO.obs_sections_present", all(f'id="{s}"' in html for s in
           ("sec-hero", "sec-1", "sec-2", "sec-3", "sec-6b", "sec-7", "sec-8",
            "sec-9", "sec-10", "sec-appendix")), "")
    record("RO.designed_sections_absent",
           not any(f'id="{s}"' in html for s in ("sec-4", "sec-5", "sec-6")),
           "observational report must not contain designed-only sections")
    gate = run_gate(run_dir)
    record("RO.gate_exit0_with_G7", gate.returncode == 0 and "G7b" in gate.stdout,
           gate.stdout[-600:])


def case_trend_block():
    print("== trend-block: observational trend_confounded pair gets no window ==")
    sys.path.insert(0, str(SCRIPTS))
    from doestats import windows as wins

    n = 120
    x = np.linspace(100.0, 200.0, n)
    y = 0.5 * x + 2.0                       # strong raw r, driven by the ramp
    df = pd.DataFrame({"x": x.round(3), "y": y.round(3)})
    stability = {"steady_segments": [{"start": 0, "end": n - 1, "n_rows": n,
                                      "response_means": {"y": float(y.mean())},
                                      "score": 1.0, "selected_for_windows": True}]}
    ctx = {"responses": [{"col": "y", "goal": "maximize"}],
           "_predictor_cols": ["x"], "group_col": None}
    confounded = {"pairs": [{"target": "y", "parameter": "x", "r": 0.99,
                             "detrended_r": 0.02, "trend_confounded": True}]}
    wins_c, _i, _cf, wl_c, _sp = wins.observational_windows(
        stability, {}, ctx, df, correlation=confounded)
    record("trend.blocked_no_window", len(wins_c) == 0, json.dumps(
        [(w["factor"], w["range"]) for w in wins_c]))
    hit = [w for w in wl_c if w.get("code") == "TREND_CONFOUNDED_NO_WINDOW"]
    record("trend.watchlist_entry", len(hit) == 1
           and "0.02" in hit[0]["message"] and "0.99" in hit[0]["message"],
           json.dumps([w.get("message") for w in wl_c]))
    # weak-raw pair (|r|<0.3) must NOT be blocked by this rule
    weak = {"pairs": [{"target": "y", "parameter": "x", "r": 0.05,
                       "detrended_r": 0.01, "trend_confounded": True}]}
    wins_w, _i2, _cf2, wl_w, _sp2 = wins.observational_windows(
        stability, {}, ctx, df, correlation=weak)
    record("trend.weak_pair_not_blocked",
           not any(w.get("code") == "TREND_CONFOUNDED_NO_WINDOW" for w in wl_w),
           json.dumps([w.get("code") for w in wl_w]))
    # honest pair: detrended_r survives -> window still emitted
    clean = {"pairs": [{"target": "y", "parameter": "x", "r": 0.99,
                        "detrended_r": 0.95, "trend_confounded": False}]}
    wins_o, _i3, _cf3, wl_o, _sp3 = wins.observational_windows(
        stability, {}, ctx, df, correlation=clean)
    record("trend.clean_pair_window_kept", len(wins_o) == 1, str(len(wins_o)))


def case_conc_rules():
    print("== conc-rules: grade checklist v2 + limitations inheritance (Phase C) ==")
    sys.path.insert(0, str(SCRIPTS))
    from conclusion_template import build as build_conc

    prof = {"design": {"mode": "designed", "design_type": "latin_hypercube",
                       "balanced": None, "resolution": None},
            "caveats": []}
    eff = {"families": [{"response": "y", "saturated": False, "df_pure_error": 4,
                         "lack_of_fit": {"estimable": False, "reason": "no pure-error replicates",
                                         "p_value": None}}]}
    recs = {"contract_version": "1.0", "operating_windows": [], "confirmations": [],
            "watchlist": [], "usage_rules": []}
    # (a) balanced=None must stay None (unrated) and NOT count as a failure
    c1 = build_conc(prof, eff, None, None, recs, {"plots": []}, models=None)
    record("conc.balanced_none_kept", c1["grade_checklist"]["balanced"] is None,
           str(c1["grade_checklist"]))
    record("conc.grade_A_when_only_none", c1["evidence_grade"] == "A",
           f"grade={c1['evidence_grade']} checklist={json.dumps(c1['grade_checklist'])}")
    # (b) model_adequacy: significant lack-of-fit -> False -> grade drops
    eff_bad = {"families": [{"response": "y", "saturated": False, "df_pure_error": 4,
                             "lack_of_fit": {"estimable": True, "reason": None,
                                             "f_stat": 9.1, "p_value": 0.003}}]}
    c2 = build_conc(prof, eff_bad, None, None, recs, {"plots": []}, models=None)
    record("conc.model_adequacy_fail", c2["grade_checklist"]["model_adequacy_ok"] is False,
           str(c2["grade_checklist"]))
    record("conc.grade_drops_to_A-", c2["evidence_grade"] == "A-",
           c2["evidence_grade"])
    # (c) saturated model also fails adequacy
    eff_sat = {"families": [{"response": "y", "saturated": True, "df_pure_error": 0,
                             "lack_of_fit": {"estimable": False, "p_value": None}}]}
    c3 = build_conc(prof, eff_sat, None, None, recs, {"plots": []}, models=None)
    record("conc.saturated_fails_adequacy", c3["grade_checklist"]["model_adequacy_ok"] is False,
           str(c3["grade_checklist"]))
    # (d) limitations inherit from model residual diagnostics
    models = [{"response": "y", "n": 20, "mse": 0.5,
               "residual_diagnostics": {"n_high_residual_abs_gt3sigma": 2,
                                        "max_cooks_d": 0.5}},
              {"response": "z", "n": 16, "mse": 0.0,
               "residual_diagnostics": {"n_high_residual_abs_gt3sigma": None,
                                        "max_cooks_d": None}}]
    c4 = build_conc(prof, eff, None, None, recs, {"plots": []}, models=models)
    lims = "\n".join(c4["limitations"])
    record("conc.limit_high_residual", "残差诊断" in lims and "y" in lims,
           lims[:200])
    record("conc.limit_cooks_d", "Cook" in lims, lims[:200])
    record("conc.limit_zero_variance", "零方差" in lims and "z" in lims, lims[:300])
    # (e) limitations inherit outlier-sensitivity FAILures from correlation (observational)
    prof_obs = {"design": {"mode": "observational", "design_type": "observational"},
                "caveats": []}
    corr = {"pairs": [{"parameter": "p1", "target": "y", "r": 0.6,
                       "verdicts": {"outlier_sensitivity": "SERIOUS"},
                       "anti_spurious_verdict": "CAUTION", "notes": []}]}
    c5 = build_conc(prof_obs, None, corr, None, recs, {"plots": []}, models=None)
    lims5 = "\n".join(c5["limitations"])
    record("conc.limit_outlier_sensitivity",
           "离群点敏感" in lims5 and "p1" in lims5, lims5[:200])
    record("conc.observational_still_B", c5["evidence_grade"] == "B",
           c5["evidence_grade"])


# ------------------------------------------------------- acceptance (F13-F18)
# Phase 5 acceptance cases. Fixtures live under fixtures/doe/<name>/ with a
# sibling truth.json. Every case copies the committed inputs into a scratch
# `_run/` directory so the fixtures themselves stay pristine inputs.

DOE_FIXTURES = FIXTURES / "doe"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))


def read_truth(name):
    return json.loads((DOE_FIXTURES / name / "truth.json").read_text(encoding="utf-8"))


def prepare_doe(name):
    import shutil
    src = DOE_FIXTURES / name / "run" / "00_input"
    dst = DOE_FIXTURES / name / "_run"
    shutil.rmtree(dst, ignore_errors=True)
    (dst / "00_input").mkdir(parents=True)
    for p in sorted(src.iterdir()):
        if p.is_file():
            shutil.copy(p, dst / "00_input" / p.name)
    return dst


def run_adapter(run_dir):
    import doe_context_adapter
    return doe_context_adapter.main(["--run-dir", str(run_dir)])


def run_analyze_sub(sub, run_dir):
    return subprocess.run([sys.executable, str(ANALYZE), sub, "--run-dir", str(run_dir)],
                          capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=600, shell=False)


def _strip_ts(obj):
    """Drop volatile timestamps before comparing two runs (RG-03)."""
    if isinstance(obj, dict):
        return {k: _strip_ts(v) for k, v in obj.items() if k != "generated_at"}
    if isinstance(obj, list):
        return [_strip_ts(v) for v in obj]
    return obj


def case_f13_design_only():
    """OD-03/OD-04/OD-05/OD-09: design-only prior ontology + hard gate order."""
    from doe_ontology_prepare import prepare
    d = prepare_doe("design_only")
    rc = run_adapter(d)
    record("F13.adapter_exit0", rc == 0, f"rc={rc}")
    ctx = read(d, "00_input/analysis_context.json")
    record("F13.stage_design_only", ctx.get("data_stage") == "design_only",
           str(ctx.get("data_stage")))

    r0 = run_analyze_sub("profile", d)
    out0 = r0.stdout + r0.stderr
    record("F13.brief_required", r0.returncode != 0 and "ONTOLOGY_BRIEF_REQUIRED" in out0,
           out0[-200:])

    res = prepare(d, mode="auto", store_dir=str(d / ".store"))
    record("F13.prepare_built", res.get("action") in ("built", "extended"),
           str(res.get("action")))
    brief = read(d, "01_ontology/ontology_brief.json")
    record("F13.brief_fields",
           {"scene_key", "profile", "factors", "responses", "coverage",
            "column_mapping", "limitations"} <= set(brief), str(sorted(brief))[:220])
    record("F13.brief_profile_doe", brief.get("profile") == "doe", str(brief.get("profile")))
    ont = read(d, "01_ontology/ontology.json")
    record("F13.obs_behavior_na",
           "NOT_APPLICABLE" in json.dumps(ont, ensure_ascii=False),
           "no observed_data_behavior=NOT_APPLICABLE in ontology.json")
    cov = brief.get("coverage") or {}
    record("F13.coverage_complete",
           cov.get("n_unmatched") == 0 and float(cov.get("ratio") or 0) == 1.0, str(cov))

    r1 = run_analyze_sub("profile", d)
    out1 = r1.stdout + r1.stderr
    record("F13.plan_required", r1.returncode != 0 and "ANALYSIS_PLAN_REQUIRED" in out1,
           out1[-200:])

    (d / "01_profile").mkdir(parents=True, exist_ok=True)
    (d / "01_profile" / "analysis_plan.md").write_text(
        "# Analysis plan\n\n"
        "场景: design_only 先验本体验证\n"
        "因子/响应/单位/预期方向/混杂/局限: 见 01_ontology/ontology_brief.md\n"
        "分析模式: design_only（不执行统计）\n", encoding="utf-8")
    r2 = run_analyze_sub("profile", d)
    record("F13.profile_with_plan", r2.returncode == 0,
           (r2.stdout + r2.stderr)[-200:])

    r3 = run_analyze_sub("all", d)
    out3 = r3.stdout + r3.stderr
    record("F13.stats_blocked", r3.returncode != 0 and "DESIGN_ONLY_NO_RESPONSE" in out3,
           out3[-200:])


def case_f14_constraints():
    """DS-05/DS-08: constraints bind, hard violations are zero, fixture is binding."""
    d = prepare_doe("ccd_constraints")
    truth = read_truth("ccd_constraints")
    record("F14.adapter_exit0", run_adapter(d) == 0)
    r = run_analyze(d)
    record("F14.analyze_exit0", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    if r.returncode != 0:
        return
    rec = read(d, "conclusions/recommendations.json")
    wins = rec.get("operating_windows") or []
    record("F14.window_present", len(wins) >= 1, f"n={len(wins)}")
    applied = [c for w in wins for c in (w.get("constraints_applied") or [])]
    record("F14.constraints_applied",
           any(c.get("factor") == "temp" and c.get("hard") for c in applied),
           json.dumps(applied, ensure_ascii=False)[:220])
    record("F14.hard_zero_violations",
           all(int(w.get("constraint_violations") or 0) == 0 for w in wins),
           json.dumps([w.get("constraint_violations") for w in wins]))
    js = rec.get("joint_setpoints") or []
    record("F14.joint_present", bool(js), "no joint setpoint emitted")
    if js:
        j = js[0]
        bound = (truth.get("binding_constraint") or {}).get("max")
        temp = (j.get("factors") or {}).get("temp")
        record("F14.joint_within_bound",
               temp is not None and bound is not None and float(temp) <= float(bound) + 1e-6,
               f"temp={temp} bound={bound}")
        record("F14.joint_hard_zero",
               int(j.get("hard_constraint_violations") or 0) == 0,
               str(j.get("hard_constraint_violations")))
    u = truth["unconstrained_optimum_raw"]["temp"]
    b = truth["binding_constraint"]["max"]
    record("F14.fixture_is_binding", u > b, f"unconstrained={u} bound={b}")
    gate = run_gate(d)
    record("F14.gate_exit0", gate.returncode == 0, gate.stdout[-300:])


def case_f15_multi_response():
    """DS-03/DS-04/DS-08: full matrix, marginal role, spec-feasible joint point."""
    d = prepare_doe("bbd_multi_response")
    truth = read_truth("bbd_multi_response")
    record("F15.adapter_exit0", run_adapter(d) == 0)
    r = run_analyze(d)
    record("F15.analyze_exit0", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    if r.returncode != 0:
        return
    rec = read(d, "conclusions/recommendations.json")
    n_f, n_r = len(truth["factors"]), len(truth["responses"])
    matrix = rec.get("factor_response_matrix") or []
    record("F15.matrix_complete", len(matrix) == n_f * n_r,
           f"{len(matrix)} cells vs {n_f}x{n_r}")
    record("F15.matrix_zero_silent",
           all((c.get("window_id") or c.get("no_window_reason")) for c in matrix),
           "a cell has neither window_id nor no_window_reason")
    wins = rec.get("operating_windows") or []
    record("F15.role_marginal",
           all(w.get("window_role") == "marginal_diagnostic" for w in wins),
           str([w.get("window_role") for w in wins]))
    js = rec.get("joint_setpoints") or []
    record("F15.joint_present", bool(js), "no joint setpoint")
    if js:
        j = js[0]
        specs = rec.get("response_specs") or {}
        preds = j.get("predicted") or {}
        bad = []
        for resp, spec in specs.items():
            mean = (preds.get(resp) or {}).get("mean")
            if mean is None:
                continue
            if spec.get("lsl") is not None and mean < float(spec["lsl"]):
                bad.append(f"{resp} {mean} < lsl {spec['lsl']}")
            if spec.get("usl") is not None and mean > float(spec["usl"]):
                bad.append(f"{resp} {mean} > usl {spec['usl']}")
        record("F15.joint_spec_satisfied", not bad, "; ".join(bad))
        record("F15.joint_actionable_implies_spec",
               (j.get("actionable") is not True) or not bad,
               f"actionable={j.get('actionable')} violations={bad}")
        record("F15.joint_hard_zero",
               int(j.get("hard_constraint_violations") or 0) == 0,
               str(j.get("hard_constraint_violations")))
        record("F15.selection_scale_disclosed",
               j.get("selection_scale") in ("desirability", "std_effect"),
               str(j.get("selection_scale")))
    opt = truth["per_response_optimum_coded"]
    record("F15.fixture_conflicts",
           opt["thickness_um"]["a_ratio"] * opt["haze_pct"]["a_ratio"] < 0,
           str(opt))
    gate = run_gate(d)
    record("F15.gate_exit0", gate.returncode == 0, gate.stdout[-300:])


def case_f16_units():
    """DS-06: unit status blocks actionability without deleting the window."""
    d = prepare_doe("units_conflict")
    record("F16.adapter_exit0", run_adapter(d) == 0)
    r = run_analyze(d)
    record("F16.analyze_exit0", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    if r.returncode != 0:
        return
    rec = read(d, "conclusions/recommendations.json")
    confl = (rec.get("units") or {}).get("conflicts") or []
    record("F16.conflict_recorded", len(confl) >= 1,
           json.dumps(confl, ensure_ascii=False)[:200])
    wins = rec.get("operating_windows") or []
    record("F16.window_kept", len(wins) >= 1, f"n={len(wins)}")
    if wins:
        w = wins[0]
        record("F16.window_blocked",
               w.get("actionable") is False and "unit_conflict" in (w.get("actionable_blockers") or []),
               f"actionable={w.get('actionable')} blockers={w.get('actionable_blockers')}")
    js = rec.get("joint_setpoints") or []
    if js:
        record("F16.joint_blocked", js[0].get("actionable") is False,
               f"actionable={js[0].get('actionable')}")

    # units-missing negative: F3 declares no units anywhere (case_f3 ran before us)
    f3 = FIXTURES / "F3" / "run" / "conclusions" / "recommendations.json"
    if f3.is_file():
        r3 = json.loads(f3.read_text(encoding="utf-8"))
        w3 = (r3.get("operating_windows") or [{}])[0]
        record("F16.missing_units_block",
               w3.get("actionable") is False and "unit_missing" in (w3.get("actionable_blockers") or []),
               f"actionable={w3.get('actionable')} blockers={w3.get('actionable_blockers')}")


def case_f18_association():
    """DS-10: the screen is advisory-only and never launders into a window."""
    d = prepare_doe("association_confounder")
    truth = read_truth("association_confounder")
    record("F18.adapter_exit0", run_adapter(d) == 0)
    r = run_analyze(d)
    record("F18.analyze_exit0", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    if r.returncode != 0:
        return
    screen = read(d, "02_analysis/association_screen.json")
    rec = read(d, "conclusions/recommendations.json")
    record("F18.causal_claim_none", screen.get("causal_claim") == "none",
           str(screen.get("causal_claim")))
    pairs = {p.get("factor"): p for p in (screen.get("pairs") or [])}
    conf = truth["expected"]["confounder"]
    p = pairs.get(conf)
    record("F18.confounder_present", p is not None, str(sorted(pairs))[:220])
    if p:
        marg = p.get("marginal") or {}
        adj = p.get("design_adjusted") or {}
        record("F18.marginal_strong",
               abs(float(marg.get("r") or 0)) >= truth["expected"]["marginal_abs_r_min"],
               json.dumps(marg, ensure_ascii=False)[:200])
        ap = adj.get("p")
        record("F18.adjusted_null", ap is None or float(ap) > 0.05,
               json.dumps(adj, ensure_ascii=False)[:200])
        record("F18.not_designed_kind", p.get("kind") != "designed_factor",
               str(p.get("kind")))
    record("F18.not_a_window_factor",
           all(w.get("factor") != conf for w in (rec.get("operating_windows") or [])))
    for w in rec.get("operating_windows") or []:
        refs = json.dumps(w.get("evidence_refs") or [])
        record("F18.no_screen_evidence_ref", "association_screen" not in refs, refs[:120])
        break
    gate = run_gate(d)
    record("F18.gate_exit0", gate.returncode == 0, gate.stdout[-300:])


def case_artifacts():
    """AR-01: the manifest is the single artifact registry, sha256-verified."""
    d = prepare_doe("ccd_constraints")
    record("artifacts.adapter_exit0", run_adapter(d) == 0)
    r = run_analyze(d)
    record("artifacts.analyze_exit0", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    if r.returncode != 0:
        return
    man = read(d, "artifact_manifest.json")
    kinds = {a.get("kind") for a in (man.get("artifacts") or [])}
    expected = {"data_profile", "effect_table", "model", "association_screen",
                "doe_conclusion", "recommendations", "next_design",
                "optimization_guidance", "report"}
    record("artifacts.manifest_kinds", expected <= kinds,
           f"missing: {sorted(expected - kinds)}")
    record("artifacts.missing_empty", not man.get("missing"),
           json.dumps(man.get("missing"), ensure_ascii=False)[:220])
    import hashlib
    bad = []
    for a in man.get("artifacts") or []:
        p = d / a["path"]
        if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest() != a.get("sha256"):
            bad.append(a.get("kind"))
    record("artifacts.sha256_matches", not bad, f"mismatch: {bad}")
    rec = read(d, "conclusions/recommendations.json")
    ref = rec.get("association_screen_ref") or {}
    ok_ref = False
    if ref.get("path"):
        p = d / ref["path"]
        ok_ref = p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == ref.get("sha256")
    record("artifacts.screen_ref_sha", ok_ref, json.dumps(ref)[:160])
    nd = read(d, "conclusions/next_design.json")
    record("artifacts.next_design_fields",
           {"recommended_action", "actions", "primary_action_id"} <= set(nd),
           str(sorted(nd))[:200])
    g = read(d, "conclusions/optimization_guidance.json")
    record("artifacts.guidance_fields",
           {"contract_version", "recipe_patch", "node_setpoints", "ontology_basis",
            "lineage"} <= set(g), str(sorted(g))[:220])


def case_det_v11():
    """RG-03: the same input twice produces identical numbers (timestamps aside)."""
    d = prepare_doe("ccd_constraints")
    record("det.adapter_exit0", run_adapter(d) == 0)
    r1 = run_analyze(d)
    record("det.run1_exit0", r1.returncode == 0, (r1.stdout + r1.stderr)[-200:])
    if r1.returncode != 0:
        return
    rec1 = _strip_ts(read(d, "conclusions/recommendations.json"))
    et1 = _strip_ts(read(d, "02_analysis/effect_table.json"))
    r2 = run_analyze(d)
    record("det.run2_exit0", r2.returncode == 0, (r2.stdout + r2.stderr)[-200:])
    if r2.returncode != 0:
        return
    rec2 = _strip_ts(read(d, "conclusions/recommendations.json"))
    et2 = _strip_ts(read(d, "02_analysis/effect_table.json"))
    record("det.recommendations_identical", rec1 == rec2,
           "recommendations differ between two runs on identical input")
    record("det.effect_table_identical", et1 == et2,
           "effect_table differs between two runs on identical input")


def clean_fixture_artifacts(keep=False):
    """Remove generated run artifacts (figures/analysis outputs) so the repo
    keeps only the tiny inputs. `--keep` preserves everything for debugging."""
    if keep or not FIXTURES.exists():
        return
    import shutil
    for run in FIXTURES.glob("*/run"):
        for sub in ("01_profile", "02_analysis", "03_figures", "conclusions",
                    "01_ontology", ".store"):
            shutil.rmtree(run / sub, ignore_errors=True)
        # NOTE: analysis_context.json is a COMMITTED INPUT of F1-F12 — never delete
        # it here. Only the doe/ fixtures generate theirs (adapter output).
        for name in ("run_manifest.json", "report.html", "artifact_manifest.json"):
            (run / name).unlink(missing_ok=True)
    for run in FIXTURES.glob("doe/*/run"):
        (run / "00_input" / "analysis_context.json").unlink(missing_ok=True)
    # Scratch dirs the acceptance cases copy the committed fixtures into.
    for scratch in FIXTURES.glob("doe/*/_run"):
        shutil.rmtree(scratch, ignore_errors=True)


CASES = {"F1": case_f1, "F2": case_f2, "F3": case_f3,
         "F4": case_f4, "F5": case_f5, "F6": case_f6, "F7": case_f7,
         "F8": case_f8, "F9": case_f9, "F10": case_f10, "F11": case_f11,
         "F12": case_f12,
         "tamper": case_tamper, "conflict": case_conflict,
         "report-D": case_report_designed, "report-O": case_report_observational,
         "trend-block": case_trend_block, "conc-rules": case_conc_rules,
         "F13": case_f13_design_only, "F14": case_f14_constraints,
         "F15": case_f15_multi_response, "F16": case_f16_units,
         "F18": case_f18_association, "artifacts": case_artifacts,
         "det-v11": case_det_v11}


def main():
    selector = sys.argv[1] if len(sys.argv) > 1 else "all"
    keep = "--keep" in sys.argv
    todo = list(CASES) if selector not in CASES and selector != "all" else (
        list(CASES) if selector == "all" else [selector])
    try:
        for name in todo:
            CASES[name]()
        clean_fixture_artifacts(keep=keep)
        failed = [r for r in RESULTS if not r[1]]
        print(f"\n[TESTS] {len(RESULTS) - len(failed)}/{len(RESULTS)} passed"
              + (f" — FAILED: {[r[0] for r in failed]}" if failed else " — ALL GREEN"))
        sys.exit(1 if failed else 0)
    finally:
        if not keep:
            shutil.rmtree(FIXTURES, ignore_errors=True)
        else:
            print(f"[keep] fixture copy retained at {FIXTURES}")


if __name__ == "__main__":
    main()
