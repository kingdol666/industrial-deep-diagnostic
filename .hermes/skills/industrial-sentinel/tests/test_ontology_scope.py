"""Line-bound ontology reuse and first publication, using a disposable store."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
SKILLS = ROOT / ".claude" / "skills"
sys.path.insert(0, str(SKILLS / "industrial-sentinel" / "scripts"))
sys.path.insert(0, str(SKILLS / "industrial-doe-analyzer" / "scripts"))
sys.path.insert(0, str(SKILLS / "industrial-line-stability-report" / "scripts"))

import build_baseline
import doe_ontology_prepare as doe
import ontology_prepare_common as oc
import sentinel
import sentinel_ontology_prepare as watch
from lstcore import ontology as stability


class OntologyScopeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT, prefix=".tmp-ontology-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = self.root / "store"
        env = patch.dict(os.environ, IDD_LINE_ID="line-A", IDD_ONTOLOGY_SCENE="",
                         IDD_ONTOLOGY_SOURCE="", ONTOLOGY_STORE_DIR=str(self.store))
        env.start()
        self.addCleanup(env.stop)

    def fixture(self, name):
        run = self.root / name
        oc.write_json_strict(run / "00_input/report_context.json", {
            "parameter_cols": ["temp", "press"], "units": {"temp": "degC", "press": "kPa"},
            "spec_limits": {"temp": {"lsl": 49.5, "usl": 50.5}},
        })
        (run / "00_input/history.csv").write_text("time,temp,press\n1,50,25\n", encoding="utf-8")
        return run

    def test_first_publish_then_reuse_requires_scene_grant(self):
        first = watch.prepare(self.fixture("first"), scene_key="A")
        self.assertEqual(first["action"], "built")
        self.assertTrue(first["store"]["published"], first["store"])
        before = (self.store / "index.json").read_bytes()
        second = watch.prepare(self.fixture("second"), scene_key="A")
        self.assertEqual(second["lookup"], "miss")
        self.assertFalse(second["store"]["published"])
        self.assertIn("ONTOLOGY_SCENE_UNAUTHORIZED", second["store"]["error"])
        self.assertTrue(Path(second["ontology_path"]).is_file())
        self.assertEqual(before, (self.store / "index.json").read_bytes())
        os.environ["IDD_ONTOLOGY_SCENE"] = "A"
        third = watch.prepare(self.fixture("third"), scene_key="A")
        self.assertEqual(third["action"], "reused")
        self.assertEqual(Path(third["ontology_path"]).read_bytes(), Path(first["ontology_path"]).read_bytes())

    def test_filter_before_ranking_exact_and_extension(self):
        for profile in ("sentinel", "stability", "improvement", "doe"):
            with self.subTest(profile=profile):
                entries = []
                for scene, version in (("A", 1), ("A", 2), ("B", 9)):
                    path = f"{scene}/{profile}/v{version}/ontology.json"
                    oc.write_json_strict(self.store / path, {"scene": scene})
                    entries.append(dict(profile=profile, scene_key=scene, version=version,
                                        path=path, context_fp="shared"))
                oc.write_json_strict(self.store / "index.json", {"entries": entries})

                def lookup(fp="shared"):
                    fn = doe._lookup if profile == "doe" else oc.lookup
                    return fn(self.store, profile=profile, scene_key="A", context_fp=fp)

                with patch.dict(os.environ, IDD_LINE_ID=""):
                    self.assertEqual(lookup()["entry"]["version"], 9)  # unbound CLI
                self.assertEqual(lookup()["status"], "miss")
                self.assertEqual(lookup("changed")["status"], "miss")
                with patch.dict(os.environ, IDD_ONTOLOGY_SCENE="A"):
                    self.assertEqual(lookup()["entry"]["version"], 2)
                    self.assertEqual(lookup("changed")["status"], "scene_only")
                    os.environ["IDD_ONTOLOGY_SOURCE"] = str(self.store / entries[0]["path"])
                    self.assertEqual(lookup()["entry"]["version"], 1)
                    os.environ["IDD_ONTOLOGY_SOURCE"] = str(self.store / entries[-1]["path"])
                    self.assertEqual(lookup()["status"], "miss")
                    self.assertEqual(lookup("changed")["status"], "miss")

    def test_explicit_source_cannot_bypass_grant(self):
        watch.prepare(self.fixture("foreign"), scene_key="B")
        foreign = self.store / oc.read_store_index(self.store)["entries"][0]["path"]
        run = self.fixture("local")
        os.environ["IDD_ONTOLOGY_SCENE"] = "A"
        with self.assertRaisesRegex(ValueError, "ONTOLOGY_SOURCE_UNAUTHORIZED"):
            watch.prepare(run, ontology=foreign, scene_key="A")
        with self.assertRaisesRegex(ValueError, "ONTOLOGY_SOURCE_UNAUTHORIZED"):
            build_baseline.load_ontology_windows(foreign, run)
        self.assertIn("ONTOLOGY_SOURCE_UNAUTHORIZED", sentinel.resolve_ontology(foreign, run)[2])
        owned = self.root / "custom.json"
        owned.write_bytes(foreign.read_bytes())
        with self.assertRaisesRegex(ValueError, "ONTOLOGY_SOURCE_UNAUTHORIZED"):
            watch.prepare(run, ontology=owned, scene_key="A")
        os.environ["IDD_ONTOLOGY_SOURCE"] = str(owned)
        result = watch.prepare(run, ontology=owned, scene_key="A")
        self.assertEqual(result["build_mode"], "full")
        self.assertIsNone(sentinel.resolve_ontology(None, run)[2])
        self.assertTrue(build_baseline.load_ontology_windows(result["ontology_path"], run))

    def test_stability_discovery_requires_index_and_scene(self):
        path = "B/stability/v1/ontology.json"
        oc.write_json_strict(self.store / path, {"scene": "B"})
        os.environ["IDD_ONTOLOGY_SCENE"] = "B"
        self.assertIsNone(stability.discover_ontology(None, None, "B", None)["ontology"])
        oc.write_json_strict(self.store / "index.json", {"entries": [
            dict(profile="stability", scene_key="B", version=1, path=path)]})
        self.assertEqual(stability.discover_ontology(None, None, "B", None)["ontology"]["scene"], "B")
        os.environ["IDD_ONTOLOGY_SCENE"] = "A"
        self.assertIsNone(stability.discover_ontology(None, None, "B", None)["ontology"])
        with self.assertRaisesRegex(ValueError, "ONTOLOGY_SOURCE_UNAUTHORIZED"):
            stability.discover_ontology(None, self.store / path, "B", None)

    def test_advisory_analyzer_rejects_foreign_explicit_ontology(self):
        run = self.fixture("advisory")
        data = run / "00_input/data.csv"
        data.write_text("temp,press\n" + "50,25\n" * 200, encoding="utf-8")
        path = "B/improvement/v1/ontology.json"
        oc.write_json_strict(self.store / path, {"scene": "B"})
        oc.write_json_strict(self.store / "index.json", {"entries": [
            dict(profile="improvement", scene_key="B", version=1, path=path)]})
        os.environ["IDD_ONTOLOGY_SCENE"] = "A"
        command = SKILLS / "industrial-improvement-advisor/scripts/improvement_analyzer.py"
        result = subprocess.run([sys.executable, str(command), "analyze", "--run-dir", str(run),
                                 "--data", str(data), "--ontology", str(self.store / path)],
                                text=True, capture_output=True, timeout=45)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ONTOLOGY_SOURCE_UNAUTHORIZED", result.stderr)


if __name__ == "__main__":
    unittest.main()
