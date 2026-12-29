# -*- coding: utf-8 -*-
"""Build the self-contained HTML quick-screen report from sentinel outputs.

Deterministic (zero LLM, zero network): reads `<run-dir>/sentinel/alert.json`
(sentinel-alert/1.0) plus the screened CSV, TSV or Parquet window, and writes
`<run-dir>/sentinel/quick_screen_report.html` — a self-contained Chinese
page (inline SVG sparklines, no external JS/CDN) so the report is viewable
in the web console and offline.

Usage:
  python build_screen_report.py --run-dir <dir> [--out <file>] [--data <window.csv>]

Exit codes: 0 ok | 1 report written with alerts | 2 not renderable
(no alert.json / no data file) | 3 input error.
"""
from __future__ import annotations

import argparse
import html
import json
import math
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from sentinelcore import _io

MAX_SPARK_POINTS = 1024
TABLE_SUFFIXES = (".csv", ".tsv", ".tab", ".parquet", ".pq")
SEVERITY_ORDER = {"critical": 0, "high": 1, "warn": 2, "info": 3}


def _repo_root() -> Path:
    p = Path(__file__).resolve().parent
    while p != p.parent and not (p / ".git").exists():
        p = p.parent
    return p


def _contained(path: Path) -> Path:
    if ".." in path.parts:
        raise ValueError(f"path must not contain '..': {path}")
    resolved = path.resolve()
    root = _repo_root()
    if root not in resolved.parents:
        raise ValueError(f"path outside repo: {resolved}")
    return resolved


def _load_alert(run_dir: Path) -> dict:
    for cand in (run_dir / "sentinel" / "alert.json", run_dir / "alert.json"):
        if cand.is_file():
            with open(cand, encoding="utf-8") as f:
                return json.load(f)
    raise FileNotFoundError("sentinel alert.json not found under run dir")


def _find_window_table(run_dir: Path, alert: dict, explicit: str | None) -> Path | None:
    if explicit:
        p = _contained(run_dir / explicit)
        return p if p.is_file() else None
    source = alert.get("source") or {}
    for key in ("data_path", "data", "path", "window"):
        v = source.get(key) if isinstance(source, dict) else None
        if isinstance(v, str) and v:
            p = (run_dir / v).resolve()
            if p.is_relative_to(run_dir) and p.is_file() and p.suffix.lower() in TABLE_SUFFIXES:
                return p
    # Last resort for archived runs whose original absolute path has changed.
    inp = run_dir / "00_input"
    if inp.is_dir():
        for f in sorted(inp.iterdir()):
            if (f.suffix.lower() in TABLE_SUFFIXES and f.is_file()
                    and f.resolve().is_relative_to(run_dir)):
                return f
    return None


def _read_series(table: Path | None, source: dict, marks: dict) -> dict:
    """Use the watch parser's group keys, numeric values and local row indices."""
    if not table or not marks:
        return {}
    group_col, time_col = source.get("group_col"), source.get("time_col")
    # e.g. CSV batch 001 becomes "1" while Parquet string 001 stays "001".
    groups = _io.split_groups(_io.load_table(table), group_col)
    series = {}
    for key, indices in marks.items():
        group, param = key
        frame = groups.get(group if group_col else _io.GROUP_ALL)
        if frame is None or frame.empty or param not in frame:
            continue
        values = _io.to_arrays(frame, [param])[param]
        times = frame[time_col].array if time_col in frame else None
        n = len(frame)
        keep = set(range(0, n, math.ceil(n / MAX_SPARK_POINTS)))
        keep.add(n - 1)
        keep.update(i for i in indices if 0 <= i < n)
        series[key] = [
            (i, float(values[i]) if math.isfinite(values[i]) else None,
             str(times[i]) if times is not None else None)
            for i in sorted(keep)
        ]
    return series


def _sparkline(points, marked: set[int]) -> str:
    valid = [v for _, v, _ in points if v is not None]
    if len(valid) < 2:
        return ""
    lo, hi = min(valid), max(valid)
    end = points[-1][0]
    line, dots = [], []
    move = True
    for index, value, _ in points:
        if value is None:
            move = True
            continue
        x = round(index * 600 / end, 2)
        y = round(110 - (value - lo) * 100 / (hi - lo), 2) if hi > lo else 60
        line.append(f"{'M' if move else 'L'}{x},{y}")
        move = False
        if index in marked:
            dots.append(f'<circle cx="{x}" cy="{y}" r="4" data-index="{index}"/>')
    payload = _esc(json.dumps(points, ensure_ascii=False, separators=(",", ":")))
    sample = f"抽样 {len(points)} / {end + 1} 行" if end + 1 > len(points) else f"{len(points)} 行"
    return f"""<div class="bounds"><span>图示范围 {lo:.6g} ～ {hi:.6g}</span><span>{sample}</span></div>
<svg viewBox="0 0 600 120" preserveAspectRatio="none" role="img" tabindex="0"
  aria-label="参数趋势，左右键读数，回车锁定" data-points="{payload}">
  <path d="{''.join(line)}" vector-effect="non-scaling-stroke"/>{''.join(dots)}
  <line y1="0" y2="120" stroke="#286ead" visibility="hidden"/></svg>
<div class="readout"><output>行 0 ～ {end}</output><button type="button" hidden>放大</button></div>"""


def _esc(v) -> str:
    return html.escape("—" if v is None else str(v))


def _period(source: dict) -> str:
    """Compact the common UTC display without guessing the plant timezone."""
    start, end = source.get("window_start"), source.get("window_end")
    if not start and not end:
        return "未声明时间范围"
    if all(isinstance(s, str) and s.endswith("Z") for s in (start, end)):
        start, end = (s[:-1].removesuffix(".000").replace("T", " ") for s in (start, end))
        if len(end) > 11 and start[:11] == end[:11]:
            end = end[11:]
        return f"{_esc(start)} ～ {_esc(end)} UTC"
    return f"{_esc(start)} 至 {_esc(end)}"


def _ontology_section(ont) -> str:
    """'本体理解' section from the alert's optional top-level ontology block.

    Absent block -> empty string (backward compatible). Zero-JS: a plain unit
    table plus honest window-source / rag_used lines; columns missing from the
    units map read as 单位未声明 (declared-window alerts are capped at warn).
    """
    if not isinstance(ont, dict) or not ont:
        return ""
    units = ont.get("units") or {}
    roles = ont.get("roles") or {}
    unit_rows = "".join(
        f"<tr><td>{_esc(col)}</td><td>{_esc(roles.get(col, '—'))}</td>"
        f"<td class='num'>{_esc(unit)}</td></tr>"
        for col, unit in sorted(units.items()))
    unit_table = (
        "<table><thead><tr><th>列</th><th>角色</th><th>单位（本体声明）</th></tr></thead>"
        f"<tbody>{unit_rows}</tbody></table>"
        "<p class='meta'>未列出的列 = 单位未声明（unit undeclared）。</p>"
        if unit_rows else
        "<p class='ok'>本体未声明任何单位——所有列一律视为“单位未声明”。</p>")
    try:
        n_windows = int(ont.get("declared_window_count") or 0)
    except (TypeError, ValueError):
        n_windows = 0
    window_line = (
        f"本体声明窗口 {n_windows} 个（window_source=ontology_declared，"
        "未经 DOE 验证；越界/触界告警一律封顶 warn）。"
        if n_windows else
        "本体未声明操作窗口（C2 仅在基线含窗口时启用）。")
    rag_used = bool(ont.get("rag_used"))
    rag_line = (f"rag_used={str(rag_used).lower()}（如实标注；确定性制备路径为 false，"
                "本数值取自本体 provenance）。")
    return (
        "<h2>本体理解</h2>"
        f"<p class='meta'>场景：{_esc(ont.get('scene') or '—')} · "
        f"来源：{_esc(ont.get('source_path') or '—')}</p>"
        f"{unit_table}"
        f"<p>{_esc(window_line)}</p>"
        f"<p>{_esc(rag_line)}</p>")


def _case_chapter(run_dir: Path) -> str:
    """Prior-case chapter for this run, or the honest line when there is none.

    sentinel.py runs industrial-case-recall after writing alert.json and embeds
    the Markdown chapter in watch_report.md; this page embeds the same
    chapter's HTML fragment verbatim, so both reports carry one history.
    """
    base = run_dir.parent if run_dir.name == "sentinel" else run_dir
    recall_dir = base / "case_recall"
    try:
        status = json.loads((recall_dir / "step_status.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    if status.get("status") == "completed":
        chapter = recall_dir / "chapter.html"
        if chapter.is_file():
            text = chapter.read_text(encoding="utf-8")
            if 'id="case-recall"' in text:
                return text
        return "<p class='meta'>历史案例对照：回溯步骤未产出章节（case_recall 缺失）。</p>"
    state = status.get("status")
    if state == "skipped":
        return "<p class='meta'>历史案例对照：按设置（00_input/case_recall_opt_out）本次未做。</p>"
    if state == "empty":
        return "<p class='meta'>历史案例对照：本次尚无可识别的分析结果与历史案例，未做对照。</p>"
    return "<p class='meta'>历史案例对照：回溯步骤未完成，本报告不含历史案例章节。</p>"


STYLE = """
*{box-sizing:border-box} [hidden]{display:none!important}
body{margin:0;background:#f1f5f7;color:#1b3446;font:15px/1.65 "Microsoft YaHei",system-ui,sans-serif;
font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.wrap{max-width:1220px;padding:0 clamp(14px,3vw,38px);margin:auto}
header{background:#112f42;color:#fff;border-bottom:4px solid #1a978d;padding:22px 0}
nav,.tools,.readout,.bounds{display:flex;align-items:center;flex-wrap:wrap;gap:8px 18px}
nav b{margin-right:auto;letter-spacing:1px} a{color:#b4eee9;text-underline-offset:5px}
h1{font-size:clamp(22px,3vw,34px);margin:30px 0 4px;line-height:1.4}
.period{color:#c7d9e2;font-size:14px}
.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-top:26px}
.cards div{border-left:2px solid #477185;padding-left:14px;font-size:14px;color:#bdd4de}
.cards b{display:block;font-size:clamp(20px,3vw,29px);line-height:1.35;color:white}
.cards div:nth-child(3) b{color:#ffcc96}
.tools{position:sticky;top:0;z-index:2;background:white;border-bottom:1px solid #ccdbe3;
padding:14px 12px;font-size:14px;box-shadow:0 6px 12px #0d32420a}
select,button{color:#16485a;background:#fff;border:1px solid #bacdd6;border-radius:6px;padding:7px 10px;
font:inherit;max-width:100%} select{margin-left:8px} button,summary{cursor:pointer}
button:hover{background:#e7f2f4} summary,.tools output{color:#08665f;font-weight:bold}
:focus-visible{outline:3px solid #1584ba;outline-offset:2px}
section{margin-top:28px;scroll-margin-top:100px}
h2{font-size:21px;margin:18px 0 6px} h3{margin:0;font-size:16px}
.meta,.hint,.bounds,small,footer{font-size:13px;color:#526879}
p{margin:4px 0 10px} .caution{border-left:3px solid #d38322;background:#fff4df;padding:10px;margin-top:14px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:14px}
article{min-width:0;background:white;border:1px solid #d6e2e9;padding:16px;border-radius:10px}
small{font-weight:400} td small{display:block}
.readout,.bounds{justify-content:space-between;font-size:13px;gap:6px;margin-top:8px}
.readout output{flex:1;min-width:0;font-family:Consolas,monospace;color:#0c635e}
svg{width:100%;display:block;height:128px;cursor:crosshair;margin:8px 0;overflow:visible;
background:repeating-linear-gradient(#fff,#fff 31px,#e8eff2 31px,#e8eff2 32px)}
svg path{fill:none;stroke:#087872;stroke-width:1.8} svg circle{fill:#d44039}
.scroll,.hcase{overflow:auto} .scroll{max-height:68vh;min-height:60px}
table{width:100%;font-size:14px;border-collapse:collapse;background:white}
th,td{text-align:left;padding:10px;border-bottom:1px solid #dce5eb;vertical-align:top}
th{background:#e1ebef;white-space:nowrap;position:sticky;top:0}
#alert-table{min-width:960px} #alert-table td:last-child{width:36%}
tbody tr:hover{background:#f0f8f8} .num{text-align:right}
.badge{padding:2px 8px;border-radius:6px;background:#e3f3ec;color:#135c4c;font-weight:600}
.high,.critical{background:#ffe5e0;color:#942921} .warn{background:#fff1da;color:#855016}
footer{border-top:1px solid #c6d4db;padding:16px 0;margin-top:32px}
@media(max-width:760px){
.cards{grid-template-columns:repeat(3,1fr);gap:14px 8px}.cards div{padding-left:7px;font-size:13px}
nav b{width:100%}.grid{grid-template-columns:1fr}.tools{position:static;gap:8px}
.tools label{flex:1;min-width:130px}.tools select{display:block;width:100%;margin:4px 0 0}
section{scroll-margin-top:8px}#sources table{display:block;overflow:auto}
article{padding:12px} .readout button{min-height:42px}}
@media print{
.tools,.hint,button,nav a{display:none}.scroll,.hcase{max-height:none;overflow:visible}
#alert-table{min-width:0}table{font-size:10px}th,td{padding:4px}
article,tr{break-inside:avoid}header,.cards div,.cards b,.cards div:nth-child(3) b,.period{color:#123;background:white}}
"""


INTERACTION = """
(() => {
  const select = selector => document.querySelector(selector);
  const rows = [...document.querySelectorAll('#alert-table tbody tr')];
  const panels = [...document.querySelectorAll('.grid article')];
  if (!rows.length) return;

  const severity = select('#severity'), parameter = select('#parameter');
  function filter() {
    const keys = new Map();
    for (const row of rows) {
      row.hidden = Boolean((severity.value && severity.value !== row.dataset.severity)
        || (parameter.value && parameter.value !== row.dataset.param));
      if (row.hidden) continue;
      if (!keys.has(row.dataset.key)) keys.set(row.dataset.key, new Set());
      keys.get(row.dataset.key).add(row.cells[3].textContent);
    }
    for (const panel of panels) {
      const indices = keys.get(panel.dataset.key);
      panel.hidden = !indices;
      panel.querySelectorAll('circle').forEach(dot => {
        dot.style.display = indices?.has(dot.dataset.index) ? '' : 'none';
      });
    }
    if (panels.length) select('#no-curves').hidden = panels.some(panel => !panel.hidden);
    select('#matches').textContent = '匹配 ' + rows.filter(r => !r.hidden).length + ' / ' + rows.length + ' 条';
  }
  severity.onchange = parameter.onchange = filter;
  select('#reset').onclick = () => {
    severity.value = parameter.value = '';
    for (const panel of panels) panel.dispatchEvent(new Event('restore'));
    filter();
  };
  select('.tools').hidden = false;
  if (panels.length) select('.hint').hidden = false;

  for (const panel of panels) {
    const svg = panel.querySelector('svg'), cursor = svg.querySelector('line');
    const output = panel.querySelector('output'), button = panel.querySelector('button');
    const points = JSON.parse(svg.dataset.points);
    const last = points[points.length - 1][0];
    let current = Math.floor(points.length / 2), pinned = false, zoom = 1, start = 0;
    const x = i => 600 * points[i][0] / last;
    function show(i) {
      current = Math.max(0, Math.min(points.length - 1, i));
      const [index, value, time] = points[current];
      cursor.setAttribute('x1', x(current));
      cursor.setAttribute('x2', x(current));
      cursor.setAttribute('visibility', 'visible');
      output.textContent = (pinned ? '锁定 · ' : '') + '行 ' + index + (time ? ' · ' + time : '')
        + ' · ' + (value === null ? '缺失' : value);
    }
    function point(event) {
      const rect = svg.getBoundingClientRect();
      const target = start + (event.clientX - rect.left) / rect.width * 600 / zoom;
      let lo = 0, hi = points.length - 1;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (x(mid) < target) lo = mid;
        else hi = mid;
      }
      show(target - x(lo) <= x(hi) - target ? lo : hi);
    }
    function scale(factor) {
      zoom = factor;
      const width = 600 / zoom;
      start = Math.max(0, Math.min(600 - width, x(current) - width / 2));
      svg.setAttribute('viewBox', [start, 0, width, 120].join(' '));
      svg.style.overflow = zoom === 1 ? 'visible' : 'hidden';
      svg.querySelectorAll('circle').forEach(dot => {
        const cx = dot.getAttribute('cx');
        dot.setAttribute('transform', 'translate(' + cx + ' 0) scale(' + 1/zoom + ' 1) translate(-' + cx + ' 0)');
      });
      button.textContent = zoom === 1 ? '放大' : '复原';
      show(current);
    }
    function restore() {
      pinned = false;
      scale(1);
      cursor.setAttribute('visibility', 'hidden');
      output.textContent = '行 0 ～ ' + last;
    }
    panel.addEventListener('restore', restore);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') return restore();
      if (event.target !== svg) return;
      if (event.key === 'Enter') pinned = !pinned;
      else if (event.key === 'ArrowLeft') show(current - 1);
      else if (event.key === 'ArrowRight') show(current + 1);
      else return;
      event.preventDefault();
      if (x(current) < start || x(current) > start + 600 / zoom) scale(zoom);
      show(current);
    });
    svg.onpointermove = event => { if (!pinned) point(event); };
    svg.onclick = event => { pinned = !pinned; point(event); };
    button.hidden = false;
    button.onclick = () => scale(zoom === 1 ? 4 : 1);
  }
})();
"""


def build_html(alert: dict, series: dict, bad_by_param: dict, generated_at: str,
               case_html: str = "", data_note: str = "") -> str:
    status = alert.get("status", "ok")
    alerts = sorted(alert.get("alerts", []),
                    key=lambda a: SEVERITY_ORDER.get(a.get("severity", "info"), 9))
    checks = alert.get("checks_summary", {})
    spc = checks.get("spc", {})
    source = alert.get("source") or {}
    baseline = alert.get("baseline") or {}
    units = (alert.get("ontology") or {}).get("units") or {}
    rows_html, spark_html = [], []
    params = set()
    counts = Counter()
    keys = {}
    for a in alerts:
        param = a.get("parameter") or a.get("indicator")
        if param:
            params.add(param)
        group = a.get("group") if source.get("group_col") else None
        key = group, param
        ref = keys.setdefault(key, len(keys))
        sev = a.get("severity", "info")
        counts[sev] += 1
        obs = a.get("observed") or {}
        thr = a.get("threshold") or {}
        bound = thr.get("bound")
        if "lsl" in thr or "usl" in thr:
            bound = f"{_esc(thr.get('lsl'))} ～ {_esc(thr.get('usl'))}"
        else:
            bound = _esc(bound)
        label = _esc(param) if param else "全窗"
        if group is not None:
            label += f"<small>{_esc(group)}</small>"
        note = (f"<details><summary>分析注记</summary>{_esc(a['interpretation'])}</details>"
                if a.get("interpretation") else "")
        rows_html.append(
            f'<tr data-key="{ref}" data-param="{_esc(param or "")}" data-severity="{_esc(sev)}">'
            f'<td><span class="badge {_esc(sev)}">{_esc(sev)}</span></td>'
            f"<td>{label}</td><td>{_esc(a.get('rule_name'))}</td>"
            f"<td class='num'>{_esc(obs.get('index'))}</td>"
            f"<td class='num'>{_esc(obs.get('value'))}</td>"
            f"<td class='num'>{bound}</td>"
            f"<td>{_esc(a.get('suggested_check'))}{note}</td></tr>")
    alerts_table = (
        "<div class='scroll' tabindex='0'><table id='alert-table'><thead><tr>"
        "<th>级别</th><th>参数 / 指标</th><th>判异规则</th>"
        "<th>行号</th><th>观测值</th><th>规则阈值 / 窗口</th><th>建议核查</th></tr>"
        "</thead><tbody>" + "".join(rows_html) + "</tbody></table></div>"
        if rows_html else "<p class='ok'>无告警。</p>")

    for key, ref in keys.items():
        group, param = key
        spark = _sparkline(series.get(key, ()), bad_by_param.get(key, set()))
        if spark:
            name = f"{group} · {param}" if group is not None else param
            unit = units.get(param) or "单位未声明"
            spark_html.append(f'<article data-key="{ref}"><h3>{_esc(name)} '
                              f'<small>{_esc(unit)}</small></h3>{spark}</article>')
    spark_section = (f"""<section id="trends"><h2>参数趋势</h2>
<p class="meta">红点标示本窗判异行。行号从 0 起，分组数据按组内行号排列。长序列抽样展示，保留判异行与首尾行。</p>
<p class="hint" hidden>移动指针或按左右键读数，点击锁定或释放。放大以当前读数为中心，按 Esc 复原。</p>
<div class="grid">{''.join(spark_html)}</div>
<p id="no-curves" hidden>当前条件没有可绘制的参数，请查看告警清单。</p></section>"""
                     if spark_html else "")

    skipped = checks.get("checks_skipped") or []
    skip_lines = "".join(
        f"<li>{_esc(s.get('check', ''))} — {_esc(s.get('reason', ''))}</li>" for s in skipped)
    skipped_section = ("<h2>降级项（如实披露）</h2><ul>" + skip_lines + "</ul>") if skip_lines else ""
    overview = "本窗有告警，建议按级别复核" if alerts else (
        "本窗未检出告警" if status == "ok" else "本窗需进一步核查")
    levels = {"critical": "紧急", "high": "高", "warn": "预警", "info": "提示"}
    level_options = "".join(
        f'<option value="{_esc(sev)}">{_esc(levels.get(sev, sev))} · {_esc(sev)}（{n}）</option>'
        for sev, n in counts.items())
    param_options = "".join(f'<option>{_esc(param)}</option>' for param in sorted(params))
    tools = (f"""<div class="tools" hidden>
<label>告警级别<select id="severity"><option value="">全部级别</option>{level_options}</select></label>
<label>参数 / 指标<select id="parameter"><option value="">全部参数</option>{param_options}</select></label>
<button id="reset" type="button">重置</button>
<output id="matches" aria-live="polite">共 {len(alerts)} 条</output></div>""" if alerts else "")
    nav_trends = '<a href="#trends">参数趋势</a>' if spark_html else ""
    nav_case = '<a href="#case-recall">历史案例</a>' if 'id="case-recall"' in case_html else ""
    note = f'<p class="caution">{_esc(data_note)}</p>' if data_note else ""
    if baseline.get("mode") == "self":
        note += '<p class="caution">本窗自建基线，仅供初筛。请补充独立历史数据后复核。</p>'

    return f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>产线快筛报告 — {_esc(alert.get('alert_id'))}</title>
<style>{STYLE}</style></head><body>
<header><div class="wrap">
<nav><b>产线数据快筛报告</b><a href="#alerts">告警清单</a>{nav_trends}{nav_case}<a href="#sources">依据</a></nav>
<h1>{overview}</h1>
<div class="period">{_period(source)}</div>
<div class="cards">
<div><b>{_esc(source.get('n_rows'))}</b>采样行数</div>
<div><b>{len(alerts)}</b>告警条数</div>
<div><b>{counts['critical']} / {counts['high']}</b>紧急 / 高</div>
<div><b>{len(params)}</b>涉及参数</div>
<div><b>{_esc(spc.get('n_triggered'))}</b>SPC 触发</div>
</div></div></header>
<main class="wrap">
{note}
{tools}
{spark_section}
<section id="alerts"><h2>告警清单</h2>
<p class="meta">同一参数可能触发多条规则。规则阈值可能针对偏差或标准化统计量，不能直接与观测值相减。</p>
{alerts_table}</section>
<section id="sources"><h2>筛查依据</h2>
<p>模式 {_esc(alert.get('mode'))} · 状态 {_esc(status)} · 基线 {_esc(baseline.get('mode'))}</p>
<p class="meta">{_esc(baseline.get('path') or '')}</p>
{skipped_section}
{_ontology_section(alert.get("ontology"))}
</section>
{case_html}
<footer>由 industrial-sentinel 从 sentinel/alert.json 与监视窗数据生成，仅供复核，不构成参数下发指令。
<br>告警批次 {_esc(alert.get('alert_id'))} · 生成时间 {_esc(generated_at)}</footer></main>
<script>{INTERACTION}</script>
</body></html>"""


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="sentinel quick-screen HTML report builder")
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--out", default=None)
    ap.add_argument("--data", default=None, help="window CSV, TSV or Parquet path relative to run dir")
    a = ap.parse_args(argv)

    run_dir = _contained(Path(a.run_dir))
    try:
        alert = _load_alert(run_dir)
    except FileNotFoundError as exc:
        print(f"[quick-screen-html] not renderable: {exc}", file=sys.stderr)
        return 2

    alerts = alert.get("alerts", [])
    source = alert.get("source") or {}
    bad_by_param = {}
    for item in alerts:
        param = item.get("parameter")
        if not param:
            continue
        group = item.get("group") if source.get("group_col") else None
        indices = bad_by_param.setdefault((group, param), set())
        idx = (item.get("observed") or {}).get("index")
        if isinstance(idx, int) and idx >= 0:
            indices.add(idx)

    data_note = ""
    table = _find_window_table(run_dir, alert, a.data)
    if not table:
        data_note = "未找到对应的监视窗数据表，保留告警清单，未绘制趋势。"
    elif source.get("sha256") and _io.sha256_file(table) != source["sha256"]:
        data_note = "数据文件指纹与告警记录不符，已停止绘制趋势，请核对输入窗口。"
        table = None
    series = _read_series(table, source, bad_by_param)
    if table and len(series) < len(bad_by_param):
        data_note = "部分参数或分组未匹配到监视窗数据，已保留告警记录，请核对原始表格。"

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    page = build_html(alert, series, bad_by_param, generated_at, _case_chapter(run_dir), data_note)

    out = Path(a.out) if a.out else run_dir / "sentinel" / "quick_screen_report.html"
    out = _contained(out if out.is_absolute() else run_dir / out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(page, encoding="utf-8")
    print(f"[quick-screen-html] wrote {out} ({out.stat().st_size} bytes, "
          f"{len(alerts)} alerts, {page.count('data-points=')} sparklines)")
    return 1 if alerts else 0


if __name__ == "__main__":
    raise SystemExit(main())
