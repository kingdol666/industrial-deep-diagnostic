#!/usr/bin/env python
"""report_builder.py — standalone advisory landing page (thin CLI over imacore.render).

The shared renderer (`imacore/render.py`) is the single source of the visual
system and components, so the standalone page, the stability-report section and
the DOE section can never drift apart. Deterministic: numbers are read verbatim
from advisory_actions.json / charts.json; the only agent-writable field is
actions[].interpretation, rendered in a clearly-marked block.

Outputs (next to the advisory JSON):
  improvement_advisory.html   design-authority page, inline SVG, no CDN
  improvement_advisory.md     Chinese Markdown companion
  html_selfcheck.json         8-key self check
"""

import argparse
import html as html_mod
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SHARED_SCRIPTS = SCRIPT_DIR.parents[2] / "shared" / "scripts"
if str(SHARED_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SHARED_SCRIPTS))
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import ontology_prepare_common as oc  # noqa: E402

from imacore import render  # noqa: E402


def _read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _case_chapter(run_dir):
    """Prior-case chapter of this run (industrial-case-recall). Never raises.

    With a run dir the recall compares this advisory's levers / actions with the
    line's case library and writes <run_dir>/case_recall/; the chapter is then
    embedded verbatim (Markdown + HTML). A step that did not complete yields the
    honest disclosure line. Without a run dir nothing is recalled — pages that a
    host embeds (stability / DOE / diagnosis) leave the recall to the host.
    Returns (md, html, completed).
    """
    if not run_dir:
        return "", "", False
    try:
        import case_recall_bridge as crb
        if not crb.enabled():  # IDD_CASE_RECALL=0: no step record, no chapter
            return "", "", False
        step = crb.run_recall(run_dir) or {}
        state = step.get("status") or "failed"
        line = f"[report] case-recall {state}"
        if state == "completed":
            line += (f" (library={step.get('library_cases')} similar={step.get('similar')}"
                     f" recurring-problems={step.get('chronic')}/{step.get('recurring')}"
                     f"/{step.get('isolated')})")
        print(line)
        if state == "completed" and crb.chapter_md(run_dir):
            return crb.chapter_md(run_dir), crb.chapter_html(run_dir) or "", True
        note = crb.disclosure(run_dir)
        return note, f"<p class='rpt-empty'>{html_mod.escape(note)}</p>", False
    except Exception as exc:  # reference step: the page is delivered without it
        print(f"[report] case-recall failed (non-blocking): {type(exc).__name__}: {exc}")
        return "", "", False


def selfcheck(html_text, md_text, report, case_completed=False):
    checks = {}
    checks["sections_goal"] = 'id="sec-goal"' in html_text
    checks["sections_roadmap"] = 'id="sec-roadmap"' in html_text
    checks["sections_actions"] = 'id="sec-actions"' in html_text
    checks["sections_evidence"] = 'id="sec-evidence"' in html_text
    checks["sections_execution"] = 'id="sec-execution"' in html_text
    checks["sections_data"] = 'id="sec-data"' in html_text
    checks["footer_disclaimer"] = ('id="sec-footer"' in html_text
                                   and "咨询边界声明" in html_text)
    # "}}" is legal CSS (nested media rules); only unrendered "{{" markers and
    # textual placeholders are disqualifying.
    checks["no_placeholder"] = not any(x in html_text for x in
                                       ("TODO", "FIXME", "<待填>", "{{"))
    checks["inline_svg"] = "<svg" in html_text
    checks["hash_in_page"] = str(report.get("data", {}).get("sha256")) in html_text
    checks["md_companion"] = len(md_text.strip()) > 200
    checks["advisory_language"] = "绝不下发参数" in html_text
    # the prior-case section is on the page iff the recall completed
    checks["case_recall_iff"] = ('id="case-recall"' in html_text) == bool(case_completed)
    checks["pass"] = all(checks.values())
    return checks


def main(argv=None):
    ap = argparse.ArgumentParser(description="improvement advisory report builder")
    ap.add_argument("--advisory", required=True)
    ap.add_argument("--charts", required=True)
    ap.add_argument("--out", required=True, help="output directory or .html path")
    ap.add_argument("--no-md", action="store_true")
    ap.add_argument("--run-dir", default=None,
                    help="run dir of a standalone advisory: runs the prior-case "
                         "recall and embeds its chapter (host-embedded pages omit it)")
    args = ap.parse_args(argv)
    report = _read(args.advisory)
    charts = _read(args.charts)
    out = Path(args.out)
    if out.suffix.lower() == ".html":
        html_path = out
        out_dir = out.parent
    else:
        out_dir = out
        html_path = out_dir / "improvement_advisory.html"
    case_md, case_html, case_completed = _case_chapter(args.run_dir)
    html_text = render.render_page(report, charts, case_html=case_html)
    md_text = render.render_markdown(report, case_md=case_md)
    oc.write_text_contained(html_path, html_text)
    md_path = out_dir / "improvement_advisory.md"
    if not args.no_md:
        oc.write_text_contained(md_path, md_text)
    checks = selfcheck(html_text, md_text, report, case_completed)
    selfcheck_path = out_dir / "html_selfcheck.json"
    oc.write_json_strict(selfcheck_path, {
        "contract_version": "improvement-advisory-selfcheck/1.0",
        "checks": checks,
        "html_bytes": len(html_text.encode("utf-8")),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    })
    print(json.dumps({"html": str(html_path), "md": str(md_path),
                      "selfcheck": str(selfcheck_path),
                      "pass": checks["pass"]}, ensure_ascii=False))
    return 0 if checks["pass"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
