"""Read-only review aid. No browser, script execution, network, verdict or file writes."""
import argparse
import json
import re
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit


# Scan the full section, including closed details. A match is a question for
# the reviewer, never a verdict. Offsets refer to the text from --section.
REVIEW_PATTERNS = {
    "independence": re.compile(r"(?:各(?:个)?通道\s*(?:相互|各自)?|各自|相互|彼此|互相)\s*独立"),
    "duration": re.compile(r"(?:无|没有|未见)\s*连续越(?:界|限)段|持续\s*越(?:过|出)?\s*(?:历史参考|包络)"),
    "batch_extrema": re.compile(r"最[高低大小](?=\s*批)|(?:批次?|缺陷|[A-Za-z]{1,12}\d{1,20})[^。；，\n]{0,18}?最[高低]"),
}
QUALIFIER = re.compile(
    r"(?:不代表|不等于|并非|未能|尚未|无法|不能|不足以|并不|尚无证据|没有证据|难以|不构成|≠)"
    r"[^，。；、！？]{0,12}$|(?:不|非|无|未见|没有|并无|不是|未发现)\s*$")


def review_prompts(text):
    result = {}
    for name, pattern in REVIEW_PATTERNS.items():
        count, excerpts = 0, []
        for match in pattern.finditer(text):
            i, j = match.span()
            claim = j-2 if name == "batch_extrema" else i
            if QUALIFIER.search(text[max(0, claim-24):claim]) or re.match(
                    r"^\s*(?:尚未|未能|无法|不能|有待|待核|仍需|未证实)", text[j:j+8]):
                continue
            count += 1
            if len(excerpts) < 3:
                start = max(0, i-34)
                excerpts.append({"offset": start, "text": text[start:j+42]})
        if count:
            result[name] = {"count": count, "excerpts": excerpts}
    return result


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sections = {"overview": []}
        self.section = "overview"
        self.ids = Counter()
        self.links = []
        self.images = []
        self.figure_viewer = False
        self.viewer_slots = 0
        self.omit = 0
        self.articles = 0
        self.charts = []
        self.stack = []

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag in ("script", "style", "template", "noscript"):
            self.omit += 1
        if self.omit:
            return
        ident = attr.get("id")
        if ident:
            self.ids[ident] += 1
        if tag == "section":
            self.stack.append(self.section)
            if ident:
                self.section = ident
                self.sections.setdefault(ident, [])
        if tag == "article" and "evidence-article" in (attr.get("class") or "").split():
            self.articles += 1
        if tag == "a" and (attr.get("href") or "").startswith("#"):
            self.links.append(unquote(attr["href"][1:]))
        if tag == "dialog":
            self.figure_viewer = ident == "figureViewer" and "open" not in attr
        if tag == "img":
            # The closed lightbox receives its source when a figure is opened.
            if self.figure_viewer and "src" not in attr and attr.get("alt") == "":
                self.viewer_slots += 1
            else:
                self.images.append(attr.get("src") or "")
        if ident and ("chart-canvas" in (attr.get("class") or "").split() or "data-chart" in attr):
            self.charts.append(ident)

    def handle_endtag(self, tag):
        if not self.omit and tag == "dialog":
            self.figure_viewer = False
        if tag in ("script", "style", "template", "noscript"):
            self.omit = max(self.omit - 1, 0)
        if not self.omit and tag == "section" and self.stack:
            self.section = self.stack.pop()

    def handle_data(self, data):
        if not self.omit and data.strip():
            self.sections[self.section].append(" ".join(data.split()))


def inspect(run, section=None):
    def read(name):
        path = (run / name).resolve()
        if not path.is_relative_to(run):
            raise ValueError("Review source outside run")
        return path.read_text(encoding="utf-8-sig") if path.is_file() else ""

    def artifact(name):
        return json.loads(read(name) or "{}")

    html = read("diagnostic-report.html")
    page = Page()
    page.feed(html)
    page.close()
    if section:
        if section not in page.sections:
            raise ValueError("Unknown section. Choose " + ", ".join(page.sections))
        return {section: " ".join(page.sections[section])}
    manifest = artifact("render_manifest.json")
    summary = artifact("run_summary.json")
    chapter = read("case_recall/chapter.html").strip()
    checked, missing, other = [], [], 0
    for src in page.images:
        url = urlsplit(src)
        if url.scheme or url.netloc:
            other += 1
            continue
        path = (run / unquote(url.path)).resolve()
        if not path.is_relative_to(run) or not path.is_file() or path.stat().st_size == 0:
            missing.append(src)
        else:
            checked.append(path.relative_to(run).as_posix())
    text = {key: " ".join(words) for key, words in page.sections.items()}
    return {
        "scope": "static DOM only; inspect browser behavior separately",
        "input_bytes": len(html.encode("utf8")),
        "manifest_run_id": manifest.get("run_id"),
        "summary_run_id": summary.get("run_id"),
        "reader_brief": summary.get("reader_brief"),
        "selfcheck_claim": artifact("html_selfcheck.json").get("summary"),
        "section_samples": {k: v[:1300 if k == "overview" else 700] for k, v in text.items()},
        "section_lengths": {k: len(v) for k, v in text.items()},
        "review_prompts": {k: hits for k, v in text.items() if (hits := review_prompts(v))},
        "hypotheses": len(manifest.get("hypotheses") or []),
        "evidence_articles": page.articles,
        "manifest_charts": len(manifest.get("charts") or []),
        "chart_ids": page.charts,
        "chart_ids_not_found": [c.get("id") for c in (manifest.get("charts") or [])
                                if isinstance(c, dict) and c.get("id") not in page.ids],
        "init_occurrences": html.count("echarts.init("),
        "image_count": len(page.images),
        "dynamic_viewer_slots": page.viewer_slots,
        "local_images": checked,
        "missing_or_outside_run": missing,
        "non_local_or_embedded_images": other,
        "duplicate_ids": [k for k, v in page.ids.items() if v > 1],
        "missing_anchors": [key for key in page.links if key not in page.ids],
        "chapter_occurrences": html.count(chapter) if chapter else None,
        "recall_status": artifact("case_recall/step_status.json").get("status"),
        "advisory_status": artifact("advisory/step_status.json").get("status"),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--section", help="one section id, or overview, for complete text")
    args = parser.parse_args()
    print(json.dumps(inspect(args.run_dir.resolve(), args.section), ensure_ascii=False))
