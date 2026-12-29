"""Directly executable tests for the read-only page review aid."""
import runpy
import tempfile
import unittest
from pathlib import Path


inspect = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/page-evidence.py"))["inspect"]


class PageEvidenceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.run_dir = Path(folder.name).resolve()

    def scan(self, html):
        source = self.run_dir / "diagnostic-report.html"
        source.write_text(html, encoding="utf-8")
        result = inspect(self.run_dir)
        self.assertEqual(source.read_text(encoding="utf-8"), html)
        self.assertEqual(list(self.run_dir.iterdir()), [source])
        return result

    def test_closed_details_beyond_preview_and_independent_section_offsets(self):
        data = self.scan('<section id="why">' + '甲' * 1700 + '<details>各通道<b>独立</b>。'
                         '各自独立。相互独立。无连续越界段。持续越历史参考范围。</details></section>'
                         '<section id="quality">缺陷最高批与最低批。批次甲的成品率最低。</section>')
        self.assertNotIn("独立", data["section_samples"]["why"])
        prompts = data["review_prompts"]
        self.assertEqual(prompts["why"]["independence"]["count"], 3)
        self.assertEqual(prompts["why"]["duration"]["count"], 2)
        self.assertEqual(prompts["quality"]["batch_extrema"]["count"], 3)
        for key, rules in prompts.items():
            full = inspect(self.run_dir, key)
            self.assertEqual(list(full), [key])
            for hits in rules.values():
                for sample in hits["excerpts"]:
                    self.assertTrue(full[key].startswith(sample["text"], sample["offset"]))

    def test_qualifiers_unrelated_terms_and_non_content_are_not_claims(self):
        data = self.scan('线性相关弱不代表独立，也不代表相互独立。未能证明各通道独立。'
                         '两路不等于各自独立。相互独立尚未证实。未见持续越历史参考范围。'
                         '独立复算。独立窗口。批次甲不能证明最高。最低实测温度。'
                         '<style>各通道独立</style><script>无连续越界段</script>'
                         '<template>缺陷最高批</template>')
        self.assertEqual(data["review_prompts"], {})

    def test_sample_budget_does_not_truncate_counts_or_later_categories(self):
        data = self.scan('各自独立。' * 100 + '持续越包络。')
        hints = data["review_prompts"]["overview"]
        self.assertEqual(hints["independence"]["count"], 100)
        self.assertEqual(len(hints["independence"]["excerpts"]), 3)
        self.assertEqual(hints["duration"]["count"], 1)

    def test_only_closed_viewer_placeholder_is_dynamic(self):
        data = self.scan('<dialog id="figureViewer"><img alt=""><img src="missing.png"></dialog>'
                         '<img alt=""><dialog id="other"><img alt=""></dialog>')
        self.assertEqual(data["dynamic_viewer_slots"], 1)
        self.assertEqual(data["image_count"], 3)
        self.assertEqual(data["missing_or_outside_run"], ["missing.png", "", ""])


if __name__ == "__main__":
    unittest.main()
