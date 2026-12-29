#!/usr/bin/env python3
"""Build the self-contained Chinese HTML landing page from stability artifacts.

Usage: report_builder.py --report stability_report.json --charts charts.json
                         [--out line_stability_report.html]

Design rules (house style, mirroring diagnostic-html-visualizer):
  conclusion-first hero, evidence-backed finding cards, appendix formulas,
  ECharts via 3-source CDN with static-table fallback, advisory disclaimer.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import subprocess
import sys
import time

GRADE_COLORS = {"A": "#2d7d4f", "B": "#8a6d3b", "C": "#c2673a", "D": "#c4433b",
                None: "#726b5f"}
SEV_COLORS = {"info": "#41586e", "warn": "#8a6d3b", "high": "#c2673a",
              "critical": "#c4433b"}
SEV_LABELS = {"info": "提示", "warn": "关注", "high": "严重", "critical": "危急"}
ROLE_LABELS = {"parameter": "加工参数", "inspection": "检测指标"}

# Shared advisory renderer (single visual authority; cross-skill reuse like
# lstcore↔sentinelcore). Absence only degrades the integrated chapter.
_IMA_SCRIPTS = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "..", "industrial-improvement-advisor", "scripts"))
if os.path.isdir(_IMA_SCRIPTS) and _IMA_SCRIPTS not in sys.path:
    sys.path.insert(0, _IMA_SCRIPTS)
try:
    from imacore import render as _ima_render  # noqa: E402
except Exception:  # pragma: no cover - degraded host without the advisory skill
    _ima_render = None

# Shared report design system (single visual authority for every skill HTML).
_REPORT_DESIGN = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "..", "..", "..", ".claude", "shared", "report-design"))
if os.path.isdir(_REPORT_DESIGN) and _REPORT_DESIGN not in sys.path:
    sys.path.insert(0, _REPORT_DESIGN)
try:
    import report_design as _report_design  # noqa: E402
except Exception:  # noqa: pragma: no cover
    _report_design = None

# Prior-case recall chapter (industrial-case-recall): the analyzer already ran the
# recall into <run_dir>/case_recall/; the builder only reads the chapter.
_SHARED_SCRIPTS = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "..", "..", "..", ".claude", "shared", "scripts"))
if os.path.isdir(_SHARED_SCRIPTS) and _SHARED_SCRIPTS not in sys.path:
    sys.path.insert(0, _SHARED_SCRIPTS)
try:
    import case_recall_bridge as _case_recall  # noqa: E402
except Exception:  # noqa: pragma: no cover - degraded host without the recall skill
    _case_recall = None

SHARED_CSS = _report_design.css_text() if _report_design is not None else ""
# Legacy class aliases: section helpers below predate the shared system and keep
# emitting .panel/.chart/.finding …; map them onto the ledger look rather than
# duplicating the design tokens.
LEGACY_CSS = """
.rpt-scope .panel{background:var(--panel);border:1px solid var(--hair);border-radius:0;
  padding:16px 18px}
.rpt-scope table{border-collapse:collapse;width:100%;font-size:13px}
.rpt-scope th,.rpt-scope td{border-bottom:1px solid var(--hair);padding:7px 10px;
  text-align:left;vertical-align:top}
.rpt-scope th{color:var(--muted);font-weight:600;font-size:11px;letter-spacing:.06em;
  white-space:nowrap}
.rpt-scope td.strong{font-weight:600}
.rpt-scope code{background:#f2efe8;border:1px solid var(--hair);padding:0 5px;font-size:12px}
.rpt-scope .empty{color:var(--muted);padding:10px 4px}
.rpt-scope .num{font-family:var(--mono);font-variant-numeric:tabular-nums}
.rpt-scope .role-tag{margin-left:8px;font-size:11px;color:var(--muted);
  border:1px solid var(--hair);padding:0 6px}
.rpt-scope .derived{font-size:10px;color:var(--accent);
  border:1px solid rgba(232,163,61,.4);padding:0 4px;margin-left:4px}
.rpt-scope .drift-flag{margin-left:6px;color:var(--warm);font-size:11px;
  border:1px solid var(--warm);padding:0 5px}
.rpt-scope .finding{background:var(--panel);border:1px solid var(--hair);
  border-left:3px solid var(--s);border-radius:0;padding:14px 16px;margin-bottom:12px}
.rpt-scope .f-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.rpt-scope .pill{background:var(--s);color:#fff;padding:1px 10px;font-size:12px}
.rpt-scope .f-title{font-weight:700;font-family:var(--serif)}
.rpt-scope .f-id{color:var(--muted);font-size:12px;margin-left:auto}
.rpt-scope .f-conf{color:var(--muted);font-size:12px;white-space:nowrap}
.rpt-scope .f-detail{color:var(--ink-soft);margin:8px 0}
.rpt-scope .f-mech{font-size:12.5px;color:var(--ink-soft);background:rgba(30,58,84,.05);
  border:1px dashed rgba(30,58,84,.22);padding:6px 10px;margin:6px 0}
.rpt-scope .ev-table{margin-top:8px}
.rpt-scope .score-cell{display:flex;align-items:center;gap:8px;min-width:130px}
.rpt-scope .score-bar{height:8px;width:var(--w);max-width:120px;background:var(--c)}
.rpt-scope .chart{height:300px;background:var(--panel);border:1px solid var(--hair)}
.rpt-scope .chart+.chart{margin-top:14px}
.rpt-scope .chart-title{padding:10px 14px 0;color:var(--muted);font-size:13px}
.rpt-scope .static-table{max-height:220px;overflow:auto;margin-top:8px}
.rpt-scope .foot{margin-top:40px;color:var(--muted);font-size:12px;
  border-top:1px solid var(--hair);padding-top:14px}
.rpt-scope .foot b{color:var(--ink-soft)}
.rpt-scope .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));
  gap:14px}
.rpt-scope .rpt-main,.rpt-scope .panel,.rpt-scope .finding{min-width:0;overflow-wrap:anywhere}
.rpt-scope .panel,.rpt-scope .finding,.rpt-scope .hcase{overflow-x:auto}
.rpt-scope #trend-charts .chart{display:flex;flex-direction:column}
.rpt-scope #trend-charts .chart>div:last-child{flex:1;min-height:0}
.rpt-scope #heat-chart{height:450px}
.rpt-scope .plot-reset{background:var(--panel);color:var(--ink);border:1px solid var(--hair);
  padding:6px 12px;cursor:pointer;font:inherit;font-size:13px;margin:0 0 8px}
.rpt-scope .plot-reset:hover,.rpt-scope .plot-reset:focus-visible{border-color:var(--ink)}
@media screen and (max-width:760px) {
 .rpt-scope .rpt-page{grid-template-columns:minmax(0,1fr)}
 .rpt-scope .rpt-sec-head{display:flex;flex-wrap:wrap;gap:8px}
 .rpt-scope .panel,.rpt-scope .finding{padding:10px}
 .rpt-scope .rpt-main table{display:block;max-width:100%;overflow-x:auto}
 .rpt-scope .chart-title{font-size:12px;padding-inline:8px}
 .rpt-scope .rpt-sec-sub{margin:0;width:100%}
}
"""


def _esc(v) -> str:
    return html.escape(str(v), quote=True)


def _num(v, nd=4):
    if v is None:
        return "—"
    if isinstance(v, float):
        s = f"{v:.{nd}f}".rstrip("0").rstrip(".")
        return s if s else "0"
    return str(v)


def _period_label(period: dict) -> str:
    def short(v):
        return _esc(str(v).replace("T", " ").split("+")[0].split("Z")[0]) if v else "—"
    return f"{short(period.get('start'))} ~ {short(period.get('end'))}"


def build(report: dict, charts: dict, advisory: dict | None = None,
          case_chapter: dict | None = None) -> str:
    c = report["conclusion"]
    grade_color = GRADE_COLORS.get(c.get("grade"))
    not_assessable = report["status"] != "ok"
    data = report["data"]
    findings = report.get("findings", [])
    params = report["parameters"]

    grade_cn = {"A": "稳定", "B": "亚稳定", "C": "波动", "D": "不稳定",
                None: "无法评估"}.get(c.get("grade"), c.get("label") or "")

    # ---------- hero ----------
    subj = report.get("subject") or {}
    noun = subj.get("noun") or "产线"
    display = (subj.get("display") or report['line'].get('line_id')
               or report['line'].get('product') or '未命名场景')
    hero_title = f"{noun}运行稳定性报告" if noun in ("产线", "系统") else "运行稳定性报告"
    objective = report.get("objective")
    hero = f"""
    <header class="rpt-masthead">
      <p class="rpt-kicker">Industrial Deep Diagnostic · 运行稳定性</p>
      <h1>{_esc(hero_title)}</h1>
      <div class="rpt-meta">
        <span>对象 <b>{_esc(display)}</b></span>
        {f'<span>产品 <b>{_esc(report["line"].get("product"))}</b></span>' if report['line'].get('product') else ''}
        <span>时段 <b>{_period_label(report['period'])}</b></span>
        <span>采样 <b>{_num(report['data'].get('sampling_interval_median_seconds'), 2)} s · {report['data'].get('n_rows_used')} 行</b></span>
        <span>生成 <b>{_esc(report.get('generated_at', '')[:16].replace('T', ' '))}</b></span>
      </div>
      <div class="rpt-verdict">
        <blockquote data-field="statement">{_esc(c['statement'])}</blockquote>
        <div class="rpt-seal {'is-a' if c.get('grade') == 'A' else 'is-c' if c.get('grade') == 'C' else ''}">
          <div class="rpt-seal-in">
            <div class="rpt-seal-num">{_num(c.get('score'), 1) if not not_assessable else '—'}</div>
            <div class="rpt-seal-grade">{_esc(c.get('grade') or 'N/A')} · {_esc(grade_cn)}</div>
            <div class="rpt-seal-cap">综合稳定性 0–100</div>
          </div>
        </div>
      </div>
    </header>"""

    # ---------- findings ----------
    fc = []
    for f in findings:
        ev_rows = "".join(
            f"<tr><td>{_esc(e['metric'])}</td><td class=num>{_num(e.get('value'))}</td>"
            f"<td class=num>{_esc(e.get('threshold', '—'))}</td>"
            f"<td>{_esc(e.get('source', '—'))}{' <span class=\"derived\">derived</span>' if e.get('derived') else ''}</td></tr>"
            for e in f.get("evidence", []))
        conf = f.get("confidence")
        mech = f.get("mechanism") or {}
        mech_line = ""
        if mech.get("level"):
            mech_txt = {"known": "本体因果边支持", "same_domain": "同参数组（物理同域）",
                        "unknown": "无本体机制支持 [MECHANISM_UNKNOWN]"}.get(mech["level"], mech["level"])
            extra = f" — {_esc(mech.get('mechanism'))}" if mech.get("mechanism") else ""
            eq = f" 控制方程：<code>{_esc(mech['governing_equation'])}</code>" \
                if mech.get("governing_equation") else ""
            mech_line = (f"<div class='f-mech'>物理机制：{_esc(mech_txt)}{extra}{eq}</div>")
        fc.append(f"""
        <div class="finding sev-{f['severity']}">
          <div class="f-head">
            <span class="pill" style="--s:{SEV_COLORS[f['severity']]}">{SEV_LABELS[f['severity']]}</span>
            <span class="f-title">{_esc(f['title'])}</span>
            <span class="f-conf">置信度 {_num(conf, 0) if conf is not None else '—'}</span>
            <span class="f-id">{_esc(f['finding_id'])}</span>
          </div>
          <div class="f-detail">{_esc(f['detail'])}</div>
          {mech_line}
          <table class="ev-table"><thead><tr>
            <th>证据项</th><th>数值</th><th>阈值/口径</th><th>来源</th>
          </tr></thead><tbody>{ev_rows}</tbody></table>
        </div>""")
    findings_html = ("".join(fc) if fc
                     else '<div class="empty">本时段无分级发现。</div>')

    # ---------- integrated improvement advisory (optional) ----------
    advisory_html = ""
    step = (report.get("advisory") or {})
    if _ima_render is not None and isinstance(advisory, dict):
        advisory_html = _ima_render.render_section(
            advisory, mode="full", include_style=False, number="03",
            anchor="s3", title="改善建议与验证计划（集成）")
    elif step:
        status = step.get("status") or "—"
        advisory_html = (
            '<section class="rpt-sec" id="s3"><div class="rpt-sec-head">'
            '<span class="rpt-sec-no">03</span><h2>改善建议与验证计划（集成）</h2>'
            '<div class="rpt-sec-sub">本次未生成改善建议</div></div>'
            '<div class="rpt-panel rpt-empty">本次未生成改善建议（'
            + _esc(str(status)) + '）：'
            + _esc(str(step.get("reason") or "00_input/advisory_opt_out 或数据不足"))
            + '。宿主报告不受影响。</div></section>')

    # ---------- prior-case recall chapter (optional) ----------
    # The chapter is a self-styled fragment written by industrial-case-recall;
    # the builder embeds it as-is (numbers never recomputed here).
    case_html = ""
    case_step = report.get("case_recall") or {}
    if case_step and (case_chapter or {}).get("html"):
        case_html = case_chapter["html"]
    elif case_step:
        case_html = (
            '<section class="rpt-sec" id="case-recall"><div class="rpt-sec-head">'
            '<span class="rpt-sec-no">↺</span><h2>历史案例对照</h2>'
            '<div class="rpt-sec-sub">本次未生成历史案例章节</div></div>'
            '<div class="rpt-panel rpt-empty">'
            + _esc(str((case_chapter or {}).get("disclosure")
                       or f"案例回溯状态 {case_step.get('status') or '—'}"
                       + (f"：{case_step.get('reason')}" if case_step.get("reason") else "")))
            + '</div></section>')

    # ---------- parameter table ----------
    pt_rows = []
    for p in params:
        s = p.get("score")
        color = "#c2673a" if (s or 0) < 50 else "#1e3a54"
        cap = p.get("capability") or {}
        dr = p.get("drift") or {}
        br = p.get("baseline_ref") or {}
        pt_rows.append(f"""
        <tr>
          <td>{_esc(p['name'])}<span class="role-tag">{ROLE_LABELS.get(p['role'], '')}</span></td>
          <td class=num>{_num(p['n'])}</td>
          <td class=num>{_num(p['median'])}</td>
          <td class=num>{_num(p.get('cv', 0), 6)}</td>
          <td class=num>{p['n_violation_points']}</td>
          <td class=num>{_num(dr.get('per_day_relative'), 6)}{'<span class="drift-flag">显著</span>' if dr.get('significant') else ''}</td>
          <td class=num>{_num(cap.get('cpk'))}</td>
          <td class=num>{_num(br.get('robust_z')) if br else '—'}</td>
          <td><div class="score-cell"><div class="score-bar" style="--w:{max(0, min(100, s or 0))}%;--c:{color}"></div><span style="color:{color}">{_num(s)}</span></div></td>
        </tr>""")
    params_html = "".join(pt_rows) or '<tr><td colspan="9" class="empty">无可评估参数</td></tr>'

    payload = json.dumps({"report_id": report["report_id"], "charts": charts,
                          "notAssessable": not_assessable},
                         ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")

    condition_html = _condition_html(report)
    corr = report.get("correlations") or {}
    contrib_note = ("" if corr.get("contributions") else
                    "<div class='empty' style='padding:8px'>未声明检测/响应指标"
                    "（context.inspection_cols 或本体 role=response）——贡献分析未执行，"
                    "声明目标指标后启用。</div>")
    prep = data.get("preprocessing")
    prep_s = (prep if isinstance(prep, str)
              else json.dumps(prep, ensure_ascii=False)) if prep else None
    prep_row = ""
    if isinstance(prep, dict) and prep.get("mode") == "directory_adaptive":
        dispositions = prep.get("source_dispositions") or []
        primary = prep.get("selected_table") or {}
        rows = "".join(f"<tr><td>{_esc(x.get('relative_path', ''))}</td><td>{_esc(x.get('role', ''))}</td><td>{_esc(x.get('disposition', ''))}</td><td>{_esc(x.get('reason', ''))}</td></tr>" for x in dispositions)
        prep_row = (f"<tr><th>文件夹自适应输入</th><td>评分主表 {_esc(primary.get('file') or '—')}；"
                    f"时间列 {_esc(primary.get('time_column') or '—')}；{primary.get('n_rows', 0)} 行。"
                    f"完整来源及 SHA-256：<code>{_esc(prep.get('manifest_path') or '00_input/input_manifest.json')}</code></td></tr>"
                    f"<tr><td colspan=2><table><thead><tr><th>来源</th><th>角色</th><th>处置</th><th>原因</th></tr></thead><tbody>{rows}</tbody></table></td></tr>")
    elif prep_s:
        prep_row = f"<tr><th>预处理溯源</th><td>{_esc(prep_s)}</td></tr>"
    doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{_esc(hero_title)} · {_esc(report['line'].get('line_id') or report['report_id'])}</title>
<script src="https://cdn.jsdelivr.net/npm/echarts@5.5.0/dist/echarts.min.js"></script>
<script src="https://unpkg.com/echarts@5.5.0/dist/echarts.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/echarts/5.5.0/echarts.min.js"></script>
<style>{SHARED_CSS}{LEGACY_CSS}</style>
</head>
<body class="rpt-scope">
<div class="rpt-page">
<aside class="rpt-rail">
  <div class="rpt-brand">IDD<span>证据账簿</span></div>
  <nav class="rpt-nav">
    <a href="#s1" class="is-on"><b>01</b>场景理解</a>
    <a href="#s2"><b>02</b>核心发现</a>
    <a href="#s3"><b>03</b>改善建议</a>
    <a href="#case-recall"><b>↺</b>历史案例</a>
    <a href="#s4"><b>04</b>参数总览</a>
    <a href="#s5"><b>05</b>趋势控制</a>
    <a href="#s6"><b>06</b>相关驱动</a>
    <a href="#s7"><b>07</b>协同输入</a>
    <a href="#s8"><b>08</b>数据口径</a>
  </nav>
  <div class="rpt-rail-foot">确定性脚本生成<br>数值可复算 · 分级不可手改<br>
    <code>{_esc(report['report_id'])}</code></div>
</aside>
<main class="rpt-main">
  {hero}

  <section class="rpt-sec" id="s1">
    <div class="rpt-sec-head"><span class="rpt-sec-no">01</span><h2>场景理解（本体优先）</h2>
      <div class="rpt-sec-sub">先于任何统计构建场景理解；每个推断字段带 assigned_by，
        快照数据单独标注。</div></div>
    <div class="rpt-body-grid">
      <div class="rpt-content">{condition_html}</div>
      <aside class="rpt-margin"><h4>读法</h4>
        <p>先看本体来源与 spec 覆盖：没有规格时 Cpk 不参与评分，这是口径不是缺失。</p>
        <p>单时刻导出的快照不进入时段统计，只作为瞬时值单列。</p>
      </aside>
    </div>
  </section>

  <section class="rpt-sec" id="s2">
    <div class="rpt-sec-head"><span class="rpt-sec-no">02</span><h2>核心发现（结论与证据）</h2>
      <div class="rpt-sec-sub">{len(findings)} 项分级发现；全部展示，按严重度与可解释性排序。</div></div>
    {findings_html}
  </section>

  {advisory_html}

  {case_html}

  <section class="rpt-sec" id="s4">
    <div class="rpt-sec-head"><span class="rpt-sec-no">04</span><h2>参数稳定性总览</h2>
      <div class="rpt-sec-sub">全部 {len(params)} 个评估参数；评分 ≈ 波动 + 违规 + 漂移的确定性加权。</div></div>
    <div class="panel" style="overflow:auto">
      <table>
        <thead><tr>
          <th>参数</th><th>样本数</th><th>中位数</th><th>CV</th><th>SPC违规点</th>
          <th>漂移/天(相对)</th><th>Cpk</th><th>基线z</th><th>评分</th>
        </tr></thead>
        <tbody>{params_html}</tbody>
      </table>
    </div>
  </section>

  <section class="rpt-sec" id="s5">
    <div class="rpt-sec-head"><span class="rpt-sec-no">05</span><h2>趋势与控制限</h2>
      <div class="rpt-sec-sub">红点标出判异记录。拖动下方滑块放大时段，轻触曲线查看读数。横轴使用浏览器本地时间。</div></div>
    <button id="reset-trends" class="plot-reset" hidden>还原全部趋势图</button>
    <div id="trend-charts"></div>
    <noscript><div class="panel empty">已禁用 JavaScript：请查看上方参数总览表与证据附录，
      或使用导出的 charts.json。</div></noscript>
  </section>

  <section class="rpt-sec" id="s6">
    <div class="rpt-sec-head"><span class="rpt-sec-no">06</span><h2>参数相关与波动驱动</h2>
      <div class="rpt-sec-sub">滞后补偿相关 + 方差贡献分解；缺失目标指标时明示未执行。</div></div>
    <div class="grid">
      <div class="panel" id="contrib-panel"><div class="chart-title">对检测/目标指标的方差解释占比</div>
        <div id="contrib-chart" class="chart"></div>{contrib_note}</div>
      <div class="panel" id="heat-panel"><div class="chart-title">参数相关热力图（滞后补偿 |Spearman|）</div>
        <div id="heat-chart" class="chart"></div></div>
    </div>
  </section>

  <section class="rpt-sec" id="s7">
    <div class="rpt-sec-head"><span class="rpt-sec-no">07</span><h2>协同分析输入</h2>
      <div class="rpt-sec-sub">sentinel 基线 / tuning-memory 归因 / DOE 操作窗的启用状态与降级说明。</div></div>
    <div class="panel" id="integrations">{_integrations_html(report)}</div>
  </section>

  <section class="rpt-sec rpt-appendix" id="s8">
  <div class="rpt-sec-head"><span class="rpt-sec-no">08</span>
    <h2>数据与口径（证据链附录）</h2>
    <div class="rpt-sec-sub">数据指纹、评估口径、方法常数与假设局限；全部数值可复算。</div></div>
  <div class="panel">
    <table>
      <tr><th>数据文件</th><td>{_esc(data['path'])}</td></tr>
      <tr><th>数据指纹</th><td class="num">{_esc(data['sha256'])}</td></tr>
      <tr><th>行数（原始/入评）</th><td class="num">{data['n_rows_raw']} / {data['n_rows_used']}</td></tr>
      <tr><th>时间列 / 采样间隔</th><td>{_esc(data['time_col'])} /
        <span class="num">{_num(data.get('sampling_interval_median_seconds'), 2)} s</span></td></tr>
      <tr><th>缺失率 / 覆盖率</th><td class="num">{data.get('missing_rate', 0):.2%} /
        {data.get('coverage_ratio', 1):.2%}</td></tr>
      <tr><th>评估参数</th><td>{_esc('、'.join(data['parameter_cols'])) or '—'}</td></tr>
      <tr><th>检测指标</th><td>{_esc('、'.join(data['inspection_cols'])) or '—'}</td></tr>
      {prep_row}
    </table>
    {_methods_html(report)}
    {_limitations_html(report)}
  </div>

  <div class="foot">
    <b>报告性质：</b>本报告由确定性统计脚本生成（零 LLM 参与，全部数值可复算），
    属咨询性分析产物，不构成参数下发或控制指令；行动决策归业务管理方。<br>
    <b>生成物：</b>{_esc(report['report_id'])} ·
    contract {_esc(report['contract_version'])} ·
    script v{_esc(report['provenance']['script_version'])} ·
    {report['generated_at']}
  </div>
  </section>
</main>
</div>

<script id="payload" type="application/json">{payload}</script>
<script>
(function () {{
  var DATA = {{}};
  try {{ DATA = JSON.parse(document.getElementById('payload').textContent); }} catch (e) {{}}
  function fallback() {{
    var host = document.getElementById('trend-charts');
    var rows = [];
    (DATA.charts.trend || []).forEach(function (s) {{
      var vs = s.v.filter(function (x) {{ return x !== null; }});
      var mn = Math.min.apply(null, vs), mx = Math.max.apply(null, vs);
      var nBad = s.violation_indices_in_plot.length;
      var label = document.createElement('span');
      label.textContent = s.name;
      rows.push('<tr><td>' + label.innerHTML + '</td><td>' + vs.length + '</td><td>' +
        (vs.length ? mn.toFixed(4) : '—') + '</td><td>' + (vs.length ? mx.toFixed(4) : '—') + '</td><td>' + nBad + '</td></tr>');
    }});
    host.innerHTML = '<div class="panel"><div class="chart-title">静态模式（ECharts CDN 不可用）' +
      '——各参数趋势摘要</div><div class="static-table"><table><thead><tr>' +
      '<th>参数</th><th>点数</th><th>最小</th><th>最大</th><th>违规点</th></tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table></div></div>';
    ['contrib-chart', 'heat-chart'].forEach(function (id) {{
      var el = document.getElementById(id);
      if (el) el.parentNode.style.display = 'none';
    }});
  }}
  function init() {{
    if (!window.echarts) {{ fallback(); return; }}
    var charts = DATA.charts || {{}};
    var host = document.getElementById('trend-charts');
    (charts.trend || []).forEach(function (s) {{
      var box = document.createElement('div');
      box.className = 'chart';
      var label = document.createElement('div');
      label.className = 'chart-title';
      label.textContent = s.name + ' · ' + s.n_plotted + ' / ' + s.n + ' 点 · 中位数 ±3σ'
        + (s.spec && (s.spec.lsl != null || s.spec.usl != null) ? ' · 红线为规格限' : '');
      box.appendChild(label);
      box.appendChild(document.createElement('div'));
      host.appendChild(box);
      var el = box.lastChild;
      var ch = echarts.init(el); allCharts.push(ch);
      var series = [{{ name: s.name, type: 'line', showSymbol: false,
        data: s.t.map(function (t, i) {{ return [t, s.v[i]]; }}),
        lineStyle: {{ width: 1.2, color: '#1e3a54' }} }}];
      [['UCL', s.ucl, '#c2673a', 'dashed'], ['LCL', s.lcl, '#c2673a', 'dashed'],
       ['LSL', s.spec && s.spec.lsl, '#c4433b', 'solid'],
       ['USL', s.spec && s.spec.usl, '#c4433b', 'solid']].forEach(function (m) {{
        if (m[1] !== null && m[1] !== undefined)
          series.push({{ name: m[0], type: 'line', data: [[s.t[0], m[1]], [s.t[s.t.length - 1], m[1]]],
            symbol: 'none', lineStyle: {{ color: m[2], type: m[3], width: 1 }},
            endLabel: {{ show: true, formatter: m[0], color: m[2] }} }});
      }});
      var bad = s.violation_indices_in_plot || [];
      if (bad.length)
        series.push({{ name: '违规点', type: 'scatter',
          data: bad.map(function (i) {{ return [s.t[i], s.v[i]]; }}),
          itemStyle: {{ color: '#c4433b' }}, symbolSize: 7 }});
      ch.setOption({{
        grid: {{ left: 54, right: 46, top: 18, bottom: 65 }},
        tooltip: {{ trigger: 'axis', confine: true, renderMode: 'richText' }},
        dataZoom: [{{type:'slider', filterMode:'none', bottom:8, height:22, showDetail:false}}],
        xAxis: {{ type: 'time', axisLabel: {{hideOverlap:true}} }},
        yAxis: {{ type: 'value', scale: true }},
        series: series
      }});
    }});
    var reset = document.getElementById('reset-trends');
    reset.hidden = !allCharts.length;
    var trends = allCharts.slice();
    reset.onclick = function () {{
      trends.forEach(function(c) {{ c.dispatchAction({{type:'dataZoom',start:0,end:100}}); }});
    }};
    if ((charts.trend || []).length === 0) {{
      host.innerHTML = '<div class="panel empty">无可绘制的趋势数据。</div>';
    }}
    var contrib = document.getElementById('contrib-chart');
    if (contrib && (charts.contribution_bar || []).length) {{
      var cb = echarts.init(contrib); allCharts.push(cb);
      var items = charts.contribution_bar.slice(0, 10);
      cb.setOption({{
        grid: {{ left: 90, right: 30, top: 18, bottom: 40 }},
        tooltip: {{confine:true, renderMode:'richText', valueFormatter:function(v) {{return (v*100).toFixed(1)+'%';}}}},
        xAxis: {{ type: 'value', max: 1, axisLabel: {{ formatter: function (v) {{
          return (v * 100).toFixed(0) + '%'; }} }} }},
        yAxis: {{ type: 'category', axisLabel:{{width:76,overflow:'truncate'}}, data: items.map(function (d) {{
          return d.driver + ' → ' + d.target; }}).reverse() }},
        series: [{{ type: 'bar', data: items.map(function (d) {{
          return d.share; }}).reverse(),
          itemStyle: {{ color: '#e8a33d' }}, barMaxWidth: 18 }}]
      }});
    }} else if (contrib) {{ contrib.parentNode.style.display = 'none'; }}
    var heat = document.getElementById('heat-chart');
    if (heat && charts.corr_heatmap && charts.corr_heatmap.labels.length > 1) {{
      var hm = echarts.init(heat); allCharts.push(hm);
      var pts = [];
      charts.corr_heatmap.matrix.forEach(function (row, i) {{
        row.forEach(function (v, j) {{
          if (v !== null && i !== j)
            pts.push([j, charts.corr_heatmap.labels.length - 1 - i, v]);
        }});
      }});
      hm.setOption({{
        grid: {{ left: 89, right: 12, top: 18, bottom: 112 }},
        tooltip: {{ confine:true, renderMode:'richText', formatter:function(p) {{
          var labels = charts.corr_heatmap.labels;
          return labels[p.value[0]] + '\\n' + labels[labels.length - 1 - p.value[1]] +
            '\\n|Spearman| = ' + p.value[2].toFixed(3);
        }} }},
        xAxis: {{ type: 'category', data: charts.corr_heatmap.labels,
          axisLabel: {{ rotate: 55, width:75, overflow:'truncate', hideOverlap:true }} }},
        yAxis: {{ type: 'category', axisLabel:{{width:76,overflow:'truncate'}}, data: charts.corr_heatmap.labels.slice().reverse() }},
        visualMap: {{ min: 0, max: 1, calculable: true, orient: 'horizontal',
          left: 'center', bottom: 0, inRange: {{ color: ['#1d2a36', '#e8a33d', '#c4433b'] }} }},
        series: [{{ type: 'heatmap', data: pts,
          label: {{ show: charts.corr_heatmap.labels.length <= 8, formatter: function (p) {{
            return p.value[2].toFixed(2); }} }} }}]
      }});
    }} else if (heat) {{ heat.parentNode.style.display = 'none'; }}
  }}
  var allCharts = [];
  function reflowCharts() {{ allCharts.forEach(function (c) {{ try {{ c.resize(); }} catch (e) {{}} }}); }}
  window.addEventListener('resize', reflowCharts);
  if (document.readyState === 'complete') init();
  else window.addEventListener('load', init);
  // 布局稳定后强制重测一次尺寸：在后台/延迟渲染环境下，init 时容器宽度
  // 可能被读成 0（canvas 宽 0、图空白），双 rAF 确保 DOM 布局完成后再 resize。
  function reflowWhenSettled() {{
    requestAnimationFrame(function () {{ requestAnimationFrame(reflowCharts); }});
  }}
  if (document.readyState === 'complete') reflowWhenSettled();
  else window.addEventListener('load', reflowWhenSettled);
  setTimeout(function () {{ if (!window.echarts) fallback(); }}, 4000);
}})();
</script>
</body>
</html>"""
    return doc


def _condition_html(report: dict) -> str:
    """场景理解 section: ontology narrative + per-column understanding + regimes."""
    cond = report.get("condition") or {}
    ont = cond.get("ontology") or {}
    scene = cond.get("scene") or {}
    if ont.get("mode") == "ontology":
        head = (f"本体来源：{_esc(ont.get('source'))}（{_esc(ont.get('path'))}）。"
                if ont.get("path") else "本体来源：本体资产。")
    else:
        head = ("未命中本体资产（<code>00_input/ontology.json</code>、"
                "<code>01_ontology/</code>、本体资产库均未命中）——以下列角色/单位/规格为"
                "确定性启发推断（assigned_by=auto），可由 industrial-ontology-builder "
                "先建本体后复跑以获得物理语义与控制方程级解读。")
    scene_rows = []
    for k, label in (("name", "场景"), ("process_type", "过程类型"),
                     ("production_goal", "生产目标")):
        if scene.get(k):
            scene_rows.append(f"<tr><th>{label}</th><td>{_esc(scene[k])}</td></tr>")

    col_rows = []
    for p in report.get("parameters", []):
        doc = (cond.get("columns") or {}).get(p["name"]) or {}
        cd = p.get("condition") or {}
        spec = p.get("spec") or {}
        spec_s = "—"
        if spec.get("lsl") is not None or spec.get("usl") is not None:
            src = {"user": "用户提供", "ontology": "本体资产"}.get(spec.get("source"), spec.get("source"))
            spec_s = f"[{_num(spec.get('lsl'))}, {_num(spec.get('usl'))}]（{src}）"
        col_rows.append(
            f"<tr><td class=strong>{_esc(p['name'])}"
            f"<span class='role-tag'>{_esc(cd.get('label') or doc.get('label') or '')}</span></td>"
            f"<td>{_esc(cd.get('unit') or doc.get('unit') or '单位未声明（unit undeclared）')}</td>"
            f"<td>{'检测指标' if p['role'] == 'inspection' else '加工参数'}</td>"
            f"<td>{spec_s}</td>"
            f"<td>{_esc((cd.get('governing_law') or doc.get('governing_law')) or '—')}</td>"
            f"<td><span class='role-tag'>{_esc(cd.get('assigned_by') or doc.get('assigned_by') or 'auto')}</span></td>"
            f"</tr>")
    col_table = (f"<table><thead><tr><th>参数（本体名）</th><th>单位</th><th>角色</th>"
                 f"<th>规格/正常范围</th><th>控制方程</th><th>assigned_by</th></tr></thead>"
                 f"<tbody>{''.join(col_rows) or '<tr><td colspan=6 class=empty>—</td></tr>'}</tbody></table>")

    regimes = (cond.get("regimes") or {})
    regime_html = ""
    snap = cond.get("snapshot") or []
    snap_html = ""
    if snap:
        rows = []
        for s in snap:
            unit = f" {_esc(s['unit'])}" if s.get("unit") else ""
            rows.append(f"<tr><td class=strong>{_esc(s.get('column'))}"
                        f"<span class='role-tag'>{_esc(s.get('label') or '')}</span></td>"
                        f"<td>{_esc(s.get('stage') or '—')}</td>"
                        f"<td class=num>{_num(s.get('value'))}{unit}</td>"
                        f"<td>{_esc(s.get('governing_law') or '—')}</td></tr>")
        snap_html = (f"<div style='margin-top:10px'><b>当前状态快照（数据为单时刻快照导出，"
                     f"以下为导出时刻的瞬时值，非时段统计）</b>"
                     f"<table><thead><tr><th>参数（本体名）</th><th>工段</th><th>瞬时值</th>"
                     f"<th>控制方程</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>")
    if regimes.get("available") and regimes.get("regimes"):
        rows = []
        for i, seg in enumerate(regimes["regimes"]):
            rows.append(f"<tr><td>段 {i + 1}</td><td class=num>行 {seg['start']}–{seg['end']}"
                        f"（{seg['n_rows']} 行）</td><td>{_esc(seg['label'])}</td></tr>")
        regime_html = (f"<div style='margin-top:10px'><b>运行状态分段（sentinel C3，"
                       f"方法 { _esc(regimes.get('method')) }；变点 {len(regimes.get('change_points', []))} 个）</b>"
                       f"<table><thead><tr><th>段</th><th>行范围</th><th>主导状态</th></tr></thead>"
                       f"<tbody>{''.join(rows)}</tbody></table></div>")
    elif regimes.get("method"):
        regime_html = (f"<div class='empty' style='margin-top:8px'>运行状态分段未启用"
                       f"（{_esc(regimes.get('method'))}）。</div>")

    return (f"<div class='panel'><p style='margin:0 0 8px'>{head}</p>"
            f"<table>{''.join(scene_rows)}</table>"
            f"<div style='overflow:auto;margin-top:8px'>{col_table}</div>"
            f"{snap_html}{regime_html}</div>")


def _integrations_html(report: dict) -> str:
    integ = report.get("integrations", {})
    rows = []
    sb = integ.get("sentinel_baseline") or {}
    rows.append("<tr><th>sentinel 基线对照</th><td>" +
                (_esc(sb.get("path")) if sb.get("used") else
                 f"未启用（{_esc(sb.get('reason') or '未提供基线')}）") + "</td></tr>")
    tm = integ.get("tuning_memory") or {}
    if tm.get("used"):
        acts = tm.get("estimable") or []
        tm_txt = (f"已归因 {tm.get('n_actions', '?')} 个动作，其中 estimable "
                  f"{len(acts)} 个：" +
                  "；".join(f"{_esc(a.get('parameter'))}→{_num(a.get('to'))}"
                            f"（Δ{_num(a.get('delta_metric'))}，{a.get('direction')}）"
                            for a in acts[:5]) or "无 estimable 动作")
    else:
        tm_txt = f"未启用（{_esc(tm.get('reason') or '未提供 action_log')}）"
    rows.append(f"<tr><th>tuning-memory 调优归因</th><td>{tm_txt}</td></tr>")
    doe = integ.get("doe_analyzer") or {}
    if doe.get("used"):
        w = doe.get("operating_windows") or []
        doe_txt = (f"已读取 {len(w)} 条推荐操作窗" +
                   (f"，{len(doe.get('violations') or [])} 项超窗" if doe.get("violations") else ""))
    else:
        doe_txt = f"未启用（{_esc(doe.get('reason') or '未提供 doe_run_dir')}）"
    rows.append(f"<tr><th>doe-analyzer 操作窗</th><td>{doe_txt}</td></tr>")
    degr = report.get("degradations") or []
    if degr:
        rows.append("<tr><th>降级说明</th><td>" +
                    "；".join(f"{_esc(d['check'])}: {_esc(d['reason'])}" for d in degr) +
                    "</td></tr>")
    return "<table><tbody>" + "".join(rows) + "</tbody></table>"


def _methods_html(report: dict) -> str:
    prov = report.get("provenance", {})
    methods = prov.get("methods", [])
    doc = {
        "sentinelcore_nelson_episodes": "Nelson 判异复用 industrial-sentinel sentinelcore "
                                        "（R1 单点越 3σ；R2 连续 9 点同侧；R3 连续 6 点同向；"
                                        "R5 三点中两点越 2σ；R6 五点中四点越 1σ），单一事实源。",
        "mrbar_sigma_1.128": "σ_within 由移动极差估计：σ = MR̄ / 1.128（与 industrial-sentinel 同口径）。",
        "cpk_within_ppk_overall": "Cpk 用组内 σ（MR̄ 法），Ppk 用整体标准差；"
                                  "规格限来源：用户上下文 > 本体资产 normal_range > 不计算。",
        "theil_sen_mk_drift": "漂移：Theil–Sen 稳健斜率（每行斜率 ÷ 采样间隔换算每秒）"
                              "+ Mann–Kendall 显著性（p&lt;0.01 且相对漂移≥0.1%/天才计入）。",
        "lagged_spearman_max10": "相关性：滞后 0–10 行逐行 Spearman 取最强，并记录领先行数；"
                                 "物理机制由本体 relationships/参数组校验（机制四条件）。",
        "contribution_r2_share": "贡献分解：目标指标上各驱动参数滞后补偿后 |r|² 归一化占比"
                                 "（阈值 |r|≥0.3），领先行数一并记录。",
        "regime_segmentation_c3": "运行状态分段：复用 industrial-sentinel regime_map（方差比+漂移坡道"
                                  "融合 + 二分分割显著变点），变点与主导状态逐段列出。",
        "ontology_first_condition": "本体优先：先于任何统计构建场景理解"
                                    "（显式路径 > 00_input/01_ontology 产物 > 本体资产库），"
                                    "每个推断字段带 assigned_by=ontology|user|auto。",
        "weighted_penalty_score_v1": "评分：每参数 100 分起，按 SPC 违规剧集率/CV/Cpk/漂移/基线偏离"
                                     "分档扣分，综合分为参数加权均值；A≥85 稳定，B≥70 亚稳定，"
                                     "C≥50 波动，D&lt;50 不稳定。",
        "data_truth_limitations": "数据真值与局限：全部数值可由原始表复算；推导字段标记 derived；"
                                  "假设、混杂因子与规格覆盖显式列出（见下）。",
    }
    lis = "".join(f"<li><code>{_esc(m)}</code> — {doc.get(m, '')}</li>" for m in methods)
    return (f"<div style='margin-top:12px'><b>方法与阈值（可复算）</b><ul>{lis}</ul>"
            f"<span style='color:var(--mut)'>python {prov.get('python')} · "
            f"numpy {prov.get('numpy')} · pandas {prov.get('pandas')} · "
            f"spc {prov.get('spc_source')} · input {prov.get('input_sha256')}</span></div>")


def _limitations_html(report: dict) -> str:
    lim = report.get("limitations") or {}
    if not lim:
        return ""
    sampling = lim.get("sampling") or {}
    conf = lim.get("confounders") or []
    uncontrolled = "<b style='color:#c2673a'>未控</b>"
    conf_rows = "".join(
        f"<tr><td>{_esc(c.get('variable'))}</td><td>{_esc(c.get('why'))}</td>"
        f"<td>{'已控' if c.get('controlled') else uncontrolled}</td></tr>"
        for c in conf) or "<tr><td colspan=3 class=empty>本体未登记混杂因子</td></tr>"
    spec_cov = lim.get("spec_coverage") or {}
    assumptions = "".join(f"<li>{_esc(a)}</li>" for a in lim.get("model_assumptions", []))
    return f"""
    <div style='margin-top:16px'>
      <b>假设与局限（数据真值条款）</b>
      <table>
        <tr><th>数据来源</th><td>{_esc(lim.get('data_source', ''))}</td></tr>
        <tr><th>抽样</th><td>{'系统抽样 stride=' + _esc(sampling.get('stride')) if sampling.get('sampled') else '全量入评（' + _esc(sampling.get('n_rows_analyzed')) + ' 行）'}</td></tr>
        <tr><th>规格覆盖</th><td>用户提供：{_esc('、'.join(spec_cov.get('user', [])) or '无')} ·
          本体资产：{_esc('、'.join(spec_cov.get('ontology', [])) or '无')} ·
          无规格（不评 Cpk）：{_esc('、'.join(spec_cov.get('none', [])) or '无')}</td></tr>
      </table>
      <div style='margin-top:6px'><b>模型假设</b><ul>{assumptions or '<li>—</li>'}</ul></div>
      <div style='margin-top:6px'><b>混杂因子（本体登记）</b>
        <table><thead><tr><th>变量</th><th>影响说明</th><th>状态</th></tr></thead>
        <tbody>{conf_rows}</tbody></table></div>
    </div>"""


def selfcheck(html_path: str, report: dict) -> dict:
    size = os.path.getsize(html_path)
    with open(html_path, "r", encoding="utf-8") as f:
        text = f.read()
    checks = {
        "min_size": size >= 8192,
        "hero_conclusion": "运行稳定性报告" in text and "statement" in text.replace("'", '"'),
        "condition_section": "场景理解" in text,
        "findings_section": "核心发现" in text,
        "evidence_table": "ev-table" in text,
        "limitations_section": "假设与局限" in text,
        "charts_payload": "payload" in text and '"trend"' in text,
        "echarts_cdn_3source": text.count("echarts") >= 3,
        "static_fallback": "fallback" in text,
        "appendix_methods": "方法与阈值" in text,
        "advisory_disclaimer": "不构成参数下发" in text,
        "no_placeholder": "PLACEHOLDER" not in text.upper().replace("PLACEHOLDER_TEXT", ""),
        "snapshot_iff": ("当前状态快照" in text) == bool((report.get("condition") or {}).get("snapshot")),
        # the prior-case section is present exactly when the recall step ran for this report
        "case_recall_iff": ('id="case-recall"' in text) == bool(report.get("case_recall")),
    }
    return {
        "contract_version": "line-stability-html-selfcheck/1.0",
        "html_path": os.path.abspath(html_path),
        "size_bytes": size,
        "report_id": report.get("report_id"),
        "checks": checks,
        "pass": all(checks.values()),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def build_markdown(report: dict, advisory: dict | None = None,
                   case_chapter: dict | None = None) -> str:
    """Chinese Markdown companion report (same numbers as the HTML, data
    traceability preserved: derived marks + limitations + provenance)."""
    c = report["conclusion"]
    data = report["data"]
    subj = report.get("subject") or {}
    noun = subj.get("noun") or "产线"
    display = (subj.get("display") or report['line'].get('line_id')
               or report['line'].get('product') or '未命名场景')
    hero_title = f"{noun}运行稳定性报告" if noun in ("产线", "系统") else "运行稳定性报告"
    lines: list[str] = []
    ap = lines.append
    ap(f"# {hero_title} · {display}")
    ap("")
    ap(f"- **报告编号**：{report['report_id']}（{report['contract_version']}）")
    ap(f"- **时段**：{report['period'].get('start')} ~ {report['period'].get('end')}")
    ap(f"- **综合评分**：**{c.get('score')}（{c.get('grade')} 级 · {c.get('label')}）**"
       if c.get("score") is not None else "- **综合评分**：无法评估")
    ap(f"- **结论**：{c.get('statement')}")
    ap("")
    cond = report.get("condition") or {}
    if cond.get("scene"):
        scene = cond["scene"]
        ap("## 场景理解（本体优先）")
        ap("")
        ap(f"- 场景：{scene.get('name') or '—'}（{scene.get('process_type') or '—'}）；"
           f"生产目标：{scene.get('production_goal') or '—'}")
        ap(f"- 本体来源：{cond['ontology'].get('mode')}（{cond['ontology'].get('source') or '—'}）")
        ap("")
        ap("| 参数 | 本体名 | 单位 | 角色 | 规格 | 控制方程 | assigned_by |")
        ap("|---|---|---|---|---|---|---|")
        for p in report.get("parameters", []):
            doc = (cond.get("columns") or {}).get(p["name"], {})
            spec = p.get("spec") or {}
            spec_s = (f"[{_num(spec.get('lsl'))}, {_num(spec.get('usl'))}]"
                      f"（{spec.get('source') or '—'}）") if (spec.get("lsl") is not None
                                                        or spec.get("usl") is not None) else "—"
            ap(f"| {p['name']} | {doc.get('label') or '—'} | "
               f"{doc.get('unit') or '单位未声明（unit undeclared）'} | "
               f"{'检测指标' if p['role'] == 'inspection' else '加工参数'} | {spec_s} | "
               f"{doc.get('governing_law') or '—'} | {doc.get('assigned_by') or 'auto'} |")
        snap = cond.get("snapshot") or []
        if snap:
            ap("")
            ap("### 当前状态快照（单时刻瞬时值，非时段统计）")
            ap("")
            ap("| 参数 | 本体名 | 工段 | 瞬时值 | 控制方程 |")
            ap("|---|---|---|---|---|")
            for s in snap:
                ap(f"| {s.get('column')} | {s.get('label') or '—'} | {s.get('stage') or '—'} | "
                   f"{_num(s.get('value'))}{(' ' + s['unit']) if s.get('unit') else ''} | "
                   f"{s.get('governing_law') or '—'} |")
        regimes = (cond.get("regimes") or {})
        if regimes.get("available") and regimes.get("regimes"):
            ap("")
            ap(f"**运行状态分段**（sentinel C3，方法 {regimes.get('method')}；"
               f"变点 {len(regimes.get('change_points', []))} 个）")
            ap("")
            ap("| 段 | 行范围 | 主导状态 |")
            ap("|---|---|---|")
            for i, seg in enumerate(regimes["regimes"]):
                ap(f"| 段 {i + 1} | {seg['start']}–{seg['end']}（{seg['n_rows']} 行） | {seg['label']} |")
        ap("")

    ap("## 核心发现（结论与证据）")
    ap("")
    for f in report.get("findings", []):
        mech = f.get("mechanism") or {}
        mech_s = ""
        if mech.get("level"):
            mech_s = {"known": "｜本体因果边支持", "same_domain": "｜同参数组",
                      "unknown": "｜[MECHANISM_UNKNOWN]"}.get(mech["level"], "")
        ap(f"### {f['finding_id']} [{f['severity']}] {f['title']}"
           f"（置信度 {f.get('confidence')}）{mech_s}")
        ap("")
        ap(f"{f['detail']}")
        if mech.get("mechanism"):
            ap(f"> 物理机制：{mech['mechanism']}"
               + (f"（{mech['governing_equation']}）" if mech.get("governing_equation") else ""))
        ap("")
        ap("| 证据项 | 数值 | 阈值/口径 | 来源 |")
        ap("|---|---|---|---|")
        for e in f.get("evidence", []):
            dv = "（derived）" if e.get("derived") else ""
            ap(f"| {e.get('metric')} | {_num(e.get('value'))} | {e.get('threshold', '—')} | "
               f"{e.get('source', '—')}{dv} |")
        ap("")

    if _ima_render is not None and isinstance(advisory, dict):
        ap(_ima_render.render_markdown(
            advisory, heading="## 改善建议与验证计划（集成）"))
        ap("")

    # Prior-case recall chapter: appended verbatim (numbers come from the recall only)
    case_step = report.get("case_recall") or {}
    if case_step:
        if (case_chapter or {}).get("md"):
            ap(case_chapter["md"].rstrip())
        else:
            ap(f"> {(case_chapter or {}).get('disclosure') or '历史案例对照：本次未生成章节。'}")
        ap("")

    ap("## 参数稳定性总览")
    ap("")
    ap("| 参数 | 角色 | 样本 | 中位数 | CV | SPC剧集 | 漂移/天 | Cpk | 评分 |")
    ap("|---|---|---|---|---|---|---|---|---|")
    for p in report.get("parameters", []):
        dr = p.get("drift") or {}
        cap = p.get("capability") or {}
        ap(f"| {p['name']} | {'检测' if p['role'] == 'inspection' else '参数'} | {p['n']} | "
           f"{_num(p['median'])} | {_num(p.get('cv'), 6)} | {p['n_violation_points']} | "
           f"{_num(dr.get('per_day_relative'), 6)}{'（显著）' if dr.get('significant') else ''} | "
           f"{_num(cap.get('cpk'))} | {p.get('score')} |")
    ap("")

    ap("## 数据与口径")
    ap("")
    ap(f"- 数据：`{data['path']}`（{data['sha256']}）")
    ap(f"- 行数（原始/入评）：{data['n_rows_raw']} / {data['n_rows_used']}"
       + (f"（系统抽样 stride={data.get('stride')}）" if data.get("sampled") else ""))
    ap(f"- 时间列/采样间隔：{data['time_col']} / "
       f"{_num(data.get('sampling_interval_median_seconds'), 2)} s；缺失率 {data.get('missing_rate', 0):.2%}")
    prep = data.get("preprocessing")
    if isinstance(prep, dict) and prep.get("mode") == "directory_adaptive":
        primary = prep.get("selected_table") or {}
        ap(f"- 输入模式：自适应目录 `{prep.get('source_directory')}`；评分主表 `{primary.get('file')}`（{primary.get('n_rows')} 行，时间列 `{primary.get('time_column')}`）。")
        ap(f"- 逐文件来源角色/处置及 SHA-256：`{prep.get('manifest_path') or '00_input/input_manifest.json'}`")
        ap("")
        ap("| 来源文件 | 角色 | 处置 | 原因 |")
        ap("|---|---|---|---|")
        for item in prep.get("source_files", []):
            ap(f"| {item.get('relative_path')} | {item.get('role')} | {item.get('disposition')} | {item.get('reason')} |")
    elif prep:
        prep_s = prep if isinstance(prep, str) else json.dumps(prep, ensure_ascii=False)
        ap(f"- 预处理溯源：{prep_s}")
    lim = report.get("limitations") or {}
    if lim:
        ap("")
        ap("### 假设与局限（数据真值条款）")
        ap("")
        ap(f"- {lim.get('data_source')}")
        for a in lim.get("model_assumptions", []):
            ap(f"- 假设：{a}")
        for cnf in lim.get("confounders", []):
            ap(f"- 混杂因子：{cnf.get('variable')} — {cnf.get('why')}"
               f"（{'已控' if cnf.get('controlled') else '**未控**'}）")
    ap("")
    ap("---")
    ap("")
    ap(f"> 本报告由确定性统计脚本生成（零 LLM，全部数值可复算），属咨询性分析产物，"
       f"不构成参数下发指令。{report['report_id']} · "
       f"script v{report['provenance'].get('script_version')} · {report['generated_at']}")
    return "\n".join(lines)


def _infer_run_dir(report_path: str) -> str:
    """<run_dir>/line_report/stability_report.json → <run_dir>; otherwise the
    report's own directory (custom --out-dir layout)."""
    parent = os.path.dirname(os.path.abspath(report_path))
    return os.path.dirname(parent) if os.path.basename(parent) == "line_report" else parent


def _append_pipeline_event(run_dir: str, event: str, detail: dict) -> None:
    path = os.path.join(run_dir, ".pipeline_events.jsonl")
    payload = {"timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "event": event, "run_dir": run_dir, "detail": detail or {}}
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(payload, ensure_ascii=False) + "\n")


def _run_quality_gate(report_path: str, out_dir: str) -> dict | None:
    """Run the delivery gate in-process; None when it cannot be executed."""
    gate = os.path.join(os.path.dirname(os.path.abspath(__file__)), "quality_gate.mjs")
    if not os.path.isfile(gate):
        return None
    try:
        proc = subprocess.run(["node", gate, report_path, out_dir],
                              capture_output=True, text=True, timeout=120,
                              encoding="utf-8", errors="replace")
    except (OSError, subprocess.SubprocessError):
        return None
    return {"exit_code": proc.returncode, "pass": proc.returncode == 0}


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(prog="report_builder.py")
    ap.add_argument("--report", required=True)
    ap.add_argument("--charts", required=True)
    ap.add_argument("--out", default=None)
    ap.add_argument("--md", default=None,
                    help="compatibility no-op: the Markdown companion report is "
                         "written by default to <out_dir>/line_stability_report.md")
    ap.add_argument("--no-md", dest="no_md", action="store_true",
                    help="skip the Markdown companion report (debugging only; "
                         "the delivery gate requires it)")
    args = ap.parse_args(argv)
    with open(args.report, "r", encoding="utf-8") as f:
        report = json.load(f)
    with open(args.charts, "r", encoding="utf-8") as f:
        charts_data = json.load(f)
    out = args.out or os.path.join(os.path.dirname(os.path.abspath(args.report)),
                                   "line_stability_report.html")
    # Integrated advisory payload is projected next to the report by the
    # adapter (advisory_actions.json), same directory, fixed filename.
    advisory = None
    adv_path = os.path.join(os.path.dirname(os.path.abspath(args.report)),
                            "advisory_actions.json")
    if os.path.isfile(adv_path):
        try:
            with open(adv_path, "r", encoding="utf-8") as f:
                advisory = json.load(f)
        except (OSError, ValueError):
            advisory = None
    # Prior-case recall chapter, written by the analyzer step into <run_dir>/case_recall/
    case_chapter = None
    if report.get("case_recall"):
        run_dir = _infer_run_dir(args.report)
        if _case_recall is not None:
            case_chapter = {
                "md": _case_recall.chapter_md(run_dir),
                "html": _case_recall.chapter_html(run_dir),
                "disclosure": _case_recall.disclosure(run_dir),
            }
        else:
            case_chapter = {"md": None, "html": None, "disclosure": None}
    doc = build(report, charts_data, advisory=advisory, case_chapter=case_chapter)
    with open(out, "w", encoding="utf-8") as f:
        f.write(doc)
    if not args.no_md:
        # MD companion is a default deliverable (P1.4): same numbers as the
        # HTML, written next to it; --md is accepted for compatibility only
        md_path = os.path.join(os.path.dirname(os.path.abspath(out)),
                               "line_stability_report.md")
        with open(md_path, "w", encoding="utf-8") as f:
            f.write(build_markdown(report, advisory=advisory, case_chapter=case_chapter))
        print(f"[line-stability] md written {md_path}")
    check = selfcheck(out, report)
    check_path = os.path.join(os.path.dirname(out), "html_selfcheck.json")
    with open(check_path, "w", encoding="utf-8") as f:
        json.dump(check, f, ensure_ascii=False, indent=2)
    # Delivery gate: executed here so the run records a gate_done event from the
    # actual result; uninterruptible absence of node leaves the event unwritten.
    gate = _run_quality_gate(args.report, os.path.dirname(os.path.abspath(out)))
    if gate is not None:
        _append_pipeline_event(_infer_run_dir(args.report), "gate_done",
                               {"pass": gate["pass"], "exit_code": gate["exit_code"],
                                "report": os.path.abspath(args.report)})
    print(f"[line-stability] html {os.path.getsize(out)}B pass={check['pass']}")
    if not check["pass"]:
        return 3
    return 0 if gate is None or gate["pass"] else 3


if __name__ == "__main__":
    sys.exit(main())
