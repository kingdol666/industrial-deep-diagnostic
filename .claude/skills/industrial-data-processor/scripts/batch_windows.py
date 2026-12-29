"""Bind supplemental Line API batch tables to the actual process window.

Usage: batch_windows.py RUN_DIR --offset +08:00
Only the caller can confirm the timezone of an unzoned plant timestamp.
"""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import runpy
from datetime import datetime
from itertools import combinations
from types import SimpleNamespace

SHARED = Path(__file__).resolve().parents[3] / "shared" / "scripts"
audit = runpy.run_path(str(SHARED / "batch-window-check.py"))["audit"]


def read_json(file):
    return json.loads(file.read_bytes())


def digest(file):
    sha = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def tables(run):
    base = run / "00_input" / "data"
    for path in sorted(base.glob("*.csv")):
        manifest = path.with_suffix(".manifest.json")
        if not manifest.is_file():
            continue
        if not path.resolve().is_relative_to(run) or not manifest.resolve().is_relative_to(run):
            raise ValueError("Batch file outside this run")
        meta = read_json(manifest)
        if meta.get("profile") != "table":
            continue
        with path.open(encoding="utf-8-sig", newline="") as f:
            header = [v.strip() for v in next(csv.reader(f, strict=True), [])]
        if {"start_time", "end_time"}.issubset(header):
            yield path, meta


def collect(run, offset):
    sources = []
    for path, meta in tables(run):
        ctx = read_json(run / "00_input" / "report_context.json")
        line = os.getenv("IDD_LINE_ID") or ctx.get("line_id")
        if line and (line != meta.get("line_id") or ctx.get("line_id", line) != line):
            raise ValueError("Batch and process lines do not match")
        window = ctx["window"]
        if not meta.get("tool_id") or not 200 <= int(meta.get("http_status", 0)) < 300:
            raise ValueError("Missing successful Line API manifest for " + path.name)
        sha = digest(path)
        if meta.get("sha256") and meta["sha256"] != sha:
            raise ValueError("Batch digest differs from source manifest")
        facts = audit(SimpleNamespace(csv=path, start=window["from"], end=window["to"],
                                     offset=offset, start_col="start_time", end_col="end_time", limit=100))
        if digest(path) != sha:
            raise ValueError("Batch data changed during computation")
        if meta.get("rows") is not None and facts["counts"]["total"] != meta["rows"]:
            raise ValueError("Batch row count differs from source manifest")
        sources.append(dict(source_id=meta["tool_id"], label=meta.get("tool_name") or meta["tool_id"],
                            call_id=meta.get("call_id"),
                            file=path.relative_to(run).as_posix(), sha256=sha,
                            single_seconds=facts["covered_seconds"] - facts["overlap_seconds"], **facts))
    return dict(schema="batch-windows/1.0", offset=offset, sources=sources)


def render(data):
    lines = ["# 补充批次记录覆盖情况", "", "以下各表分别统计。区间含起点、不含终点，重叠时间只计算一次。"
             "整批检测量不能按重叠时长拆分，记录空档也不能解释为设备停机。"]
    for s in data["sources"]:
        c = s["counts"]
        span = s["window"]
        lines.extend(["", "## " + s["source_id"], "",
                      f"时间窗 {span['start']} 至 {span['end']}。",
                      f"共 {c['total']} 条记录，完整落窗 {c['full']} 条，跨界 {c['partial']} 条，"
                      f"窗外 {c['outside']} 条，无效 {c['invalid']} 条。", "",
                      "| 覆盖口径 | 时长（秒） |", "| --- | ---: |"])
        for label, key in (("全窗", "window"), ("有效记录覆盖并集", "covered"), ("仅一条覆盖", "single"),
                           ("多条重叠", "overlap"), ("没有有效记录覆盖", "gap")):
            lines.append(f"| {label} | {s[key+'_seconds']:.12g} |")
        for gap in s["gaps"]:
            lines.append(f"\n空档 {gap['start']} 至 {gap['end']}，共 {gap['seconds']:.12g} 秒。")
        if s["gaps_truncated"]:
            lines.append(f"共 {s['gap_count']} 段空档，仅列出前 {len(s['gaps'])} 段。")
        if c["invalid"]:
            lines.append("存在无效记录，覆盖情况仅按有效记录计算，需回查原始时间戳。")
        lines.append(f"\n原表 `{s['file']}`，行号和交集明细见同目录 batch_windows.json。")
    return "\n".join(lines) + "\n"


def intersections(source, limit=100):
    """Compare original intervals before clipping. Never add pairwise overlaps for coverage."""
    stamp = datetime.fromisoformat
    start, end = (stamp(source['window'][k]) for k in ('start', 'end'))
    rows = [row for row in source['rows'] if row['status'] in ('partial', 'full')]
    pairs = []
    for a, b in combinations(rows, 2):
        left, right = stamp(a['start']), stamp(a['end'])
        other_left, other_right = stamp(b['start']), stamp(b['end'])
        lo, hi = max(left, other_left), min(right, other_right)
        window_seconds = (min(hi, end) - max(lo, start)).total_seconds()
        if window_seconds <= 0:
            continue
        pairs.append(dict(rows=[a['source_row'], b['source_row']],
                          first_within_second=other_left <= left and right <= other_right,
                          second_within_first=left <= other_left and other_right <= right,
                          original_seconds=(hi - lo).total_seconds(),
                          in_window_seconds=window_seconds))
    return dict(source_id=source['source_id'], file=source['file'], pairs=pairs[:limit],
                truncated=source['rows_truncated'] or len(pairs) > limit)


def publish(run, offset=None, verify=False, show_intersections=False):
    out = run / "02_processed"
    output, brief = out / "batch_windows.json", out / "batch_windows.md"
    if verify and output.is_file():
        offset = read_json(output)["offset"]
    facts = collect(run, offset)
    if not facts["sources"] and not output.exists() and not brief.exists():
        return None
    if not facts["sources"]:
        raise ValueError("Previous coverage exists but corresponding tables are missing")
    text = render(facts)
    if verify:
        if not output.is_file() or not brief.is_file() or read_json(output) != facts or brief.read_text(encoding="utf-8") != text:
            raise ValueError("Missing or stale batch windows. Re-run batch_windows.py RUN_DIR --offset <confirmed offset>")
    else:
        out.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        brief.write_text(text, encoding="utf-8")
    if show_intersections:
        return json.dumps([intersections(s) for s in facts["sources"]], ensure_ascii=False)
    return text


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--offset", help="Confirmed fixed offset for unzoned batch timestamps")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--intersections", action="store_true",
                        help="Read-only check of pairwise overlaps by CSV line, up to 100 rows and pairs per table")
    opts = parser.parse_args()
    try:
        text = publish(opts.run_dir.resolve(), opts.offset, opts.verify or opts.intersections, opts.intersections)
        print(text if text else "No supported supplemental batch tables.")
    except (OSError, KeyError, TypeError, ValueError, OverflowError, csv.Error) as error:
        parser.error(str(error))
