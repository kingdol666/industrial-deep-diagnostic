#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""render_page.py — 深度诊断报告页的确定性渲染器（html-builder-protocol v3.1）。

分工（v3.1）：Understand（读工件）与 Model（写 render_manifest.json）仍是 Agent 的解读工作；
Render（页面组装）从 Agent 逐字手写改为本脚本确定性组装——版式/CSS/加载设施逐字携带自
design-system 模板，全部内容来自 manifest 与工件（数字不可手算），html_selfcheck 由脚本计算。

用法：
  uv run --project <shared>/scripts python render_page.py --run-dir <RUN_DIR> [--out diagnostic-report.html]

退出码：0 成功（页面 + html_selfcheck.json 落盘）；3 输入缺失（manifest/模板）；1 渲染异常。
自检失败不阻断落盘（selfcheck 如实记录 FAIL 项，html-reviewer 会拦截）。
"""
import argparse
import html
import json
import re
from functools import lru_cache
from datetime import datetime, timezone
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STYLE = HERE.parents[3] / ".claude" / "shared" / "report-design" / "report.css"
TEMPLATE = HERE.parent.parent / "diagnostic-html-visualizer" / "references" / "report-template.html"
SELFCHECK_ITEMS = [
    "html_opens", "cdn_multi_source", "chart_initialized", "three_initialized",
    "local_images_resolve", "evidence_chain_three_layers", "comprehension_path",
    "manifest_alignment", "runtime_readiness_degradation",
]
RENDERER_MARK = "rendered by render_page.py (deterministic, manifest-driven)"


def esc(text):
    return html.escape(str(text if text is not None else ""), quote=True)


def json_script(value):
    # Data values (including process labels) must never close the script element.
    return json.dumps(value, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c")


def display(value):
    if isinstance(value, dict):
        return " · ".join(f"{k} {display(v)}" for k, v in value.items() if v is not None)
    if isinstance(value, list):
        return " → ".join(display(v) for v in value)
    return "" if value is None else str(value)


@lru_cache(maxsize=8)
def load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def resolve_data_source(run_dir, ref):
    """解析 'file.json#a.b[0].c' 引用；返回 JSON 值或 None。永不臆造。"""
    if not isinstance(ref, str) or not ref:
        return None
    base, _, frag = ref.partition("#")
    path = run_dir / base
    if not path.exists():
        path = run_dir / "02_processed" / base
    if not path.exists():
        path = run_dir / "04_diagnostics" / base
    if path.suffix.lower() != ".json" or not path.resolve().is_relative_to(run_dir.resolve()):
        return None
    data = load_json(path)
    if data is None or not frag:
        return data
    cur = data
    for tok in re.findall(r"[^\.\[\]]+|\[\d+\]", frag):
        tok = tok.strip()
        if not tok:
            continue
        try:
            if tok.startswith("["):
                cur = cur[int(tok[1:-1])]
            elif isinstance(cur, list):
                cur = cur[int(tok)]
            else:
                cur = cur[tok]
        except Exception:
            return None
    return cur


def resolve_option(value, run_dir, field=None):
    """Insert exact series/axis values from the current run without LLM transcription."""
    if isinstance(value, dict):
        if set(value) == {"$ref"}:
            data = resolve_data_source(run_dir, value["$ref"])
            # Some producers point at a complete series instead of its array.
            # Only unwrap at a data slot. Whole-series references retain style.
            if field == "data" and isinstance(data, dict):
                data = data.get("data")
            if field == "data" and not isinstance(data, list):
                raise ValueError("chart data must resolve to an array")
            if data is None:
                raise ValueError("unresolved chart reference")
            return data
        return {k: resolve_option(v, run_dir, k) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve_option(v, run_dir) for v in value]
    return value


def chart_has_data(option):
    if not isinstance(option, dict) or not option.get("series"):
        return False
    series = option["series"]
    for s in series if isinstance(series, list) else [series]:
        if not isinstance(s, dict):
            return False
        if "data" not in s and (option.get("dataset") or s.get("nodes") or s.get("source")):
            continue
        values = s.get("data")
        if not isinstance(values, list) or not any(v is not None and v != "-" for v in values):
            return False
    return True


def fallback_option(chart, run_dir):
    """charts[] 无 echarts_option 时：由 data_source 解析出最朴素的条形/折线 option。
    解析不出真实数据 → 返回 None（页面给诚实占位，自检如实记 FAIL）。"""
    value = resolve_data_source(run_dir, chart.get("data_source"))
    if value is None:
        return None
    series = []
    x = None
    if isinstance(value, list) and value:
        if all(isinstance(v, dict) and len(v) <= 6 for v in value) and value and all(isinstance(k, str) for k in value[0]):
            keys = list(value[0].keys())
            cat_key = next((k for k in keys if any(w in k.lower() for w in ("name", "batch", "id", "label", "time"))), keys[0])
            x = [str(v.get(cat_key)) for v in value]
            for k in keys:
                if k == cat_key:
                    continue
                vals = [v.get(k) for v in value]
                if any(v is not None for v in vals) and all(isinstance(v, (int, float)) for v in vals if v is not None):
                    series.append({"name": k, "type": "bar", "data": vals})
        elif all(isinstance(v, (int, float)) for v in value):
            series.append({"name": chart.get("id", "series"), "type": "bar", "data": value})
    if not series:
        return None
    return {"tooltip": {}, "legend": {"show": len(series) > 1}, "grid": {"left": 48, "right": 24, "top": 36, "bottom": 44},
            "xAxis": {"type": "category", "data": x or []}, "yAxis": {"type": "value"}, "series": series}


def section(no, sec_id, title, body, note=""):
    note_html = f'<div class="rpt-sec-sub">{note}</div>' if note else ""
    return (f'<section class="rpt-sec" id="{esc(sec_id)}" data-manifest="{esc(sec_id)}">'
            f'<div class="rpt-sec-head"><span class="rpt-sec-no">{esc(no)}</span><h2>{esc(title)}</h2>{note_html}</div>'
            f'<div class="rpt-content">{body}</div></section>')


def reader_brief(run_dir):
    """Use only the four signed-off reading lines at the start of the executive summary."""
    md = run_dir / "report.md"
    if not md.is_file():
        return {}
    text = md.read_text(encoding="utf-8")
    # Keep section boundaries and label punctuation in sync with report-content.mjs readerBrief.
    sections = re.split(r"(?m)^##\s+", text)[1:]
    section = next((s for s in sections if "执行摘要" in s.partition("\n")[0]), "")
    brief = {}
    for line in section.splitlines():
        match = re.fullmatch(r"(?:[-*]\s+)?\*\*(结论|影响|依据|先做什么)[：:]?\*\*[：:]?\s*(.+)", line.strip())
        if match:
            field, value = match.groups()
            if field in brief or not value.strip():
                return {}
            brief[field] = value.strip()
    return brief if len(brief) == 4 else {}


def score_box(title, raw, note, kind):
    if raw is None or raw == "":
        return ""
    # A decimal fraction is ambiguous. Never convert it to a percentage.
    s = str(raw).strip()
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(/100|%)?\s*([（(].*?[）)])?", s)
    track = ""
    if match and 0 <= float(match[1]) <= 100 and (match[2] or float(match[1]) > 1):
        track = f'<div class="scale"><i style="width:{match[1]}%"></i></div>'
    return (f'<div class="score {kind}"><span>{title}</span>'
            f'<strong class="rpt-seal-num">{esc(s)}</strong>{track}<small>{esc(note)}</small></div>')


def build_masthead(m, run_dir):
    c, scope = m.get("conclusion") or {}, m.get("scope") or {}
    ctype = c.get("type") or ""
    name = {"NEEDS_DATA": "证据不足，需补充数据", "COMPETING_SET": "多个原因仍需区分",
            "DETERMINED": "已判定根因"}.get(ctype, ctype or "诊断类型未报告")
    layers = m.get("evidence_layers") or {}
    stat, physics = layers.get("statistical") or {}, layers.get("physics") or {}
    action = next(iter(m.get("actions") or []), "")
    first = action.get("action") if isinstance(action, dict) else action
    excluded = [h for h in m.get("hypotheses") or [] if h.get("status") == "excluded"]
    finding = c.get("primary_finding") or c.get("statement") or c.get("summary")
    brief = reader_brief(run_dir)
    plain = c.get("plain_language") or c.get("plain") or ""
    lead = brief.get("结论") or plain or finding
    cap = c.get("confidence_ceiling")
    confidence_note = "现有证据对根因的支持程度" + (f" · 上限 {cap}" if cap is not None else "")
    seal = (score_box("根因置信度", c.get("confidence"), confidence_note, "confidence") +
            score_box("报告质量评分", c.get("judge_score", (m.get("_meta") or {}).get("judge_score")),
                      "评估材料质量，不能当作确诊概率", "judge"))
    impact = brief.get("影响") or c.get("impact")
    signal = brief.get("依据") or stat.get("strongest_signal")
    prompt = brief.get("先做什么") or first
    rows = "".join(f'<div class="brief-line"><b>{k}</b><span>{esc(display(v))}</span></div>'
                   for k, v in [("影响", impact), ("依据", signal), ("先做什么", prompt)] if v and v != lead)
    details = "".join(f'<p class="{cls}">{esc(display(v))}</p>' for cls, v in [
        ("hero-statement", finding), ("hero-plain", plain), ("rpt-seal-cap", c.get("confidence_ceiling_reason"))
    ] if v and v != lead)
    cells = ""
    for label, value in [
        ("统计证据", stat.get("strongest_signal") or stat.get("summary") or "未报告定量信号"),
        ("已排除", "、".join(h.get("name") or h.get("id", "") for h in excluded) or "未排除候选"),
        ("物理机制", physics.get("summary") or physics.get("chain_steps") or "尚待验证"),
        ("推荐动作", first or "未提出操作建议")]:
        cells += f'<div class="key-cell"><div class="kl">{label}</div><div class="kv">{esc(display(value))}</div></div>'
    title = c.get("title") or m.get("scene") or scope.get("line") or "诊断报告"
    meta = "".join(f'<span>{k} <b>{esc(display(v))}</b></span>' for k, v in (
        ("数据窗", scope.get("window")), ("产品", scope.get("product")), ("样本", scope.get("sample_size"))) if v)
    return (f'<header class="rpt-masthead" id="hero" data-manifest="conclusion">'
            f'<div class="hero-bar"><span class="rpt-kicker">工业诊断报告</span><span>{esc(ctype)}</span></div>'
            f'<h1 class="display">{esc(title)}</h1>'
            f'<div class="rpt-meta" data-manifest="scope">{meta}</div>'
            f'<div class="rpt-verdict"><div class="hero-lede">'
            f'<div class="rpt-seal-grade">{esc(name)}</div>'
            f'<p class="hero-plain">{esc(lead)}</p>{rows}</div>'
            + (f'<aside class="rpt-seal" aria-label="两类评分">{seal}</aside>' if seal else "")
            + '</div><details class="basis"><summary>查看完整判据与排除理由</summary>'
            + details + f'<div class="key-findings">{cells}</div></details>'
            + '<div class="caption"><a href="#where">定位工序</a><a href="#how">比较原因</a>'
              '<a href="#evidence">查看证据</a>' +
            ('<a href="#checks">现场核查清单</a>' if m.get("actions") else "") + '</div></header>')


def process_chain(steps):
    """Keep the mechanism sequence and distinguish measured from inferred steps in the original text."""
    if not isinstance(steps, list):
        return f'<p>{esc(display(steps))}</p>' if steps else ""
    cells = ""
    for step in steps:
        if isinstance(step, dict):
            body = "".join(f'<div>{esc(display(value))}</div>' for value in step.values() if value is not None)
        else:
            body = esc(display(step))
        cells += f'<li>{body}</li>'
    return f'<ol class="mechanism">{cells}</ol>' if cells else ""


def coverage_track(source):
    """Sweep clipped half-open intervals. Never infer a timeline from duration ratios."""
    def instant(value):
        point = datetime.fromisoformat(value)
        if point.utcoffset() is None:
            raise ValueError("explicit timezone required")
        return point

    def duration(seconds):
        return f"{seconds / 60:g} 分钟" if seconds % 60 == 0 else f"{seconds:g} 秒"

    start = instant(source["window"]["start"])
    end = instant(source["window"]["end"])
    seconds = (end - start).total_seconds()
    if seconds <= 0 or seconds != source["window_seconds"] or start.utcoffset() != end.utcoffset():
        raise ValueError("inconsistent window")
    changes = {start: 0, end: 0}
    for item in source["rows"]:
        if item.get("status") in ("invalid", "outside"):
            continue
        a, b = max(start, instant(item["start"])), min(end, instant(item["end"]))
        if a >= b:
            continue
        changes[a] = changes.get(a, 0) + 1
        changes[b] = changes.get(b, 0) - 1
    tags = ("gap", "single", "overlap")
    names = {"gap": "空档", "single": "单条记录", "overlap": "多条重叠"}
    totals = {tag: 0 for tag in tags}
    spans, active, last = [], 0, start
    for t, delta in sorted(changes.items()):
        if last < t:
            tag = tags[min(active, 2)]
            totals[tag] += (t - last).total_seconds()
            if spans and spans[-1][0] == tag:
                spans[-1] = (tag, spans[-1][1], t)
            else:
                spans.append((tag, last, t))
        last, active = t, active + delta
    gaps = [(a, b) for tag, a, b in spans if tag == "gap"]
    if any(totals[tag] != source[tag + "_seconds"] for tag in tags) or (
            not source.get("gaps_truncated") and "gaps" in source and
            gaps != [(instant(g["start"]), instant(g["end"])) for g in source["gaps"]]):
        raise ValueError("inconsistent coverage totals or gaps")

    def clock(point):
        point = point.astimezone(start.tzinfo)
        fmt = ("%m-%d " if start.date() != end.date() else "") + ("%H:%M:%S" if point.second else "%H:%M")
        return point.strftime(fmt)

    def label(a, b):
        return f"{clock(a)}–{clock(b)}（{duration((b - a).total_seconds())}）"

    track = "".join(f'<i class="{tag}" style="width:{100*(b-a).total_seconds()/seconds:.8f}%" '
                    f'title="{names[tag]} {label(a, b)}"></i>' for tag, a, b in spans)
    legend = "".join(f'<span><i class="{tag}"></i>{names[tag]} <b>{duration(totals[tag])}</b></span>'
                     for tag in ("single", "overlap", "gap"))
    missing = "空档 " + "、".join(label(a, b) for a, b in gaps) if gaps else "时段覆盖完整"
    ident = source.get("source_id") or source.get("file") or "批次记录"
    label = source.get("label")
    heading = f'{esc(label)} <small>{esc(ident)}</small>' if label and label != ident else esc(ident)
    return (f'<div class="batch-source"><div class="batch-name"><span>{heading}</span>'
            f'<strong>{missing}</strong></div><div class="time-track" role="img" aria-label="{missing}">{track}</div>'
            f'<div class="time-ticks"><span>{start.date()}　{clock(start)}</span><span>{clock(end)}　UTC{start.isoformat()[-6:]}</span></div>'
            f'<div class="time-legend">{legend}</div></div>')


def batch_coverage(run_dir):
    path = run_dir / "02_processed" / "batch_windows.json"
    data = load_json(path)
    if not isinstance(data, dict) or data.get("schema") != "batch-windows/1.0" or not data.get("sources"):
        return ""
    tracks = ""
    for source in data["sources"]:
        try:
            tracks += coverage_track(source)
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
            ident = source.get("source_id") if isinstance(source, dict) else ""
            tracks += f'<p>{esc(ident)} 批次时段与汇总未能核对，暂不绘制，请复核源记录。</p>'
    return ('<section class="coverage" aria-label="批次记录覆盖"><h2>批次记录覆盖</h2>'
            '<p>逐表核对时间范围。重叠时段只计一次，各表时长不相加。空档表示缺少批次记录，不能据此判断停机。</p>'
            + tracks + '<p class="sources">依据　02_processed/batch_windows.json</p></section>')


def build_how(m):
    parts = []
    names = {"surviving": "保留核查", "excluded": "已排除", "weakened": "证据减弱",
             "competing": "待区分", "determined": "已判定", "unknown": "待判别"}
    for h in m.get("hypotheses") or []:
        status = h.get("status") or "unknown"
        conf, ceiling = h.get("confidence"), h.get("confidence_ceiling")
        stats = h.get("stats") or {}
        stats_lines = "".join(f'<dt>{esc(k)}</dt><dd>{esc(display(v))}</dd>' for k, v in stats.items()) if isinstance(stats, dict) else ""
        detail = process_chain(h.get("physics_chain"))
        if stats_lines:
            detail += f'<dl class="metric-list">{stats_lines}</dl>'
        if h.get("falsification"):
            detail += f'<p><b>如何证伪</b> {esc(display(h["falsification"]))}</p>'
        if h.get("chain_quality"):
            detail += f'<code>{esc(h["chain_quality"])}</code>'
        label = "排除把握" if status == "excluded" else "置信度"
        parts.append(
            '<article class="evidence-article">'
            f'<div class="reason-row"><span class="reason-tag" data-status="{esc(status)}">{esc(names.get(status, status))}</span>'
            f'<b>{esc(h.get("id"))}</b>'
            + (f'<span>{label} {esc(conf)}{f"（上限 {esc(ceiling)}）" if ceiling is not None else ""}</span>' if conf is not None else "")
            + f'</div><h3>{esc(h.get("name"))}</h3>'
            + (f'<p>{esc(display(h.get("summary")))}</p>' if h.get("summary") else "")
            + (f'<p><b>判别依据</b> {esc(display(h["exclusion_reason"]))}</p>' if h.get("exclusion_reason") else "")
            + (f'<details><summary>核对机理与数据</summary>{detail}</details>' if detail else "") + '</article>')
    return "".join(parts) or '<div class="rpt-empty">本次无假设条目。</div>'


def build_evidence(m, run_dir, selfcheck):
    layers = m.get("evidence_layers") or {}
    layer_html = ""
    labels = {"statistical": "数据支持什么", "physics": "机理是否吻合", "exclusion": "为何排除其他原因"}
    for key, layer in layers.items():
        if not isinstance(layer, dict):
            continue
        available = layer.get("available")
        values = [display(layer.get(field)) for field in ("summary", "strongest_signal", "note", "spatial_consistency", "excluded_or_weakened")]
        text = [v for v in dict.fromkeys(values) if v]
        sources = layer.get("refs") or layer.get("sources") or layer.get("files") or []
        refs = "".join(f'<code>{esc(r)}</code> ' for r in (sources if isinstance(sources, list) else [sources]))
        detail = "".join(f'<p>{esc(v)}</p>' for v in text[1:]) + process_chain(layer.get("chain_steps"))
        label = layer.get("label") or labels.get(key, key)
        score = layer.get("score")
        if score is not None:
            detail += f'<p>证据评分 {esc(score)}</p>'
        if refs:
            detail += f'<div class="sources">{refs}</div>'
        layer_html += (f'<div class="{"evidence-layer" if available else "evidence-missing"}">'
                       f'<h3>{esc(label)} <small>{esc("有记录" if available else "缺失")}</small></h3>'
                       + (f'<p>{esc(text[0])}</p>' if text else "")
                       + (f'<details><summary>依据与来源</summary>{detail}</details>' if detail else "") + '</div>')
    charts_html = ""
    options_js = {}
    charts = m.get("charts") or []
    for i, ch in enumerate(charts, 1):
        cid = ch.get("id") or f"chart{i}"
        option = ch.get("echarts_option")
        try:
            option = resolve_option(option, run_dir) if option is not None else fallback_option(ch, run_dir)
        except ValueError:
            option = None
        if not chart_has_data(option) or cid in options_js:
            selfcheck["chart_initialized"] = (False, f"{cid} 无 echarts_option 且 data_source 无法解析")
            charts_html += (f'<div class="chart-panel"><div class="chart-panel-header"><span class="cp-num">图 {i}</span>'
                            f'<strong>{esc(ch.get("title"))}</strong></div>'
                            f'<div class="chart-reading"><span class="cr-label">数据</span><span class="cr-text">{esc(ch.get("data_source"))}（渲染器无法解析为图表，待补 echarts_option）</span></div></div>')
            continue
        options_js[cid] = option
        reading = ch.get("reading") or []
        if not isinstance(reading, list):
            reading = [display(reading)]
        r_html = ""
        for label, line in zip(["看到什么", "说明什么", "为什么重要"], reading):
            text = re.sub(r"^\s*" + label + r"\s*[:：]\s*", "", display(line))
            r_html += f'<span class="cr-label">{label}</span><span class="cr-text">{esc(text)}</span>'
        src = f'<p class="sources">来源　{esc(ch["data_source"])}</p>' if ch.get("data_source") else ""
        title = esc(ch.get("title") or cid)
        charts_html += (f'<div class="chart-panel"><div class="chart-panel-header"><span class="cp-num">图 {i}</span>'
                        f'<strong>{title}</strong></div>'
                        f'<div class="chart-canvas" id="{esc(cid)}" role="img" aria-label="{title}"></div>'
                        f'<div class="chart-reading">{r_html}</div>{src}</div>')
    actions_html = ""
    for a in m.get("actions") or []:
        item = a if isinstance(a, dict) else {"action": a}
        actions_html += ('<li>' + (f'<b>{esc(item["priority"])}</b> ' if item.get("priority") else "")
                         + esc(display(item.get("action") or item))
                         + (f'<p>{esc(display(item["expected"]))}</p>' if item.get("expected") else "") + '</li>')
    actions_html = f'<ol class="rpt-actions">{actions_html}</ol>' if actions_html else ""
    figures = {}
    for item in m.get("available_pngs") or []:
        entry = item if isinstance(item, dict) else {"path": item}
        path = str(entry.get("path") or "").replace("\\", "/")
        if not path.startswith("03_figures/") or not (run_dir / path).resolve().is_relative_to(run_dir):
            continue
        purpose = entry.get("purpose") or Path(path).stem
        layer = labels.get(entry.get("suggested_layer"), "补充图证")
        figures.setdefault(layer, []).append(f'<figure><button type="button" class="zoom-figure" aria-label="放大 · {esc(purpose)}">'
            f'<img loading="lazy" src="{esc(path)}" alt="{esc(purpose)}" '
            f'onerror="this.alt=\'原图不可用，请核对附件\'"></button><figcaption>{esc(purpose)}</figcaption></figure>')
    gallery = "".join(f'<details class="image-group"><summary>{esc(k)} · {len(items)} 张原图</summary>'
                      f'<div class="plots">{"".join(items)}</div></details>' for k, items in figures.items())
    if gallery:
        gallery = '<div data-manifest="available_pngs"><h3 class="rpt-h3">原始图证</h3>' + gallery + '</div>'
    return layer_html, charts_html, actions_html, options_js, gallery


def build_flow(m, template):
    flow = m.get("process_flow") or {}
    stages = flow.get("stages") or []
    def stage_color(value):
        return value if isinstance(value, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", value) else "#5a7d9a"

    cards = "".join(
        f'<div class="flow-stage" style="border-top:3px solid {stage_color(s.get("zone_color"))}">'
        f'<b>{esc(s.get("name"))}</b>'
        f'<div class="fs-equip">{esc(display(s.get("equipment") or s.get("equipment_range")))}</div>'
        f'<div class="fs-role">{esc(s.get("role"))}</div>'
        + (f'<details><summary>测点</summary><div class="fs-cols">{esc(display(s.get("columns")))}</div></details>' if s.get("columns") else "") + "</div>"
        for s in stages)
    if not flow.get("recoverable") or not stages:
        return cards, '<div class="rpt-empty">设备布局信息不足，仅展示已有工序信息。</div>'
    # Insert stage geometry into the single design-system scene, after its import map.
    module = template[template.index('<script type="importmap"'):template.rindex('</script>') + 9]
    start = module.index("/*", module.index("var grid="))
    end = module.index("function animate()", start)
    geometry = """
const STAGES=__STAGES__;
const spacing=3.6, offset=(STAGES.length-1)*spacing/2;
const radius=Math.max(7.5, (offset+2)*2.55/Math.max(camera.aspect,0.1));
scene.remove(grid);scene.remove(ground);
scene.fog=null;controls.maxDistance=radius*3;camera.far=radius*4;
camera.position.set(radius*.04,radius*.38,radius);camera.updateProjectionMatrix();controls.update();
STAGES.forEach((s,i)=>{
  const x=i*spacing-offset;
  const role=JSON.stringify([s.equipment,s.role,s.name]);
  const roll=/辊|滚筒|卷轴|roller|drum/i.test(role);
  const vessel=/罐|反应釜|tank|reactor/i.test(role);
  const tint=/^#[a-f0-9]{6}$/i.test(s.zone_color||"")?s.zone_color:'#5a7d9a';
  const platform=new THREE.Mesh(new THREE.BoxGeometry(2.78,.16,2.2),
    new THREE.MeshStandardMaterial({color:'#b7cdd8',roughness:.76}));
  platform.position.set(x,-.83,0);platform.receiveShadow=true;scene.add(platform);
  const mesh=new THREE.Mesh(roll || vessel ? new THREE.CylinderGeometry(.64,.64,roll ? 2.12:1.56,48) :
    new THREE.BoxGeometry(2.15,1.4,1.6),
    new THREE.MeshStandardMaterial({color:tint,metalness:.3,roughness:.5}));
  if(roll) mesh.rotation.z=Math.PI/2;
  const edges=new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),new THREE.LineBasicMaterial({color:0x416276,transparent:true,opacity:.55}));
  mesh.add(edges);mesh.castShadow=true;mesh.position.set(x,0,0);scene.add(mesh);
  if(roll){
    const axle=new THREE.Mesh(new THREE.CylinderGeometry(.2,.2,2.68,32),
      new THREE.MeshStandardMaterial({color:0x45677c,metalness:.55,roughness:.45}));
    mesh.add(axle);
  }
  const cv=document.createElement('canvas');cv.width=512;cv.height=128;
  const cx=cv.getContext('2d');cx.fillStyle='#20303c';cx.font='600 36px sans-serif';
  cx.textAlign='center';cx.fillText(String(s.name||''),256,76,500);
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(cv)}));
  sp.scale.set(3.5,0.88,1);sp.position.set(x,1.4,0);scene.add(sp);
  if(i+1<STAGES.length)scene.add(new THREE.ArrowHelper(new THREE.Vector3(1,0,0),
    new THREE.Vector3(x+1.25,0,0),1.1,0x006d70,.42,.32));
});
"""
    module = module[:start] + geometry + module[end:]
    module = module.replace("import * as THREE from 'three';", """
let THREE;
try { THREE=await import('three'); }
catch { try { THREE=await import('https://unpkg.com/three@0.160.0/build/three.module.js'); }
        catch { document.querySelectorAll('.loader-strip .dot.loading').forEach(el=>{
          if(['dotThree','dot3D','dotOrbit'].includes(el.id)){el.classList.replace('loading','fail');}
        });fallback3D(); } }
""").replace("ok(d3);\nimport(", "if(THREE){ok(d3);\nimport(").replace("\nfunction init(OrbitControls)", "\n}\nfunction init(OrbitControls)")
    module = module.replace("#ecebe6", "#f5f9fb").replace("#e0ded8", "#dce9ed")
    module = module.replace("function animate(){requestAnimationFrame(animate);controls.update();renderer.render(scene,camera);}", """
let visible=true;
const io=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;});
io.observe(el);
function animate(){requestAnimationFrame(animate);if(visible){controls.update();renderer.render(scene,camera);}}
""")
    return cards, '<div class="threejs-stage" id="threejsContainer"></div><div class="scene-caption">每个图形代表一道工序，按流程顺序排列。设备数量和尺寸以现场资料为准。拖动旋转，滚轮缩放。</div>' + module.replace("__STAGES__", json_script(stages))


def build_chart_loader(template, options):
    # Keep the template's multi-CDN fallback, replacing only the chart callback.
    start = template.index("<script>", template.index("</main>"))
    loader = template[start:template.index("</script>", start) + 9]
    callback = """
  const options=__OPTIONS__;
  let n=0;
  for(const [id, option] of Object.entries(options)){
    const dom=document.getElementById(id);
    if(!dom)continue;
    try{
      const chart=echarts.getInstanceByDom(dom)||echarts.init(dom);
      if(!option.color) option.color=['#1e3a54','#2d7d4f','#c2673a','#c4433b','#8a6d3b'];
      if(!option.textStyle) option.textStyle={fontFamily:'Microsoft YaHei, PingFang SC, sans-serif',color:'#37566a'};
      if(option.tooltip && !Array.isArray(option.tooltip)){
        option.tooltip.confine=true;
        option.tooltip.renderMode='richText';
      }
      if(option.legend && !Array.isArray(option.legend) && option.legend.show!==false){
        option.legend.type='scroll';option.legend.left=4;option.legend.right=4;
        option.legend.textStyle={...option.legend.textStyle,overflow:'truncate',width:Math.max(90,dom.clientWidth-146)};
      }
      if(option.xAxis && option.yAxis && ![option.grid,option.xAxis].some(Array.isArray)){
        const g=option.grid || (option.grid={});
        if(!option.title && !option.dataZoom){
          const axes=[].concat(option.yAxis);
          const series=[].concat(option.series);
          // An unused right-hand axis can falsely suggest a separate scale.
          if(axes.length===2 && series.length===2 && series.every(s=>s.yAxisIndex===undefined) &&
             axes.every((a,i)=>a.name && a.name===series[i].name))series[1].yAxisIndex=1;
          g.containLabel=true;g.left=10;g.right=18;
          g.top=option.legend && option.legend.show!==false ? 75 : 44;
          g.bottom=option.xAxis.name ? 55 : 24;
          if(option.xAxis.name){option.xAxis.nameLocation='middle';option.xAxis.nameGap=35;}
          axes.forEach((axis,i)=>{
            axis.nameTextStyle={...axis.nameTextStyle,align:i===0?'left':'right',
              width:Math.max(90,dom.clientWidth/axes.length-40),overflow:'truncate'};
          });
          option.xAxis.axisLabel={...option.xAxis.axisLabel,hideOverlap:true};
          if(dom.clientWidth<580 && option.xAxis.type==='category' && option.xAxis.data?.length<=8){
            Object.assign(option.xAxis.axisLabel,{rotate:38,interval:0,fontSize:10});
          }
          if(dom.clientWidth<580) for(const s of series){
            if(s.markLine) s.markLine.label={...s.markLine.label,width:Math.max(100,dom.clientWidth-90),overflow:'truncate',fontSize:10};
            if(s.label?.show) s.label.fontSize=10;
          }
        }
      }
      option.animation=false;
      chart.setOption(option);
      const models=chart.getModel().getSeries();
      if(!models.length || models.some(s=>!s.getData().count()))throw Error('No chart points');
      n++;
      window.addEventListener('resize',()=>chart.resize());
    }catch{dom.textContent='交互图不可用，请参看原图和图解。';}
  }
  m('dotChart',n>0 && n===Object.keys(options).length);
  if(n!==Object.keys(options).length)document.getElementById('chartFallback').hidden=false;
}
"""
    loader = loader[:loader.index("  /*", loader.index("function renderCharts"))] + callback + loader[loader.index("tryLoad(0);"):]
    loader = loader.replace("m('dotEcharts',false);", "document.getElementById('chartFallback').hidden=false;m('dotEcharts',false);")
    return loader.replace("__OPTIONS__", json_script(options))


def build_chapters(m, run_dir):
    """Use this run's signed-off fragments, never embed a whole standalone page."""
    adv = m.get("advisory") or {}
    adir = run_dir / "advisory"
    data = load_json(adir / "advisory_actions.json")
    fragment = adir / "chapter.html"
    adv_status = (load_json(adir / "step_status.json") or {}).get("status")
    has_adv = adv_status == "used" if adv_status else adv.get("available", bool(data) or fragment.exists())
    valid = adv.get("available", has_adv) == has_adv
    if has_adv and fragment.exists():
        advisory = section("05", "advisory", "改善建议", fragment.read_text(encoding="utf-8"))
    elif has_adv and data:
        sys.path.insert(0, str(HERE.parents[1] / "industrial-improvement-advisor" / "scripts"))
        from imacore.render import render_section
        advisory = render_section({**data, "_charts": load_json(adir / "charts.json") or {}},
                                  include_style=False, anchor="advisory", number="05")
    else:
        valid = valid and not has_adv
        advisory = section("05", "advisory", "改善建议", f'<p>本次暂无可展示的改善建议（{esc(adv_status or adv.get("status") or "未生成")}）。</p>')
    cr = m.get("case_recall") or {}
    cdir = run_dir / "case_recall"
    chapter = cdir / "chapter.html"
    status = (load_json(cdir / "step_status.json") or {}).get("status") or cr.get("status")
    has_recall = status == "completed" if status else cr.get("available", False)
    valid = valid and cr.get("available", has_recall) == has_recall
    if has_recall and chapter.exists():
        recall = chapter.read_text(encoding="utf-8")
        # The Reporter already authored the comparison after the verbatim chapter.
        comparison = ""
        report = run_dir / "report.md"
        md = cdir / "chapter.md"
        if report.exists() and md.exists():
            marker = md.read_text(encoding="utf-8").strip()
            if marker:
                following = report.read_text(encoding="utf-8").partition(marker)[2].strip()
                comparison = re.split(r"(?m)^#{1,2}\s+", following, maxsplit=1)[0].strip()
        if comparison:
            recall += f'<p class="rpt-content">{esc(comparison)}</p>'
        valid = valid and bool(comparison)
    else:
        valid = valid and not has_recall
        note = {"empty": "没有可比较的历史案例", "skipped": "本次未启用历史回溯", "failed": "本次历史回溯未成功"}.get(status, "未获得历史回溯结果")
        recall = section("06", "case-recall", "历史案例对照", f"<p>{note}。</p>")
    return f'<div data-manifest="advisory">{advisory}</div><div data-manifest="case_recall">{recall}</div>', valid


def build_page(run_dir: Path, out_path: Path):
    load_json.cache_clear()
    manifest = load_json(run_dir / "render_manifest.json")
    if manifest is None:
        print("render_page: render_manifest.json missing/unreadable", file=sys.stderr)
        return 3
    if not TEMPLATE.exists() or not STYLE.exists():
        print(f"render_page: design-system template missing: {TEMPLATE}", file=sys.stderr)
        return 3
    template = TEMPLATE.read_text(encoding="utf-8")
    head_end = template.find("</head>")
    head = template[:head_end]
    body_open = template[template.find("<body"):template.find(">", template.find("<body")) + 1]
    ls0 = template.find('<div class="loader-strip"')
    ls_end = template.find("</div>", template.find("dot3D")) + len("</div>")
    loader = template[ls0:ls_end]
    head = re.sub(r'<link rel="stylesheet"[^>]+>', lambda _: '<style>' + STYLE.read_text(encoding='utf-8') + '</style>', head)
    head = re.sub(r"<title>.*?</title>", lambda _: f"<title>{esc(manifest.get('scene') or '诊断报告')}</title>", head, flags=re.S)

    head += '<style>' + (TEMPLATE.parent / "report-reading.css").read_text(encoding="utf-8") + '</style>\n'
    selfcheck = {k: None for k in SELFCHECK_ITEMS}
    gov = manifest.get("data_governance") or {}
    gov_rows = "".join(f'<tr><td>{esc(k)}</td><td>{esc(display(v))}</td></tr>' for k, v in gov.items())
    limitations = manifest.get("limitations") or []
    if isinstance(limitations, str):
        limitations = [limitations]
    lims = "".join(f'<li>{esc(l if isinstance(l, str) else json.dumps(l, ensure_ascii=False))}</li>' for l in limitations)
    layers_html, charts_html, actions_html, options_js, gallery = build_evidence(manifest, run_dir, selfcheck)
    flow_cards, flow_three = build_flow(manifest, template)
    if not (manifest.get("process_flow") or {}).get("recoverable") or not flow_cards:
        loader = re.sub(r'class="dot loading" id="dot(Three|Orbit|3D)"', r'class="dot" title="未启用" id="dot\1"', loader)
    chapters, chapters_ok = build_chapters(manifest, run_dir)
    rail_links = ('<a href="#hero" class="is-on" aria-current="location"><b>00</b>诊断结论</a>'
                  '<a href="#where"><b>01</b>工艺位置</a><a href="#how"><b>02</b>原因对照</a>'
                  '<a href="#evidence"><b>03</b>证据与图表</a><a href="#governance"><b>04</b>数据与局限</a>'
                  '<a href="#advisory"><b>05</b>改善建议</a><a href="#case-recall"><b>↺</b>历史案例</a>')
    scope = manifest.get("scope") or {}
    labels = {"line": "产线", "defect": "核查对象", "window": "分析时段", "product": "产品",
              "sample_size": "样本量", "batch_coverage": "批次覆盖", "anomaly_stage": "异常位置"}
    flow = manifest.get("process_flow") or {}
    where_body = (f'<dl class="metric-list hero-meta">'
                  + "".join(f'<dt>{esc(labels.get(k, k))}</dt><dd>{esc(display(v))}</dd>'
                            for k, v in scope.items() if v not in (None, ""))
                  + '</dl><h3 class="rpt-h3">工艺路线</h3>'
                  + f'<div class="flow-grid" data-manifest="process_flow">{flow_cards}</div>' + flow_three
                  + (f'<p>{esc(flow["anomaly_note"])}</p>' if flow.get("anomaly_note") else ""))
    how_body = f'<div data-manifest="hypotheses">{build_how(manifest)}</div>'
    evidence_body = (f'<div class="evidence-layers" data-manifest="evidence_layers">{layers_html}</div>'
                     + (f'<div id="charts" data-manifest="charts">{charts_html}</div>' if charts_html else '')
                     + (f'<h3 id="checks" class="rpt-h3">现场核查清单</h3><div data-manifest="actions">{actions_html}</div>' if actions_html else '')
                     + gallery)
    gov_body = (f'<table class="rpt-table" data-manifest="data_governance">{gov_rows}</table>'
                + (f'<h3 class="rpt-h3">判断边界</h3><ul class="rpt-lims" data-manifest="limitations">{lims}</ul>' if lims else ''))
    meta = manifest.get("_meta") or {}
    footer = (f'<footer class="rpt-footer" data-manifest="fallbacks_triggered">作业 {esc(manifest.get("run_id"))}'
              + (f' · 审核 {esc(meta.get("audit"))}' if meta.get("audit") else "")
              + f' · 降级项 {esc(display(manifest.get("fallbacks_triggered")) or "无")}</footer>')

    body = (head + "</head>\n" + body_open + "\n" + loader + f"\n<!-- {RENDERER_MARK} -->\n"
            + '<a class="skip-link" href="#hero">跳至诊断结论</a>'
            + '<p id="chartFallback" role="status" hidden>交互图未完全加载，请查看图解及原始图证。</p>'
            + '<div class="rpt-page"><aside class="rpt-rail"><div class="rpt-brand">'
              '<svg width="40" height="38" viewBox="0 0 40 38" fill="none" aria-hidden="true">'
              '<path d="M2 8h36M2 30h36" stroke="currentColor" stroke-width="3"/>'
              '<path d="M1 20h9l5-8 7 14 5-9 3 3h9" stroke="var(--teal)" stroke-width="3"/></svg>'
              '<div>IDD<span>深度诊断</span></div></div>'
            + f'<nav class="rpt-nav" aria-label="报告目录">{rail_links}</nav>'
            + '<div class="tools"><button type="button" id="toggleDetails" aria-expanded="false">展开全部</button>'
              '<button type="button" id="print">打印报告</button></div>'
            + f'<div class="rpt-rail-foot">本次诊断记录<br><code>{esc(manifest.get("run_id"))}</code></div></aside>'
            + '<main class="rpt-main">' + build_masthead(manifest, run_dir) + batch_coverage(run_dir)
            + section("01", "where", "分析覆盖了哪些工序？", where_body)
            + section("02", "how", "哪些原因值得追查？", how_body)
            + section("03", "evidence", "判断依据是什么？", evidence_body)
            + section("04", "governance", "数据能说明什么？", gov_body)
            + chapters + footer + '</main></div>'
            + '<dialog id="figureViewer" aria-label="原图"><form method="dialog"><button>关闭</button></form>'
              '<img alt=""><p></p></dialog>'
            + '<script>' + (TEMPLATE.parent / "report-reading.js").read_text(encoding="utf-8") + '</script>'
            + build_chart_loader(template, options_js)
            + "\n</body>\n</html>\n")


    out_path.write_text(body, encoding="utf-8")
    # ── selfcheck（脚本计算，9 项如实） ──
    size = out_path.stat().st_size
    checks = []
    ok = lambda name, passed, evidence: checks.append({"name": name, "status": "PASS" if passed else "FAIL", "evidence": evidence[:400]})
    scripts = re.findall(r'<script([^>]*)>(.*?)</script>', body, flags=re.S)
    executable = [code for attrs, code in scripts if "importmap" not in attrs and "src=" not in attrs]
    # One syntax-only subprocess. No module execution, network calls or temporary files.
    syntax = subprocess.run(["node", "--input-type=module", "--check"], input="\n".join(executable),
                            capture_output=True, text=True, encoding="utf-8", timeout=20)
    ok("html_opens", size >= 5120 and body.count("<!DOCTYPE html>") == 1 and syntax.returncode == 0,
       f"单文件 {size} B，{len(executable)} 段内联脚本 node --check 退出码 {syntax.returncode}")
    ok("cdn_multi_source", body.count("echarts@5/dist/echarts.min.js") == 2 and body.count('class="ls-dot"') == 5,
       "静态检查 ECharts 双源加载与五项指示灯，网络可用性需浏览器确认")
    n_opts = len(options_js)
    n_charts = len(manifest.get("charts") or [])
    selfcheck["chart_initialized"] = (n_opts == n_charts and n_charts > 0,
                                      f"{n_opts}/{n_charts} 个图表带 echarts_option")
    ok("chart_initialized", selfcheck["chart_initialized"][0], selfcheck["chart_initialized"][1])
    recoverable = bool((manifest.get("process_flow") or {}).get("recoverable"))
    selfcheck["three_initialized"] = ((not recoverable) or (0 < body.find('type="importmap"') < body.find('type="module"') and body.count("new THREE.WebGLRenderer") == 1 and "STAGES=" in body),
                                      "3D 场景脚本与容器就位" if recoverable else "不可复原→如实占位")
    ok("three_initialized", selfcheck["three_initialized"][0], selfcheck["three_initialized"][1])
    pngs = [p.get("path") if isinstance(p, dict) else p for p in (manifest.get("available_pngs") or [])]
    pngs = [p for p in pngs if p]
    missing_png = [p for p in pngs if not (run_dir / p).is_file()
                   or f'src="{esc(p.replace(chr(92), "/"))}"' not in body]
    ok("local_images_resolve", not missing_png, f"{len(pngs)-len(missing_png)}/{len(pngs)} PNG 路径存在" + (f"，缺失 {missing_png[:3]}" if missing_png else ""))
    layers = manifest.get("evidence_layers") or {}
    avail = [k for k, v in layers.items() if isinstance(v, dict) and v.get("available")]
    selfcheck["evidence_chain_three_layers"] = (len(avail) >= 1, f"证据层可用 {avail or '无'}（缺失层以 evidence-missing 如实展示）")
    ok("evidence_chain_three_layers", selfcheck["evidence_chain_three_layers"][0], selfcheck["evidence_chain_three_layers"][1])
    c = manifest.get("conclusion") or {}
    ok("comprehension_path", bool(c.get("primary_finding") or c.get("statement") or c.get("summary")) and "hero-plain" in body,
       "首屏结论及白话说明")
    counts_ok = (body.count('class="evidence-article"') == len(manifest.get("hypotheses") or [])
                 and body.count('class="chart-canvas"') == n_charts
                 and body.count('class="evidence-layer"') == len(avail))
    marks = set(re.findall(r'data-manifest="([^"]+)"', body))
    top_keys = {k for k, value in manifest.items() if value and k not in ("_meta", "generated_at", "generated_from", "run_id", "scene")}
    missing = sorted(top_keys - marks)
    ok("manifest_alignment", not missing and counts_ok and chapters_ok,
       f"缺少页面字段 {missing}，假设/图表/证据层数量符合 {counts_ok}，改善和回溯章节完整 {chapters_ok}")
    ok("runtime_readiness_degradation", 'id="dotChart"' in body and 'class="dot loading"' in body,
       "loader-strip 逐字携带；图表/3D 失败路径有如实 fail 态，无静默失败")
    sc = {"generated_at": datetime.now(timezone.utc).isoformat(),
          "run_id": manifest.get("run_id"), "output_html": out_path.name,
          "checks": checks, "summary": {"pass": sum(1 for c in checks if c["status"] == "PASS"), "total": len(checks)},
          "notes": [RENDERER_MARK, "静态检查仅确认资源与脚本，浏览器运行情况由独立审查核实。"]}
    (run_dir / "html_selfcheck.json").write_text(json.dumps(sc, ensure_ascii=False, indent=2), encoding="utf-8")
    failed = [c["name"] for c in checks if c["status"] != "PASS"]
    print(f"[render_page] {out_path.name} {size}B selfcheck {sc['summary']['pass']}/{len(checks)}"
          + (f" FAIL={failed}" if failed else ""))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--out", default="diagnostic-report.html")
    args = ap.parse_args()
    run_dir = Path(args.run_dir).resolve()
    if not run_dir.exists():
        print(f"render_page: run dir not found: {run_dir}", file=sys.stderr)
        return 3
    return build_page(run_dir, run_dir / args.out)


if __name__ == "__main__":
    sys.exit(main())
