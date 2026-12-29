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


def resolve_option(value, run_dir):
    """Insert exact series/axis values from the current run without LLM transcription."""
    if isinstance(value, dict):
        if set(value) == {"$ref"}:
            data = resolve_data_source(run_dir, value["$ref"])
            if data is None:
                raise ValueError("unresolved chart reference")
            return data
        return {k: resolve_option(v, run_dir) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve_option(v, run_dir) for v in value]
    return value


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


def build_masthead(m):
    c = m.get("conclusion") or {}
    scope = m.get("scope") or {}
    ctype = c.get("type") or "NEEDS_DATA"
    layers = m.get("evidence_layers") or {}
    stat = layers.get("statistical") or {}
    physics = layers.get("physics") or {}
    action = next(iter(m.get("actions") or []), "")
    excluded = [h for h in m.get("hypotheses") or [] if h.get("status") == "excluded"]
    cells = ""
    for label, value, detail in [
        ("统计证据", stat.get("strongest_signal") or stat.get("summary") or "未报告定量信号", stat.get("note")),
        ("已排除", "、".join(h.get("name") or h.get("id", "") for h in excluded) or "未排除候选",
         excluded[0].get("exclusion_reason") if excluded else ""),
        ("物理机制", physics.get("summary") or physics.get("chain_steps") or "尚待验证", physics.get("spatial_consistency")),
        ("推荐动作", (action.get("action") if isinstance(action, dict) else action) or "未提出操作建议",
         action.get("expected") if isinstance(action, dict) else ""),
    ]:
        cells += (f'<div class="key-cell"><div class="kl">{label}</div><div class="kv">{esc(display(value))}</div>'
                  f'<div class="kd">{esc(display(detail))}</div></div>')
    finding = c.get("primary_finding") or c.get("statement") or c.get("summary")
    score = c.get("judge_score", (m.get("_meta") or {}).get("judge_score"))
    cap = c.get("confidence_ceiling")
    plain = c.get("plain") or c.get("plain_language") or ""
    return (f'<header class="rpt-masthead" id="hero" data-manifest="conclusion">'
            f'<p class="rpt-kicker">Industrial Deep Diagnostic · 根因诊断 · {esc(ctype)}</p>'
            f'<h1>{esc(c.get("title") or m.get("scene") or scope.get("line") or "诊断报告")}</h1>'
            f'<div class="rpt-meta" data-manifest="scope"><span>诊断类型 <b>{esc(ctype)}</b></span>'
            + "".join(f'<span>{k} <b>{esc(v)}</b></span>' for k, v in (
                ("Judge", score), ("样本", scope.get("sample_size")), ("产品", scope.get("product")),
                ("异常位置", scope.get("anomaly_stage")), ("数据窗", scope.get("window"))) if v is not None)
            + f'<span>Run <b>{esc(m.get("run_id"))}</b></span></div>'
            + f'<div class="rpt-verdict"><blockquote><strong class="hero-statement">{esc(finding)}</strong>'
            + (f'<div class="hero-plain">{esc(plain)}</div>' if plain else "")
            + f'</blockquote><div class="rpt-seal"><div class="rpt-seal-in"><div class="rpt-seal-num">{esc(c.get("confidence"))}</div>'
            + f'<div class="rpt-seal-grade">{esc(ctype)}</div>'
            + (f'<div class="rpt-seal-cap">置信度上限 {esc(cap)}</div>' if cap is not None else "")
            + f'</div></div></div><div class="key-findings">{cells}</div>'
            + '<p class="caption">依次查看异常位置、候选原因、证据链和验证建议。</p></header>')


def build_how(m):
    parts = []
    for h in m.get("hypotheses") or []:
        status = h.get("status") or "unknown"
        conf = h.get("confidence")
        ceiling = h.get("confidence_ceiling")
        stats = h.get("stats") or {}
        stats_lines = "".join(f'<div class="ea-stat"><b>{esc(k)}</b> {esc(str(v)[:240])}</div>' for k, v in list(stats.items())[:4])
        parts.append(
            f'<article class="evidence-article">'
            f'<div class="ea-type {"primary" if status == "surviving" else ""}">{esc(h.get("chain_quality") or status)} · {esc(status)}</div>'
            f'<h4>{esc(h.get("id"))} {esc(h.get("name"))}</h4>'
            f'<div class="ea-body">{esc(h.get("summary") or "")}</div>'
            + (f'<div class="physics-chain">{esc(display(h["physics_chain"]))}</div>' if h.get("physics_chain") else "")
            + (f'<p>判别依据 · {esc(h["exclusion_reason"])}</p>' if h.get("exclusion_reason") else "")
            + stats_lines
            + (f'<div class="ea-conf">置信度 {esc(conf)}{f"（上限 {esc(ceiling)}）" if ceiling is not None else ""}</div>' if conf is not None else "")
            + '</article>')
    return "".join(parts) or '<div class="rpt-empty">本次无假设条目。</div>'


def build_evidence(m, run_dir, selfcheck):
    layers = m.get("evidence_layers") or {}
    layer_html = ""
    for key, layer in layers.items():
        if not isinstance(layer, dict):
            continue
        available = layer.get("available")
        body = esc(display(layer.get("summary") or layer.get("note") or layer.get("strongest_signal")
                           or layer.get("chain_steps") or layer.get("excluded_or_weakened")))
        refs = "".join(f'<code>{esc(r)}</code> ' for r in (layer.get("refs") or layer.get("sources") or layer.get("files") or [])[:6])
        layer_html += (f'<div class="{"evidence-layer" if available else "evidence-missing"}">'
                       f'<b>{esc(layer.get("label") or key)}</b> · {esc("可用" if available else "缺失")}'
                       f'<div>{body}</div>{refs}</div>')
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
        if not isinstance(option, dict) or not option.get("series") or cid in options_js:
            selfcheck["chart_initialized"] = (False, f"{cid} 无 echarts_option 且 data_source 无法解析")
            charts_html += (f'<div class="chart-panel"><div class="chart-panel-header"><span class="cp-num">图 {i}</span>'
                            f'<strong>{esc(ch.get("title"))}</strong></div>'
                            f'<div class="chart-reading"><span class="cr-label">数据</span><span class="cr-text">{esc(ch.get("data_source"))}（渲染器无法解析为图表，待补 echarts_option）</span></div></div>')
            continue
        options_js[cid] = option
        reading = ch.get("reading") or []
        r_html = ""
        labels = ["看到什么", "说明什么", "为什么重要"]
        for j, line in enumerate(reading[:3]):
            r_html += f'<span class="cr-label">{labels[j] if j < 3 else ""}</span><span class="cr-text">{esc(line)}</span>'
        charts_html += (f'<div class="chart-panel"><div class="chart-panel-header"><span class="cp-num">图 {i}</span>'
                        f'<strong>{esc(ch.get("title"))}</strong></div>'
                        f'<div class="chart-canvas" id="{esc(cid)}"></div>'
                        f'<div class="chart-reading">{r_html}</div></div>')
    actions = m.get("actions") or []
    actions_html = '<ul class="rpt-actions">' + "".join(
        f'<li>{esc(a.get("action") if isinstance(a, dict) else a)}</li>' for a in actions) + '</ul>' if actions else ""
    # Reuse original plots for static evidence (including offline viewing).
    figures = []
    for item in m.get("available_pngs") or []:
        entry = item if isinstance(item, dict) else {"path": item}
        path = str(entry.get("path") or "").replace("\\", "/")
        if not path.startswith("03_figures/") or not (run_dir / path).resolve().is_relative_to(run_dir):
            continue
        purpose = entry.get("purpose") or Path(path).stem
        figures.append(f'<figure><img loading="lazy" style="max-width:100%" src="{esc(path)}" alt="{esc(purpose)}" '
                       f'onerror="this.alt=\'原图不可用，请核对附件\'"><figcaption>{esc(purpose)}</figcaption></figure>')
    layer_html += '<div data-manifest="available_pngs">' + "".join(figures) + '</div>'
    return layer_html, charts_html, actions_html, options_js


def build_flow(m, template):
    flow = m.get("process_flow") or {}
    stages = flow.get("stages") or []
    cards = "".join(
        f'<div class="flow-stage" style="border-top:3px solid {esc(s.get("zone_color") or "#5a7d9a")}">'
        f'<b>{esc(s.get("name"))}</b>'
        f'<div class="fs-equip">{esc(display(s.get("equipment") or s.get("equipment_range")))}</div>'
        f'<div class="fs-role">{esc(s.get("role"))}</div>'
        f'<div class="fs-cols">{esc(display(s.get("columns")))}</div></div>'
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
const radius=Math.max(10, (offset+2)*2.45/Math.max(camera.aspect,0.1));
scene.fog=null;controls.maxDistance=radius*3;camera.far=radius*4;
camera.position.set(0,3,radius);camera.updateProjectionMatrix();controls.update();
STAGES.forEach((s,i)=>{
  const x=i*spacing-offset;
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(2.5,1.4,1.6),
    new THREE.MeshLambertMaterial({color:s.zone_color||'#5a7d9a'}));
  mesh.position.set(x,0,0);scene.add(mesh);
  const cv=document.createElement('canvas');cv.width=512;cv.height=128;
  const cx=cv.getContext('2d');cx.fillStyle='#20303c';cx.font='600 36px sans-serif';
  cx.textAlign='center';cx.fillText(String(s.name||''),256,76,500);
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(cv)}));
  sp.scale.set(3.5,0.88,1);sp.position.set(x,1.4,0);scene.add(sp);
  if(i+1<STAGES.length)scene.add(new THREE.ArrowHelper(new THREE.Vector3(1,0,0),
    new THREE.Vector3(x+1.25,0,0),1.1,0x8fa3b0));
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
    return cards, '<div class="threejs-stage" id="threejsContainer"></div>' + module.replace("__STAGES__", json_script(stages))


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
      chart.setOption(option);
      if(echarts.getInstanceByDom(dom))n++;
      window.addEventListener('resize',()=>chart.resize());
    }catch{dom.textContent='交互图不可用，请参看原图和图解。';}
  }
  m('dotChart',n>0 && n===Object.keys(options).length);
  if(!n)document.getElementById('chartFallback').hidden=false;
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

    selfcheck = {k: None for k in SELFCHECK_ITEMS}
    gov = manifest.get("data_governance") or {}
    gov_rows = "".join(f'<tr><td>{esc(k)}</td><td>{esc(str(v)[:300])}</td></tr>' for k, v in gov.items())
    limitations = manifest.get("limitations") or []
    if isinstance(limitations, str):
        limitations = [limitations]
    lims = "".join(f'<li>{esc(l if isinstance(l, str) else json.dumps(l, ensure_ascii=False))}</li>' for l in limitations)
    layers_html, charts_html, actions_html, options_js = build_evidence(manifest, run_dir, selfcheck)
    flow_cards, flow_three = build_flow(manifest, template)
    if not (manifest.get("process_flow") or {}).get("recoverable") or not flow_cards:
        loader = re.sub(r'class="dot loading" id="dot(Three|Orbit|3D)"', r'class="dot" title="未启用" id="dot\1"', loader)
    chapters, chapters_ok = build_chapters(manifest, run_dir)
    rail_links = ('<a href="#hero" class="is-on"><b>★</b>结论</a>'
                  '<a href="#where"><b>01</b>位置</a><a href="#how"><b>02</b>推理</a>'
                  '<a href="#evidence"><b>03</b>证据链</a><a href="#governance"><b>04</b>治理</a>'
                  '<a href="#advisory"><b>05</b>改善建议</a><a href="#case-recall"><b>↺</b>历史案例</a>')
    scope = manifest.get("scope") or {}
    where_body = (f'<div class="kv-grid">'
                  + "".join(f'<div class="kv"><span class="kv-k">{esc(k)}</span><span class="kv-v">{esc(str(v)[:300])}</span></div>'
                            for k, v in scope.items())
                  + '</div>'
                  + (f'<h3 class="rpt-h3">工艺流程（分段 · 列归属）</h3><div class="flow-grid" data-manifest="process_flow">{flow_cards}</div>' + flow_three))
    how_body = f'<div data-manifest="hypotheses">{build_how(manifest)}</div>'
    evidence_body = (f'<h3 class="rpt-h3">三层证据</h3><div class="evidence-layers" data-manifest="evidence_layers">{layers_html}</div>'
                     + (f'<h3 class="rpt-h3">关键图表</h3><div data-manifest="charts">{charts_html}</div>' if charts_html else '')
                     + (f'<h3 class="rpt-h3">行动清单（证据可核，非猜测）</h3><div data-manifest="actions">{actions_html}</div>' if actions_html else ''))
    gov_body = (f'<table class="rpt-table" data-manifest="data_governance">{gov_rows}</table>'
                + (f'<h3 class="rpt-h3">局限（如实）</h3><ul class="rpt-lims" data-manifest="limitations">{lims}</ul>' if lims else ''))
    meta = manifest.get("_meta") or {}
    footer = (f'<footer class="rpt-footer" data-manifest="fallbacks_triggered">作业 {esc(manifest.get("run_id"))}'
              + (f' · 审核 {esc(meta.get("audit"))}' if meta.get("audit") else "")
              + f' · 降级项 {esc(display(manifest.get("fallbacks_triggered")) or "无")}</footer>')

    body = (head + "</head>\n" + body_open + "\n" + loader + f"\n<!-- {RENDERER_MARK} -->\n"
            + f'<div class="rpt-page"><aside class="rpt-rail"><div class="rpt-brand">IDD<span>根因诊断</span></div>'
            + f'<nav class="rpt-nav">{rail_links}</nav>'
            + f'<div class="rpt-rail-foot">本次诊断记录<br><code>{esc(manifest.get("run_id"))}</code></div></aside>'
            + '<main class="rpt-main">' + build_masthead(manifest)
            + section("01", "where", "位置与工艺", where_body, "分析范围和异常位置")
            + section("02", "how", "推理过程", how_body, "候选原因与判别依据")
            + section("03", "evidence", "证据链", evidence_body, "三层证据 + 图表 + 行动")
            + section("04", "governance", "数据治理与局限", gov_body, "如实披露")
            + chapters + footer + '</main></div>'
            + '<p id="chartFallback" role="status" hidden>交互图加载失败，请参看原图和图解。</p>'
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
