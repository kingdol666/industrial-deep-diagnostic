#!/usr/bin/env python
"""Test runner for industrial-html-visualizer/scripts/quality_gate.mjs (AC in tests/AC.md).

Usage (from repo root):
  .claude/shared/scripts/.venv/Scripts/python.exe .claude/skills/industrial-html-visualizer/tests/run_tests.py [case|all]
  python .claude/skills/industrial-html-visualizer/tests/run_tests.py              # any python3

Fixtures are generated on the fly into a system temp dir and removed afterwards; nothing is committed.

Gate exit codes: 0 ok | 1 hard error | 2 undetermined (page absent) | 3 gate-fail.
"""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
GATE = SKILL / "scripts" / "quality_gate.mjs"
RESULTS = []
TMP = None


def record(case, ok, detail=""):
    RESULTS.append((case, ok, detail))
    print(f"  {'PASS' if ok else 'FAIL'}  {case}  {'' if ok else detail}")


def run_gate(*args):
    return subprocess.run(["node", str(GATE), *args], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120, shell=False)


def make_run(name):
    run = Path(TMP) / name
    (run / "05_review").mkdir(parents=True, exist_ok=True)
    return run


def good_html(title="诊断可视化报告 · 测试") -> str:
    return (
        "<!DOCTYPE html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
        f"<title>{title}</title><style>.page{{color:#1e3a54}}</style></head>"
        "<body><div class=\"page\">" + "<p>证据链填充段落</p>" * 500 + "</div>"
        "<script>var ready = true;</script></body></html>"
    )


def verdict_of(proc):
    try:
        start = proc.stdout.index("{")
        return json.loads(proc.stdout[start:]).get("verdict")
    except Exception:
        return None


# ── case 1: valid page → exit 0 ─────────────────────────────────────────────
def case_valid():
    run = make_run("valid")
    html = good_html()
    (run / "diagnostic-report.html").write_text(html, encoding="utf-8")
    p = run_gate("--run-dir", str(run))
    on_disk = (run / "diagnostic-report.html").stat().st_size
    record("valid.minimal_page_exit0", p.returncode == 0, f"rc={p.returncode} out={p.stdout[-300:]}")
    record("valid.verdict_ok_and_bytes_reported",
           verdict_of(p) == "ok" and f'"bytes": {on_disk}' in p.stdout,
           p.stdout[-300:])


# ── case 2: page absent → exit 2 (undetermined) ─────────────────────────────
def case_absent():
    run = make_run("absent")
    p = run_gate("--run-dir", str(run))
    record("absent.exit2", p.returncode == 2, f"rc={p.returncode} out={p.stdout[-300:]}")
    record("absent.verdict_undetermined", verdict_of(p) == "undetermined", p.stdout[-300:])


# ── case 3: corrupt pages → exit 3 ──────────────────────────────────────────
def case_corrupt():
    run = make_run("corrupt")
    target = run / "diagnostic-report.html"

    target.write_text("<!DOCTYPE html><html><body><p>no title here</p></body></html>" * 200, encoding="utf-8")
    p = run_gate("--run-dir", str(run))
    record("corrupt.no_title_exit3", p.returncode == 3, f"rc={p.returncode} out={p.stdout[-300:]}")

    target.write_text(good_html()[:2000], encoding="utf-8")  # truncated < 5120B
    p = run_gate("--run-dir", str(run))
    record("corrupt.truncated_undersized_exit3", p.returncode == 3, f"rc={p.returncode} out={p.stdout[-300:]}")

    target.write_text(good_html().replace("</script>", ""), encoding="utf-8")  # unbalanced tags
    p = run_gate("--run-dir", str(run))
    record("corrupt.unbalanced_script_tags_exit3", p.returncode == 3 and "V6" in p.stdout,
           f"rc={p.returncode} out={p.stdout[-300:]}")


# ── case 4: bad invocation → exit 1 (hard error) ────────────────────────────
def case_hard_error():
    p = run_gate()
    record("hard_error.no_args_exit1", p.returncode == 1, f"rc={p.returncode} out={p.stdout[-300:]}")


def case_render():
    run = make_run("render")
    (run / "03_figures").mkdir()
    (run / "03_figures" / "test.png").write_bytes(b"test")
    (run / "02_processed").mkdir()
    (run / "02_processed" / "values.json").write_text('{"data": [1.5, 2.75]}')
    (run / "case_recall").mkdir()
    chapter = '<section id="case-recall"><h2>历史对照</h2></section>'
    (run / "case_recall" / "chapter.html").write_text(chapter, encoding="utf-8")
    (run / "case_recall" / "chapter.md").write_text("## 历史对照\n原文", encoding="utf-8")
    (run / "report.md").write_text("## 历史对照\n原文\n\n本次比较。\n## 附录\n不应带入", encoding="utf-8")
    (run / "advisory").mkdir()
    (run / "advisory" / "advisory_actions.json").write_text('{"status":"not_actionable","actions":[]}')
    (run / "advisory" / "improvement_advisory.html").write_text(good_html(), encoding="utf-8")
    manifest = {
        "run_id": "test",
        "scope": {"line": "测试线"},
        "conclusion": {"type": "NEEDS_DATA", "primary_finding": "尚缺测量", "plain_language": "需要补测"},
        "hypotheses": [{"name": "假设", "exclusion_reason": "时序不符"}],
        "charts": [{"id": "chart1", "reading": ["观测", "说明", "意义"],
                    "echarts_option": {"series": [{"type": "bar", "data": {"$ref": "02_processed/values.json#data"}}]}}],
        "available_pngs": [{"path": "03_figures/test.png", "purpose": "趋势核对"}],
        "process_flow": {"recoverable": True, "stages": [{"name": "上料</script>"}, {"name": "加热"}]},
        "case_recall": {"available": True}, "advisory": {"available": True},
        "evidence_layers": {"statistical": {"available": True, "summary": "已核算"},
                            "physics": {"available": False}, "exclusion": {"available": True}},
        "limitations": "区间样本不足", "fallbacks_triggered": [],
    }

    def render():
        (run / "render_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        proc = subprocess.run([sys.executable, "-B", str(SKILL / "scripts" / "render_page.py"),
                               "--run-dir", str(run)], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=30)
        if proc.returncode:
            raise RuntimeError(proc.stderr)
        return ((run / "diagnostic-report.html").read_text(encoding="utf-8"),
                json.loads((run / "html_selfcheck.json").read_text(encoding="utf-8")))

    page, checks = render()
    record("render.9_checks", checks["summary"] == {"pass": 9, "total": 9}, str(checks))
    record("render.single_document", run_gate("--run-dir", str(run)).returncode == 0
           and page.count("<!DOCTYPE html>") == 1 and '<link rel="stylesheet"' not in page)
    record("render.canonical_fields", all(x in page for x in ["尚缺测量", "时序不符", "区间样本不足",
           'src="03_figures/test.png"', "本次比较。", chapter, 'id="sec-actions"']) and "不应带入" not in page)
    record("render.chart_loader", page.count("echarts@5/dist/echarts.min.js") == 2
           and "[1.5, 2.75]" in page and "上料</script>" not in page)
    chart = manifest["charts"][0]
    chart["reading"][0] = "看到什么：实际观测"
    values = run / "02_processed" / "values.json"
    values.write_text('{"data":{"name":"pressure","data":[1.5,2.75]}}', encoding="utf-8")
    wrapped, checks = render()
    record("render.wrapped_series", checks["summary"]["pass"] == 9 and
           '"data": [1.5, 2.75]' in wrapped and '看到什么：实际观测' not in wrapped)
    for empty in [{}, [], [None, "-"]]:
        values.write_text(json.dumps({"data": empty}), encoding="utf-8")
        _, checks = render()
        record("render.reject_empty." + str(empty), checks["summary"]["pass"] < 9)
    values.write_text('{"data":[1.5,2.75]}', encoding="utf-8")
    chart["reading"][0] = "观测"
    record("render.single_scene", 0 < page.index('type="importmap"') < page.index('type="module"')
           and page.count("new THREE.WebGLRenderer") == 1)
    brief = ("## 1. 执行摘要\n\n**结论** 未能判定，待补测\n\n**影响** 暂无法估计\n"
             "**依据** 样本时长不足\n\n**先做什么** 校准仪表\n")
    (run / "report.md").write_text(brief + (run / "report.md").read_text(encoding="utf8"), encoding="utf8")
    manifest["conclusion"].update(confidence=45, judge_score=95, confidence_ceiling=65)
    manifest["hypotheses"][0].update(stats={str(k): "测量" + str(k) for k in range(7)}, falsification="独立反例")
    manifest["data_governance"] = {"来源": "一" * 350 + "不能丢失的结尾"}
    manifest["actions"] = [{"action": "检查设备", "expected": "验证参考范围"}]
    manifest["charts"][0]["title"] = "图例</script><script>unsafe()</script>"
    def point(time):
        return f"2026-02-03T{time}:00+08:00"
    source = {"source_id": "batch_example", "label": "产品批次", "window": {"start": point("12:00"), "end": point("13:00")},
              "window_seconds": 3600, "single_seconds": 1800, "overlap_seconds": 900, "gap_seconds": 900,
              "gaps": [{"start": point("12:15"), "end": point("12:30")}],
              "rows": [{"start": point(a), "end": point(b)} for a, b in [
                  ("11:30","12:15"), ("12:30","13:15"), ("12:45","13:05")]]}
    destination = run / "02_processed" / "batch_windows.json"
    destination.write_text(json.dumps({"schema": "batch-windows/1.0", "sources": [source, {**source, "gap_seconds": 30}]}))
    page, checks = render()
    record("render.reader_brief", all(v in page for v in ("未能判定，待补测", "暂无法估计", "校准仪表",
           "根因置信度", "报告质量评分", "上限 65")) and checks["summary"]["pass"] == 9)
    record("render.batch_time", page.count('class="time-track"') == 1 and "12:15–12:30（15 分钟）" in page
           and 'class="overlap" style="width:25.00000000%"' in page and "批次时段与汇总未能核对" in page
           and "产品批次 <small>batch_example</small>" in page)
    record("render.details_retained", all(value in page for value in ("测量6", "独立反例", "不能丢失的结尾",
           "验证参考范围", "figureViewer", "beforeprint", "toggleDetails")) and "<script>unsafe()" not in page)


    md = run / "report.md"
    original = md.read_text(encoding="utf8")
    for name, separator in [("compact", ""), ("colon", "：")]:
        md.write_text(original.replace("** ", "**" + separator), encoding="utf8")
        page, _ = render()
        record("render.reader_brief_" + name, all(value in page for value in
               ("未能判定，待补测", "暂无法估计", "样本时长不足", "校准仪表")))
    md.write_text(original, encoding="utf8")
    manifest["process_flow"] = {"recoverable": False}
    manifest["case_recall"] = {"available": False, "status": "empty"}
    manifest["advisory"] = {"available": False}
    page, checks = render()
    record("render.degraded_sections", checks["summary"]["pass"] == 9 and "new THREE.WebGLRenderer" not in page
           and "没有可比较的历史案例" in page and "暂无可展示" in page and chapter not in page)
    (run / "case_recall" / "step_status.json").write_text('{"status":"skipped"}')
    manifest["case_recall"] = {"available": True, "status": "completed"}
    page, checks = render()
    record("render.stale_chapter_blocked", chapter not in page and any(
           c["name"] == "manifest_alignment" and c["status"] == "FAIL" for c in checks["checks"]))
    (run.parent / "values.json").write_text('{"data": [999.999]}')
    manifest["charts"][0]["echarts_option"]["series"][0]["data"]["$ref"] = "../values.json#data"
    page, checks = render()
    record("render.foreign_reference_blocked", "999.999" not in page and any(
           c["name"] == "chart_initialized" and c["status"] == "FAIL" for c in checks["checks"]))


CASES = {"valid": case_valid, "absent": case_absent, "corrupt": case_corrupt,
         "hard_error": case_hard_error, "render": case_render}


def main():
    global TMP
    selector = sys.argv[1] if len(sys.argv) > 1 else "all"
    names = list(CASES) if selector == "all" else ([selector] if selector in CASES else list(CASES))
    TMP = tempfile.mkdtemp(prefix="html_visualizer_gate_")
    try:
        for name in names:
            print(f"== {name} ==")
            CASES[name]()
    finally:
        if "--keep" not in sys.argv:
            shutil.rmtree(TMP, ignore_errors=True)
    failed = [r for r in RESULTS if not r[1]]
    print(f"\n[TESTS] {len(RESULTS) - len(failed)}/{len(RESULTS)} passed"
          + (f" — FAILED: {[r[0] for r in failed]}" if failed else " — ALL GREEN"))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
