#!/usr/bin/env python
"""Read-only interval audit for a batch CSV. All intervals are half-open."""

import argparse
import csv
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

OFFSET = r"[+-](?:[01]\d|2[0-3]):[0-5]\d"
STAMP = re.compile(r"\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|" + OFFSET + r")?")
ZERO = timedelta()


def parse_time(text):
    text = text.strip()
    if not STAMP.fullmatch(text):
        raise ValueError("expected YYYY-MM-DD HH:MM:SS with optional fraction and zone")
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def audit(args):
    start, end = parse_time(args.start), parse_time(args.end)
    zone = start.tzinfo
    if args.offset:
        if not re.fullmatch(OFFSET, args.offset):
            raise ValueError("--offset must be a fixed offset such as +08:00")
        zone = parse_time("2000-01-01T00:00:00" + args.offset).tzinfo

    def normalize(value, location):
        if not args.offset and (value.tzinfo is None) != (zone is None):
            raise ValueError(f"{location}: mixed naive and timezone-aware timestamps require --offset")
        if value.tzinfo is None:
            return value.replace(tzinfo=zone)
        return value.astimezone(zone)

    start, end = normalize(start, "--start"), normalize(end, "--end")
    if end <= start:
        raise ValueError("--end must be later than --start")
    if args.limit < 0:
        raise ValueError("--limit must be nonnegative")
    if args.start_col == args.end_col:
        raise ValueError("start and end columns must be different")

    counts = dict(total=0, full=0, partial=0, outside=0, invalid=0, cross_day=0, overlap_rows=0)
    intervals, details = [], {}
    with args.csv.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        headers = [key.strip() for key in next(reader, [])]
        for key in (args.start_col, args.end_col):
            if headers.count(key) != 1:
                raise ValueError(f"expected exactly one column named {key!r}")
        a, b = headers.index(args.start_col), headers.index(args.end_col)
        while True:
            line = reader.line_num + 1  # first physical line, including quoted multiline records
            row = next(reader, None)
            if row is None:
                break
            counts["total"] += 1
            item = {"source_row": line, "status": "invalid"}
            if len(details) < args.limit:
                details[line] = item
            if len(row) != len(headers):
                item["reason"] = "column_count"
                counts["invalid"] += 1
                continue
            try:
                left, right = parse_time(row[a]), parse_time(row[b])
            except ValueError:
                item["reason"] = "invalid_timestamp"
                counts["invalid"] += 1
                continue
            left = normalize(left, f"row {line}")
            right = normalize(right, f"row {line}")
            if right <= left:
                item["reason"] = "non_positive_duration"
                counts["invalid"] += 1
                continue
            length = max(ZERO, min(right, end) - max(left, start))
            status = "outside" if not length else ("full" if start <= left and right <= end else "partial")
            cross_day = left.date() != right.date()
            counts[status] += 1
            counts["cross_day"] += int(cross_day)
            intervals.append((left, right, line))
            item.update(status=status, start=left.isoformat(), end=right.isoformat(),
                        cross_day=cross_day, in_window_seconds=length.total_seconds())

    gaps, gap_count, gap_time = [], 0, ZERO

    def gap(left, right):
        nonlocal gap_count, gap_time
        if right > left:
            gap_count += 1
            gap_time += right - left
            if len(gaps) < args.limit:
                gaps.append(dict(start=left.isoformat(), end=right.isoformat(),
                                 seconds=(right - left).total_seconds()))

    # Source flags cover the original intervals. Durations below are clipped
    # to the requested window. Sorting once also handles nested and duplicate rows.
    intervals.sort()
    previous_end = None
    covered_until = overlap_until = start
    overlap_time = ZERO
    for i, (left, right, line) in enumerate(intervals):
        overlaps = ((previous_end is not None and previous_end > left)
                    or (i + 1 < len(intervals) and intervals[i + 1][0] < right))
        counts["overlap_rows"] += int(overlaps)
        if line in details:
            details[line]["overlaps_other"] = overlaps
        previous_end = max(previous_end, right) if previous_end else right
        left, right = max(start, left), min(end, right)
        if left >= right:
            continue
        gap(covered_until, left)
        # Union of intersections with earlier rows, counting triple overlap once.
        shared_end = min(covered_until, right)
        overlap_time += max(ZERO, shared_end - max(left, overlap_until))
        overlap_until = max(overlap_until, shared_end)
        covered_until = max(covered_until, right)
    gap(covered_until, end)

    return {
        "window": {"start": start.isoformat(), "end": end.isoformat(), "interval": "[start,end)"},
        "counts": counts, "window_seconds": (end - start).total_seconds(),
        "covered_seconds": (end - start - gap_time).total_seconds(),
        "overlap_seconds": overlap_time.total_seconds(), "gap_seconds": gap_time.total_seconds(),
        "gap_count": gap_count, "gaps": gaps, "gaps_truncated": gap_count > len(gaps),
        "rows": list(details.values()), "rows_truncated": counts["total"] > len(details),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--start-col", default="start_time")
    parser.add_argument("--end-col", default="end_time")
    parser.add_argument("--offset", help="zone for naive timestamps and output, e.g. +08:00 or --offset=-05:00")
    parser.add_argument("--limit", type=int, default=100, help="maximum rows and gaps to print, 0 for summary")
    # argparse otherwise treats a separate negative UTC offset as a flag.
    argv = sys.argv[1:]
    if "--offset" in argv:
        i = argv.index("--offset")
        if i + 1 < len(argv) and re.fullmatch(OFFSET, argv[i + 1]):
            argv[i:i + 2] = ["--offset=" + argv[i + 1]]
    args = parser.parse_args(argv)
    try:
        print(json.dumps(audit(args), separators=(",", ":")))
    except (OSError, csv.Error, ValueError, OverflowError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
