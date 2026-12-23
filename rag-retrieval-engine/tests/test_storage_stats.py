"""Regression: StorageManager.get_stats() must read result JSON files instead of
parsing the filesystem path string (R30 L12 / /stats 500).

Run with the engine venv python (stdlib unittest, no pytest required):
    .venv/Scripts/python.exe tests/test_storage_stats.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.storage import StorageManager  # noqa: E402


class TestGetStats(unittest.TestCase):
    def test_get_stats_reads_result_json(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = str(Path(td) / "retrieval_engine.db")
            results_dir = Path(td) / "retrieval_runs"
            run_dir = results_dir / "run_test"
            run_dir.mkdir(parents=True)
            (run_dir / "retrieval_result.json").write_text(
                json.dumps({"total_chunks_retrieved": 3}), encoding="utf-8"
            )

            sm = StorageManager(db_path=db_path, results_dir=str(results_dir))
            stats = sm.get_stats()

            self.assertEqual(stats["total_persisted_chunks"], 3)
            self.assertIn("total_runs", stats)
            self.assertIn("total_indexed_sources", stats)
            self.assertIn("results_disk_usage_mb", stats)

    def test_get_stats_tolerates_corrupt_result_file(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = str(Path(td) / "retrieval_engine.db")
            results_dir = Path(td) / "retrieval_runs"
            run_dir = results_dir / "run_bad"
            run_dir.mkdir(parents=True)
            (run_dir / "retrieval_result.json").write_text("{not json", encoding="utf-8")

            sm = StorageManager(db_path=db_path, results_dir=str(results_dir))
            # A corrupt result file must not crash /stats; it contributes 0.
            stats = sm.get_stats()
            self.assertEqual(stats["total_persisted_chunks"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
