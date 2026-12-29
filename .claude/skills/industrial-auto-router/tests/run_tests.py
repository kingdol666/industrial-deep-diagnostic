#!/usr/bin/env python3
"""Deterministic tests for industrial-auto-router.

Run:  uv run --project .claude/shared/scripts python tests/run_tests.py all
"""
from __future__ import annotations

import contextlib
import csv
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
REPO = SKILL.parents[2]
ROUTER = SKILL / "scripts" / "route.py"
GATE = SKILL / "scripts" / "quality_gate.mjs"
SCHEMA = SKILL / "schemas" / "auto_route_decision.schema.json"
VALIDATOR = REPO / ".claude" / "shared" / "scripts" / "validate.mjs"

CHECKS = []


def check(name, cond, detail=""):
    CHECKS.append((name, bool(cond), detail))
    print(f"  {'PASS' if cond else 'FAIL'}  {name}" + (f"  [{detail}]" if detail and not cond else ""))


def make_ts_csv(path: Path, n=80):
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["time", "MD_TH001@PV", "W1C00@PV1", "F_PS002@PV1"])
        for i in range(n):
            w.writerow([f"2026-12-24 10:{i // 60:02d}:{i % 60:02d}", f"{75 + i * 0.01:.3f}", f"{24 + i * 0.001:.3f}", f"{12 + i * 0.002:.3f}"])


def make_design_csv(path: Path):
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["run_order", "factor_a", "factor_b", "response"])
        for i in range(12):
            w.writerow([i + 1, i % 2, (i // 2) % 2, f"{90 - i * 0.5:.2f}"])


def make_table_csv(path: Path):
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["batch_id", "value_a", "value_b"])
        for i in range(20):
            w.writerow([f"B{i:03d}", f"{i * 1.2:.2f}", f"{100 - i:.2f}"])


def load_router():
    spec = importlib.util.spec_from_file_location("auto_router", ROUTER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ROUTER_MOD = load_router()


def route(data_path, question, out_dir, extra=None):
    out = out_dir / "auto_route_decision.json"
    argv = [
        "--data-path", str(data_path),
        "--question", question,
        "--out", str(out),
    ] + (extra or [])
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = ROUTER_MOD.main(argv)
    doc = json.loads(out.read_text(encoding="utf-8")) if out.exists() else None
    return code, doc, buf.getvalue()


def node_proc(args):
    return subprocess.run(["node", *args], capture_output=True, text=True, timeout=60, shell=False)


def run_all():
    with tempfile.TemporaryDirectory(prefix="auto-router-test-") as tmp:
        tmp_path = Path(tmp)
        ts_dir = tmp_path / "ts"
        ts_dir.mkdir()
        make_ts_csv(ts_dir / "trend.csv")
        design_dir = tmp_path / "design"
        design_dir.mkdir()
        make_design_csv(design_dir / "design.csv")
        table_dir = tmp_path / "table"
        table_dir.mkdir()
        make_table_csv(table_dir / "batches.csv")
        multi_dir = tmp_path / "multi"
        multi_dir.mkdir()
        make_ts_csv(multi_dir / "src_a.csv")
        make_ts_csv(multi_dir / "src_b.csv")
        out_dir = tmp_path / "out"
        out_dir.mkdir()

        cases = [
            ("deep request on a trend window", ts_dir, "请做深度诊断并给出行动建议", "deep-diagnosis", "high", "industrial-analysis-auto", None, None),
            ("deep request in English", ts_dir, "Deep diagnosis of this line", "deep-diagnosis", "high", "industrial-analysis-auto", None, None),
            ("declined deep investigation", ts_dir, "不要做深度诊断，只做快筛", "quick-screen", "high", "industrial-sentinel", None, None),
            ("stability key words", ts_dir, "这条线这段数据稳不稳定，帮我出一份稳定性报告", "stability-report", "high", "industrial-line-stability-report", None, None),
            ("root cause overrides stability", ts_dir, "为什么温度波动这么大，帮我做根因诊断", "deep-diagnosis", "high", "industrial-analysis-auto", None, None),
            ("DOE keywords", design_dir, "帮我做 DOE 试验设计分析因子效应", "doe-analysis", "high", "industrial-doe-analyzer", None, None),
            ("improvement advisory", ts_dir, "给出改善建议，怎么调参数提升良率", "improvement-advisory", "high", "industrial-improvement-advisor", None, None),
            ("optimizer campaign", ts_dir, "做闭环寻优，下一轮布点试验", "optimizer-campaign", "high", "industrial-optimizer-loop", None, None),
            ("experience mining", ts_dir, "做调优经验库的动作日志归因", "experience-mining", "high", "industrial-tuning-memory", None, None),
            ("quick screen online -> online-diagnosis", ts_dir, "做快筛告警筛查", "online-diagnosis", "high", "industrial-sentinel", ["--online-source"], None),
            ("quick screen offline", ts_dir, "做快筛告警筛查", "quick-screen", "high", "industrial-sentinel", None, None),
            ("generic time series -> stability medium", ts_dir, "看看这个数据", "stability-report", "medium", "industrial-line-stability-report", None, "single_primary"),
            ("generic table -> deep low", table_dir, "看看这个数据", "deep-diagnosis", "low", "industrial-analysis-auto", None, None),
            ("multi time-series -> integrate_merge", multi_dir, "请评估这段数据的稳定性", "stability-report", "high", "industrial-line-stability-report", None, "integrate_merge"),
        ]
        for idx, (name, data_dir, q, want_intent, want_conf, want_skill, extra, want_prepro) in enumerate(cases):
            sub = out_dir / f"case{idx}"
            sub.mkdir()
            code, doc, _out = route(data_dir, q, sub, extra)
            ok = code == 0 and doc is not None
            check(f"route {name}: exit 0 + decision", ok)
            if not ok:
                continue
            check(f"route {name}: selected_intent={want_intent}", doc["selected_intent"] == want_intent, doc["selected_intent"])
            check(f"route {name}: confidence={want_conf}", doc["confidence"] == want_conf, doc["confidence"])
            check(f"route {name}: skill={want_skill}", doc["selected_skill"] == want_skill, doc["selected_skill"])
            if want_prepro:
                check(f"route {name}: preprocessing={want_prepro}", doc.get("suggested_preprocessing_mode") == want_prepro, str(doc.get("suggested_preprocessing_mode")))
            gate = node_proc([str(GATE), str(sub / "auto_route_decision.json")])
            check(f"gate {name}: exit 0", gate.returncode == 0, (gate.stdout + gate.stderr)[-300:])

        good = out_dir / "case0" / "auto_route_decision.json"
        val = node_proc([str(VALIDATOR), str(SCHEMA), str(good)])
        check("schema validator accepts decision", val.returncode == 0, val.stdout[-300:])

        bad = out_dir / "bad.json"
        bad.write_text(json.dumps({"contract_version": "auto-route/1.0", "selected_intent": "auto"}), encoding="utf-8")
        bad_gate = node_proc([str(GATE), str(bad)])
        check("gate rejects invalid decision", bad_gate.returncode != 0)

        run_dir = tmp_path / "run"
        (run_dir / "00_input").mkdir(parents=True)
        make_ts_csv(run_dir / "00_input" / "data.csv")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ROUTER_MOD.main(["--run-dir", str(run_dir), "--question", "稳定性评估"])
        decision_path = run_dir / "auto_route_decision.json"
        check("--run-dir writes <run>/auto_route_decision.json", code == 0 and decision_path.exists())
        if decision_path.exists():
            doc = json.loads(decision_path.read_text(encoding="utf-8"))
            check("run-dir profile kind=timeseries", doc["data_profile"]["kind"] == "timeseries", str(doc["data_profile"]))

    failed = [c for c in CHECKS if not c[1]]
    print(f"\n{len(CHECKS) - len(failed)}/{len(CHECKS)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run_all())
