"""Offline quick-screen report regression tests, including group-local indices."""

import csv
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import build_screen_report as report


class QuickScreenReportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=ROOT, prefix=".tmp-screen-")
        self.addCleanup(tmp.cleanup)
        self.run = Path(tmp.name)
        self.csv = self.run / "00_input" / "window.csv"
        self.csv.parent.mkdir()
        self.source = {"time_col": "time", "data_path": str(self.csv)}

    def test_original_rows_in_short_windows(self):
        with self.csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["time", "channel"])
            writer.writerows((f"T{i}", i / 2) for i in range(241))
        key = None, "channel"
        points = report._read_series(self.csv, self.source, {key: {160}})[key]
        self.assertEqual(len(points), 241)
        self.assertEqual(points[160], (160, 80, "T160"))
        self.assertIn('cx="400.0"', report._sparkline(points, {160}))

    def test_numeric_group_inference_and_local_alert_positions(self):
        self.csv.write_text("batch,time,x\n001,A,10\n002,B,20\n001,C,11\n002,D,21\n",
                            encoding="utf-8")
        self.source["group_col"] = "batch"
        marks = {("1", "x"): {1}, ("2", "x"): {0}}
        series = report._read_series(self.csv, self.source, marks)
        self.assertEqual(series[("1", "x")], [(0, 10, "A"), (1, 11, "C")])
        self.assertEqual(series[("2", "x")], [(0, 20, "B"), (1, 21, "D")])
        alerts = [{"parameter": "x", "group": group, "observed": {"index": idx}}
                  for group, idx in [("1", 1), ("2", 0)]]
        (self.run / "alert.json").write_text(json.dumps({"alerts": alerts, "source": self.source}))
        self.assertEqual(report.main(["--run-dir", str(self.run)]), 1)
        page = (self.run / "sentinel/quick_screen_report.html").read_text(encoding="utf-8")
        self.assertEqual(page.count("data-points="), 2)
        self.assertEqual(page.count('data-index="1"'), 1)
        self.assertEqual(page.count('data-index="0"'), 1)

    def test_parquet_preserves_string_and_numeric_groups_and_timestamps(self):
        times = pd.date_range("2026-05-10", periods=4, freq="30s", tz="UTC")
        for suffix, values, key in [(".parquet", ["001", "002"], "002"), (".pq", [1, 2], "2")]:
            with self.subTest(suffix=suffix):
                table = self.csv.with_suffix(suffix)
                pd.DataFrame({"batch": values * 2, "time": times, "x": [4, 7, 6, 3]}).to_parquet(table)
                source = {"time_col": "time", "group_col": "batch", "data_path": str(table)}
                found = report._find_window_table(self.run, {"source": source}, None)
                self.assertEqual(found, table)
                marks = {(key, "x"): {1}}
                series = report._read_series(found, source, marks)
                self.assertEqual(series[(key, "x")], [(0, 7, str(times[1])), (1, 3, str(times[3]))])

    def test_long_grouped_series_keep_marked_rows_missing_values_and_endpoints(self):
        self.source["group_col"] = "batch"
        with self.csv.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["batch", "time", "x"])
            for i in range(2300):
                writer.writerow(["a", i, i])
                writer.writerow(["b", i, "-inf" if i == 5 else -i])
        key = "b", "x"
        points = report._read_series(self.csv, self.source, {key: {5, 17}})[key]
        self.assertLess(len(points), 2300)
        self.assertEqual(points[0], (0, 0, "0"))
        self.assertIn((5, None, "5"), points)
        self.assertIn((17, -17, "17"), points)
        self.assertEqual(points[-1], (2299, -2299, "2299"))
        self.assertIn('data-index="17"', report._sparkline(points, {5, 17}))

    def test_offline_alerts_and_history_survive_data_mismatch(self):
        self.csv.write_text("time,x\na,1\nb,2\n", encoding="utf-8")
        self.source["sha256"] = hashlib.sha256(self.csv.read_bytes()).hexdigest()
        case = self.run / "case_recall"
        case.mkdir()
        chapter = '<section id="case-recall">Prior results</section>'
        (case / "chapter.html").write_text(chapter, encoding="utf-8")
        (case / "step_status.json").write_text('{"status":"completed"}', encoding="utf-8")
        alert = {"parameter": "x", "severity": "warn", "rule_name": "WINDOW_DRIFT_PROJECTION",
                 "observed": {"value": 2}, "threshold": {"lsl": 1, "usl": 3},
                 "interpretation": "<script>bad()</script>"}
        (self.run / "alert.json").write_text(json.dumps({"alerts": [alert], "source": self.source}))
        for changed in (False, True):
            if changed:
                self.csv.write_text("time,x\na,99\nb,2\n", encoding="utf-8")
            self.assertEqual(report.main(["--run-dir", str(self.run)]), 1)
            page = (self.run / "sentinel/quick_screen_report.html").read_text(encoding="utf-8")
            self.assertIn(chapter, page)
            self.assertIn('data-severity="warn"', page)
            self.assertIn("1 ～ 3", page)
            self.assertNotIn("<script>bad()", page)
            self.assertNotIn("<script src=", page)
            self.assertEqual("数据文件指纹与告警记录不符" in page, changed)
            self.assertEqual("data-points=" in page, not changed)


if __name__ == "__main__":
    unittest.main()
