"""case_recall_bridge.py — let a Python host script run the prior-case recall and read its chapter.

Usage (the host has already put .claude/shared/scripts on sys.path):

    import case_recall_bridge as crb
    status = crb.run_recall(run_dir)     # writes <run_dir>/case_recall/, returns the step_status dict (None on failure)
    md = crb.chapter_md(run_dir)         # the chapter body (Markdown) or None
    html = crb.chapter_html(run_dir)     # the self-styled HTML fragment or None
    note = crb.disclosure(run_dir)       # one honest line for the report when the chapter is unavailable

Never raises: the recall is an enhancement step — any failure only degrades, it never blocks the host.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
CLI = REPO_ROOT / ".claude" / "skills" / "industrial-case-recall" / "scripts" / "case_recall.mjs"
TIMEOUT_S = 60
STATUS_REL = Path("case_recall") / "step_status.json"


def _node() -> str:
    exe = os.environ.get("NODE_BINARY") or shutil.which("node") or shutil.which("node.exe")
    if exe:
        return exe
    shim = Path(__file__).with_name("node.cmd")  # Windows shim kept next to the shared scripts
    return str(shim) if shim.is_file() else "node"


def _read_text(run_dir: Path, rel: str) -> str | None:
    try:
        path = run_dir / rel
        if not path.is_file():
            return None
        text = path.read_text(encoding="utf-8")
        return text if text.strip() else None
    except Exception:
        return None


def read_json(run_dir, rel: str) -> dict | None:
    try:
        path = Path(run_dir) / rel
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def read_status(run_dir) -> dict | None:
    return read_json(run_dir, str(STATUS_REL))


def enabled() -> bool:
    """False when the host-side recall is switched off (IDD_CASE_RECALL=0: offline runs, test batteries).

    A disabled recall leaves no step record and no report field — the host behaves exactly
    like a pre-integration one.
    """
    return os.environ.get("IDD_CASE_RECALL") != "0"


def run_recall(run_dir, intent: str | None = None, line_id: str | None = None, run_id: str | None = None,
               timeout_s: int = TIMEOUT_S) -> dict | None:
    """Run `case_recall.mjs recall` for one run directory and return its step status (None on failure).

    IDD_CASE_RECALL=0 disables the host-side recall entirely (offline runs, test batteries).
    """
    run_dir = Path(run_dir)
    try:
        if not enabled():
            return None
        if not run_dir.is_dir() or not CLI.is_file():
            return None
        cmd = [_node(), str(CLI), "recall", "--run-dir", str(run_dir)]
        for flag, value in (("--intent", intent), ("--line-id", line_id), ("--run-id", run_id)):
            if value:
                cmd += [flag, str(value)]
        # exit 0 = written, 2 = nothing to recall yet (status file still written), anything else = failure
        subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=timeout_s, cwd=str(REPO_ROOT))
        return read_status(run_dir)
    except Exception:
        return None


def chapter_md(run_dir) -> str | None:
    status = read_status(run_dir)
    if not status or status.get("status") != "completed":
        return None
    return _read_text(Path(run_dir), "case_recall/chapter.md")


def chapter_html(run_dir) -> str | None:
    status = read_status(run_dir)
    if not status or status.get("status") != "completed":
        return None
    return _read_text(Path(run_dir), "case_recall/chapter.html")


def disclosure(run_dir) -> str:
    """One honest line for a report that could not include the chapter."""
    status = read_status(run_dir) or {}
    state = status.get("status")
    if state == "skipped":
        return "历史案例对照：按设置（00_input/case_recall_opt_out）本次未做。"
    if state == "empty":
        return "历史案例对照：本次尚无可识别的分析结果与历史案例，未做对照。"
    if state == "failed":
        # the step's reason category only — raw error text may carry tokens
        # (null / undefined / NaN) that report gates treat as leaked values
        reason = str(status.get("reason") or "unknown")[:40]
        return (f"历史案例对照：回溯步骤失败（{reason}，详见 case_recall/step_status.json），"
                "本报告不含历史案例章节。")
    return "历史案例对照：回溯步骤未产出章节（case_recall 缺失），本报告不含历史案例章节。"
