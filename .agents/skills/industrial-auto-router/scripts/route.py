#!/usr/bin/env python3
"""Deterministic Auto-mode router for Industrial Deep Diagnostic.

Reads the user question + a lightweight data profile (files/columns/time axis/
design hints/spec limits/online-source origin) and selects the most suitable
specialist skill. Zero LLM, zero network, stdlib only.

Output: auto_route_decision.json (contract auto-route/1.0) at --out or
        <run-dir>/auto_route_decision.json, also printed to stdout.

Exit codes: 0 decision written | 2 invalid arguments / unreadable output path.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

CONTRACT = "auto-route/1.0"
ROUTER_VERSION = "deterministic-router/1.0"

INTENT_SKILL = {
    "deep-diagnosis": "industrial-analysis-auto",
    "stability-report": "industrial-line-stability-report",
    "quick-screen": "industrial-sentinel",
    "online-diagnosis": "industrial-sentinel",
    "doe-analysis": "industrial-doe-analyzer",
    "experience-mining": "industrial-tuning-memory",
    "optimizer-campaign": "industrial-optimizer-loop",
    "improvement-advisory": "industrial-improvement-advisor",
}

# Tie-breaker order: causal diagnosis first, then assessment, then advisory.
PRIORITY = [
    "deep-diagnosis", "stability-report", "quick-screen", "improvement-advisory",
    "doe-analysis", "optimizer-campaign", "experience-mining",
]

SECONDARY = {
    "deep-diagnosis": ["stability-report", "quick-screen"],
    "stability-report": ["deep-diagnosis", "improvement-advisory"],
    "quick-screen": ["deep-diagnosis", "improvement-advisory"],
    "online-diagnosis": ["deep-diagnosis", "improvement-advisory"],
    "doe-analysis": ["optimizer-campaign", "improvement-advisory"],
    "experience-mining": ["improvement-advisory", "optimizer-campaign"],
    "optimizer-campaign": ["doe-analysis", "improvement-advisory"],
    "improvement-advisory": ["doe-analysis", "optimizer-campaign"],
}

# Explicit user-intent keywords (case-insensitive). Each matching pattern adds
# its weight once; multiple patterns for the same intent accumulate.
RULES = {
    "improvement-advisory": [
        (r"改善建议|优化建议|改进建议|优化方案|行动建议|改善方案|怎么调|怎么改善|如何调整|怎么改|给出建议|提升良率|提高良率|降低能耗|降本", 12),
        (r"what should (we|i) do|recommend(?:ation|ations)?|actionable advice", 12),
    ],
    "doe-analysis": [
        (r"\bdoe\b|试验设计|实验设计|析因|正交试验|响应面|操作窗|工艺窗口|工艺范围|因子效应|方差分析|anova|design of experiments|response surface|factorial", 12),
        (r"因子|水平组合|中心点|design matrix", 5),
    ],
    "optimizer-campaign": [
        (r"寻优|闭环优化|布点|下一轮试验|下一轮实验|配方收敛|优化迭代|贝叶斯优化|optimizer campaign|dmta", 11),
        (r"配方优化|参数寻优", 5),
    ],
    "experience-mining": [
        (r"经验挖掘|调优经验|经验库|经验检索|动作日志|历史调优|动作归因|playbook|tuning memory|experience mining", 12),
    ],
    "deep-diagnosis": [
        (r"深度(?:根因)?诊断|深度故障分析|\bdeep[ -]diagnos(?:is|tics?)\b", 18),
        (r"根因|根本原因|为什么|为何|原因分析|导致|故障诊断|异常排查|根因分析|机理追溯|\bwhy\b|root cause|competing hypothesis", 12),
        (r"诊断|排查", 4),
    ],
    "stability-report": [
        (r"稳定性|稳不稳|稳定吗|是否稳定|过程能力|\bcpk\b|产线运行报告|周期报告|stability|process capability", 12),
        (r"波动|漂移|方差", 5),
        (r"产线运行|运行情况", 8),
    ],
    "quick-screen": [
        (r"快筛|快速筛|告警|异常检测|巡检|越限|超限|超规格|筛查|报警|\bspc\b|alerts?|quick screen|screen|monitor", 11),
        (r"异常", 3),
    ],
}

TIME_COLUMNS = {"time", "timestamp", "ts", "时间", "datetime", "date_time"}
DESIGN_COLUMNS = {
    "run", "run_order", "runorder", "std_order", "stdorder", "order", "trial",
    "center_point", "centerpoint", "block", "factor", "level", "response", "resp",
    "试验号", "因素", "水平", "配方",
}
DESIGN_NAME_RE = re.compile(r"(doe|design|run[_-]?table|lhs|ccd|bbd|factorial|orthogonal|response[_-]?surface)", re.I)
TABULAR_EXT = {".csv", ".tsv", ".txt", ".xlsx", ".xls", ".parquet", ".json"}
SIDECAR_RE = re.compile(r"(?:^|\.)(report_context|manifest)\.json$", re.I)

COMPILED = {
    intent: [(re.compile(pat, re.I), weight) for pat, weight in rules]
    for intent, rules in RULES.items()
}


def read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return None


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def inspect_delimited(path: Path) -> dict:
    info = {
        "file": path.name, "rows": None, "columns": None,
        "time_column": None, "numeric_columns": None, "header": [],
    }
    ext = path.suffix.lower()
    if ext not in {".csv", ".tsv", ".txt"}:
        info["rows"] = 0
        info["columns"] = 0
        return info
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except Exception as exc:
        info["error"] = str(exc)
        return info
    sample = text[:131072]
    if not sample.strip():
        return info
    first_line = sample.splitlines()[0] if sample.splitlines() else ""
    if ext == ".tsv":
        delim = "\t"
    else:
        counts = {d: first_line.count(d) for d in [",", ";", "\t", "|"]}
        delim = max(counts, key=lambda d: counts[d])
        if counts[delim] == 0:
            delim = ","
    reader = csv.reader(text.splitlines(), delimiter=delim)
    try:
        header = [h.strip() for h in next(reader)]
    except StopIteration:
        return info
    info["header"] = header
    info["columns"] = len(header)
    lower = [h.lower() for h in header]
    for cand in ("time", "timestamp", "ts", "时间", "datetime", "date_time"):
        if cand in lower:
            info["time_column"] = header[lower.index(cand)]
            break
    rows = 0
    sampled = []
    for row in reader:
        if not row or not any(cell.strip() for cell in row):
            continue
        rows += 1
        if len(sampled) < 200:
            sampled.append(row)
    info["rows"] = rows
    time_idx = lower.index(info["time_column"].lower()) if info["time_column"] else -1
    numeric = 0
    for idx in range(len(header)):
        if idx == time_idx:
            continue
        vals = [r[idx].strip() for r in sampled if idx < len(r) and r[idx].strip() != ""]
        if not vals:
            continue
        ok = 0
        for v in vals:
            try:
                float(v)
                ok += 1
            except ValueError:
                pass
        if ok / len(vals) >= 0.8:
            numeric += 1
    info["numeric_columns"] = numeric
    return info


def discover_data_files(data_path: Path | None) -> list[Path]:
    if data_path is None or not data_path.exists():
        return []
    if data_path.is_file():
        return [data_path]
    found = []
    skip_dirs = {"context", "raw", "__pycache__", ".git"}
    for root, dirs, files in os.walk(data_path):
        rel_parts = Path(root).parts
        if any(p in skip_dirs for p in rel_parts):
            dirs[:] = []
            continue
        dirs[:] = [d for d in dirs if d not in skip_dirs and not d.startswith(".")]
        for name in sorted(files):
            if name.startswith(".") or SIDECAR_RE.search(name) or name.lower() == "sources.json":
                continue
            if Path(name).suffix.lower() in TABULAR_EXT:
                found.append(Path(root) / name)
    return sorted(found, key=lambda p: str(p))[:20]


def load_contexts(data_path: Path | None) -> list[dict]:
    roots = []
    if data_path is None:
        return []
    if data_path.is_dir():
        roots = [data_path, data_path / "context", data_path / "00_input", data_path / "00_input" / "context"]
    else:
        roots = [data_path.parent, data_path.parent / "context"]
    docs = []
    for root in roots:
        if not root.is_dir():
            continue
        for pattern in ("report_context.json", "*.report_context.json", "sources.json"):
            for path in sorted(root.glob(pattern)):
                doc = read_json(path)
                if isinstance(doc, dict):
                    docs.append(doc)
    return docs


def profile_data(data_path: Path | None, online_flag: bool) -> dict:
    files = discover_data_files(data_path)
    tables = [inspect_delimited(p) for p in files]
    contexts = load_contexts(data_path)
    spec_limits = {}
    inspection_cols = []
    source_ids = []
    for ctx in contexts:
        if isinstance(ctx.get("spec_limits"), dict):
            spec_limits.update(ctx["spec_limits"])
        if isinstance(ctx.get("inspection_cols"), list):
            inspection_cols.extend(str(c) for c in ctx["inspection_cols"])
        src = ctx.get("source") if isinstance(ctx.get("source"), dict) else None
        if src and src.get("source_id") and str(src["source_id"]) != "multi":
            source_ids.append(str(src["source_id"]))
        if isinstance(ctx.get("sources"), list):
            for item in ctx["sources"]:
                if isinstance(item, dict) and item.get("tool_id"):
                    source_ids.append(str(item["tool_id"]))
    time_files = [t for t in tables if t.get("time_column") and (t.get("rows") or 0) >= 2]
    series_files = [t for t in tables if t.get("time_column") and (t.get("rows") or 0) >= 50]
    all_headers = {h.lower() for t in tables for h in (t.get("header") or [])}
    names = " ".join(t.get("file", "") for t in tables)
    design_hint = bool(all_headers & DESIGN_COLUMNS) or bool(DESIGN_NAME_RE.search(names))
    total_rows = sum((t.get("rows") or 0) for t in tables)
    online_source = bool(online_flag or source_ids or (data_path and "ingest-" in str(data_path)))
    return {
        "kind": ("timeseries" if series_files else ("table" if tables else "unknown")),
        "files": [
            {
                "file": t.get("file"), "rows": t.get("rows"), "columns": t.get("columns"),
                "time_column": t.get("time_column"), "numeric_columns": t.get("numeric_columns"),
            }
            for t in tables
        ],
        "file_count": len(tables),
        "rows_total": total_rows,
        "columns": max((t.get("columns") or 0) for t in tables) if tables else 0,
        "numeric_columns": max((t.get("numeric_columns") or 0) for t in tables) if tables else 0,
        "has_time": bool(time_files),
        "time_series_files": len(series_files),
        "multi_source": len(series_files) >= 2,
        "design_hint": design_hint,
        "spec_limits_count": len(spec_limits),
        "inspection_cols": sorted(set(inspection_cols)),
        "online_source": online_source,
        "source_ids": sorted(set(source_ids)),
        "design_limits": sorted(spec_limits.keys())[:20],
    }


def score_question(question: str) -> tuple[dict, dict]:
    scores, matched = {}, {}
    for intent, rules in COMPILED.items():
        query = question
        if intent == "deep-diagnosis":
            query = re.sub(r"(?:不要|不用|无需|不必|不做|跳过)(?:再|做|进行)?深度(?:根因)?诊断|(?:no|skip) deep diagnosis", "", query, flags=re.I)
        total = 0
        hits = []
        for pattern, weight in rules:
            if pattern.search(query):
                total += weight
                hits.append(pattern.pattern)
        scores[intent] = total
        matched[intent] = hits
    return scores, matched


def choose_intent(question: str, profile: dict) -> dict:
    scores, matched = score_question(question)
    reasons = []
    explicit = [i for i, s in scores.items() if s >= 5]
    selected = None
    confidence = "low"
    score = 0
    if explicit:
        selected = sorted(explicit, key=lambda i: (-scores[i], PRIORITY.index(i)))[0]
        score = scores[selected]
        confidence = "high" if score >= 10 else "medium"
        reasons.append(
            f"explicit user intent: {selected} (score {score}; keywords: {', '.join(matched[selected])})"
        )
    else:
        if profile["kind"] == "timeseries":
            selected = "stability-report"
            score = 6
            confidence = "medium"
            reasons.append(
                f"no explicit intent; continuous time-series profile ({profile['rows_total']} rows, "
                f"{profile['numeric_columns']} numeric columns) → baseline stability assessment"
            )
        elif profile["design_hint"]:
            selected = "doe-analysis"
            score = 6
            confidence = "medium"
            reasons.append("no explicit intent; design/factor columns detected → DOE analysis")
        elif profile["kind"] == "table":
            selected = "deep-diagnosis"
            score = 5
            confidence = "low"
            reasons.append("no explicit intent; generic tabular dataset → causal deep-diagnosis")
        else:
            selected = "deep-diagnosis"
            score = 4
            confidence = "low"
            reasons.append("no explicit intent and no readable data profile; safest default = deep-diagnosis")

    # Online quick-screen gets its explicit alias so artifacts/provenance read right.
    if selected == "quick-screen" and profile.get("online_source"):
        selected = "online-diagnosis"
        reasons.append("quick-screen request on an online API source → online-diagnosis (same sentinel skill)")

    if selected == "stability-report":
        if profile.get("multi_source") or profile.get("file_count", 0) > 1:
            reasons.append("multiple time-series sources detected → gated time-axis merge (integrate_merge)")
        if profile.get("spec_limits_count"):
            reasons.append(f"declared spec limits present for {profile['spec_limits_count']} signal(s)")

    alternatives = [
        {"intent": intent, "score": scores[intent], "skill": INTENT_SKILL[intent]}
        for intent in sorted(scores, key=lambda i: (-scores[i], PRIORITY.index(i)))
        if intent != selected and scores[intent] > 0
    ][:3]

    return {
        "selected_intent": selected,
        "selected_skill": INTENT_SKILL[selected],
        "selected_skill_path": f".claude/skills/{INTENT_SKILL[selected]}/SKILL.md",
        "confidence": confidence,
        "score": score,
        "reasons": reasons,
        "alternatives": alternatives,
        "secondary": SECONDARY.get(selected, []),
        "suggested_preprocessing_mode": (
            "integrate_merge" if selected == "stability-report" and (
                profile.get("multi_source") or profile.get("file_count", 0) > 1
            ) else ("single_primary" if selected == "stability-report" else None)
        ),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Deterministic Auto-mode intent router")
    parser.add_argument("--run-dir", default=None, help="run directory (decision written here unless --out)")
    parser.add_argument("--data-path", default=None, help="file or folder used as analysis input")
    parser.add_argument("--question", default=None, help="user question")
    parser.add_argument("--question-file", default=None, help="file containing the user question")
    parser.add_argument("--online-source", action="store_true", help="data came from an online API source")
    parser.add_argument("--out", default=None, help="explicit decision output path")
    args = parser.parse_args(argv)

    question = (args.question or "").strip()
    if not question and args.question_file:
        question = (read_text(Path(args.question_file)) or "").strip()

    data_path = None
    if args.data_path:
        data_path = Path(args.data_path)
    elif args.run_dir:
        run_dir = Path(args.run_dir)
        for cand in (run_dir / "00_input" / "data", run_dir / "00_input"):
            if cand.is_dir() and discover_data_files(cand):
                data_path = cand
                break
        if data_path is None:
            data_path = run_dir / "00_input"
            if not data_path.exists():
                data_path = None

    profile = profile_data(data_path, args.online_source)
    if args.run_dir and data_path is None:
        profile["note"] = "data profile unavailable; routed from question only"
    choice = choose_intent(question, profile)

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    digest_input = f"{question}|{json.dumps(profile, sort_keys=True, ensure_ascii=False)}"
    decision = {
        "contract_version": CONTRACT,
        "decision_id": "AR-" + hashlib.sha256(digest_input.encode("utf-8")).hexdigest()[:12],
        "created_at": now,
        "router_version": ROUTER_VERSION,
        "question": question[:2000],
        "selected_intent": choice["selected_intent"],
        "selected_skill": choice["selected_skill"],
        "selected_skill_path": choice["selected_skill_path"],
        "confidence": choice["confidence"],
        "score": choice["score"],
        "reasons": choice["reasons"],
        "alternatives": choice["alternatives"],
        "secondary": choice["secondary"],
        "suggested_preprocessing_mode": choice["suggested_preprocessing_mode"],
        "data_profile": profile,
    }

    out_paths = []
    if args.out:
        out_paths.append(Path(args.out))
    elif args.run_dir:
        out_paths.append(Path(args.run_dir) / "auto_route_decision.json")
    for out in out_paths:
        try:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(decision, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except Exception as exc:
            print(f"ERROR: cannot write {out}: {exc}", file=sys.stderr)
            return 2

    print(json.dumps(decision, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
