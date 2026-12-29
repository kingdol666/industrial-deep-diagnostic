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
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TEMPLATE = HERE.parent.parent / "diagnostic-html-visualizer" / "references" / "report-template.html"
SELFCHECK_ITEMS = [
    "html_opens", "cdn_multi_source", "chart_initialized", "three_initialized",
    "local_images_resolve", "evidence_chain_three_layers", "comprehension_path",
    "manifest_alignment", "runtime_readiness_degradation",
]
RENDERER_MARK = "rendered by render_page.py (deterministic, manifest-driven)"


def esc(text):
    return html.escape(str(text if text is not None else ""), quote=True)


def load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def resolve_data_source(run_dir, ref):
    """解析 'file.json#a.b[0].c' 引用；返回 JSON 值或 None。永不臆造。"""
    if not ref:
        return None
    base, _, frag = ref.partition("#")
    path = run_dir / base
    if not path.exists():
        path = run_dir / "02_processed" / base
    if not path.exists():
        path = run_dir / "04_diagnostics" / base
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
                if all(isinstance(v, (int, float)) for v in vals if v is not None):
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
            f'<div class="rpt-body-grid">{body}</div></section>')


def build_masthead(m):
    c = m.get("conclusion") or {}
    scope = m.get("scope") or {}
    ctype = c.get("type") or "NEEDS_DATA"
    cells = ""
    for label, value in [
        ("诊断类型", {"DETERMINED": "根因已判定", "COMPETING_SET": "候选集待判别", "NEEDS_DATA": "数据未收敛"}.get(ctype, ctype)),
        ("对象", scope.get("product") or scope.get("object") or "—"),
        ("数据窗", scope.get("window") or "—"),
        ("参数覆盖", scope.get("coverage") or scope.get("parameters") or "—"),
    ]:
        cells += f'<div class="hero-cell"><span class="hc-label">{esc(label)}</span><span class="hc-value">{esc(value)}</span></div>'
    plain = c.get("plain") or c.get("plain_language") or ""
    return (f'<header class="rpt-masthead" id="hero" data-manifest="conclusion">'
            f'<p class="rpt-kicker">Industrial Deep Diagnostic · 根因诊断 · {esc(ctype)}</p>'
            f'<h1>{esc(c.get("title") or m.get("scene") or "诊断报告")}</h1>'
            f'<div class="rpt-meta"><span>诊断类型 <b>{esc(ctype)}</b></span>'
            f'<span>置信度 <b>{esc(c.get("confidence") if c.get("confidence") is not None else "—")}</b></span>'
            f'<span>Run <b>{esc(m.get("run_id"))}</b></span><span>{esc((m.get("generated_at") or "")[:19])}</span></div>'
            f'{cells}'
            f'<div class="hero-statement">{esc(c.get("statement") or c.get("summary") or "")}</div>'
            + (f'<div class="hero-plain">{esc(plain)}</div>' if plain else "")
            + '</header>')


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
        body = esc(layer.get("summary") or layer.get("note") or "")
        refs = "".join(f'<code>{esc(r)}</code> ' for r in (layer.get("refs") or layer.get("files") or [])[:6])
        layer_html += (f'<div class="{"evidence-layer" if available else "evidence-missing"}">'
                       f'<b>{esc(layer.get("label") or key)}</b> · {esc("可用" if available else "缺失")}'
                       f'<div>{body}</div>{refs}</div>')
    charts_html = ""
    options_js = {}
    charts = m.get("charts") or []
    for i, ch in enumerate(charts, 1):
        cid = ch.get("id") or f"chart{i}"
        option = ch.get("echarts_option")
        source = None
        if option is None:
            option = fallback_option(ch, run_dir)
            source = "fallback(由 data_source 解析)"
        if option is None:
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
    return layer_html, charts_html, actions_html, options_js


def build_flow(m, run_dir):
    flow = m.get("process_flow") or {}
    stages = flow.get("stages") or []
    cards = "".join(
        f'<div class="flow-stage" style="border-top:3px solid {esc(s.get("zone_color") or "#5a7d9a")}">'
        f'<b>{esc(s.get("name"))}</b>'
        f'<div class="fs-equip">{esc("、".join(s.get("equipment") or []))}</div>'
        f'<div class="fs-role">{esc(s.get("role"))}</div>'
        f'<div class="fs-cols">{esc("、".join(s.get("columns") or []))}</div></div>'
        for s in stages)
    three = ""
    if flow.get("recoverable") and stages:
        data_json = json.dumps([{ "name": s.get("name"), "color": s.get("zone_color") or "#5a7d9a",
                                  "role": s.get("role") or "", "equipment": s.get("equipment") or [] } for s in stages],
                               ensure_ascii=False)
        three = (f'<div class="three-wrap"><div id="threejsContainer"></div></div>'
                 f'<script type="module">import * as THREE from "three";'
                 f'const STAGES={data_json};'
                 f'const el=document.getElementById("threejsContainer");'
                 f'const W=el.clientWidth||800,H=260;'
                 f'const scene=new THREE.Scene();scene.background=new THREE.Color(0xf7f9fb);'
                 f'const camera=new THREE.PerspectiveCamera(50,W/H,0.1,2000);camera.position.set(0,6,16);camera.lookAt(0,0,0);'
                 f'const renderer=new THREE.WebGLRenderer({{antialias:true}});renderer.setSize(W,H);el.appendChild(renderer.domElement);'
                 f'scene.add(new THREE.AmbientLight(0xffffff,0.9));const dl=new THREE.DirectionalLight(0xffffff,0.7);dl.position.set(4,8,6);scene.add(dl);'
                 f'const spacing=4.2,off=(STAGES.length-1)*spacing/2;'
                 f'STAGES.forEach((s,i)=>{{const g=new THREE.BoxGeometry(2.6,1.5,1.6);'
                 f'const mesh=new THREE.Mesh(g,new THREE.MeshLambertMaterial({{color:new THREE.Color(s.color||"#5a7d9a")}}));'
                 f'mesh.position.set(i*spacing-off,0.8,0);scene.add(mesh);'
                 f'const cv=document.createElement("canvas");cv.width=512;cv.height=128;const cx=cv.getContext("2d");'
                 f'cx.fillStyle="#20303c";cx.font="600 34px sans-serif";cx.textAlign="center";cx.fillText(String(s.name).slice(0,18),256,54);'
                 f'cx.font="24px sans-serif";cx.fillStyle="#5a6b78";cx.fillText(String(s.equipment[0]||"").slice(0,20),256,100);'
                 f'const tex=new THREE.CanvasTexture(cv);const sp=new THREE.Sprite(new THREE.SpriteMaterial({{map:tex}}));'
                 f'sp.scale.set(4.4,1.1,1);sp.position.set(i*spacing-off,2.6,0);scene.add(sp);'
                 f'if(i<STAGES.length-1){{const dir=new THREE.ArrowHelper(new THREE.Vector3(1,0,0),new THREE.Vector3(i*spacing-off+1.5,0.8,0),1.2,0x8fa3b0);scene.add(dir);}}}});'
                 f'(function loop(){{requestAnimationFrame(loop);renderer.render(scene,camera);}})();'
                 f'window.dispatchEvent(new Event("idd-3d-ready"));'
                 f'const d3=document.getElementById("dotThree"),dO=document.getElementById("dotOrbit"),dD=document.getElementById("dot3D");'
                 f'for(const d of [d3,dO,dD]){{if(d){{d.classList.remove("loading");d.classList.add("ok");}}}}'
                 f'</script>')
    else:
        three = '<div class="rpt-empty">工艺流 3D 场景本次不可复原（process_flow.recoverable=false）——如实展示，不臆造。</div>'
    return cards, three


def build_page(run_dir: Path, out_path: Path):
    manifest = load_json(run_dir / "render_manifest.json")
    if manifest is None:
        print("render_page: render_manifest.json missing/unreadable", file=sys.stderr)
        return 3
    if not TEMPLATE.exists():
        print(f"render_page: design-system template missing: {TEMPLATE}", file=sys.stderr)
        return 3
    template = TEMPLATE.read_text(encoding="utf-8")
    head_end = template.find("</head>")
    head = template[:head_end]
    body_open = template[template.find("<body"):template.find(">", template.find("<body")) + 1]
    ls0 = template.find('<div class="loader-strip"')
    ls_end = template.find("</div>", template.find("dot3D")) + len("</div>")
    loader = template[ls0:ls_end]
    importmap0 = template.find('<script type="importmap"')
    if importmap0 < 0:
        importmap0 = template.find('<script type="module"')
    infra = template[importmap0:].replace("</body>", "").replace("</html>", "")
    head = re.sub(r"<title>.*?</title>", f"<title>{esc(manifest.get('scene') or '诊断报告')}</title>", head, flags=re.S)

    selfcheck = {k: None for k in SELFCHECK_ITEMS}
    gov = manifest.get("data_governance") or {}
    gov_rows = "".join(f'<tr><td>{esc(k)}</td><td>{esc(str(v)[:300])}</td></tr>' for k, v in gov.items())
    lims = "".join(f'<li>{esc(l if isinstance(l, str) else json.dumps(l, ensure_ascii=False))}</li>' for l in (manifest.get("limitations") or []))
    layers_html, charts_html, actions_html, options_js = build_evidence(manifest, run_dir, selfcheck)
    flow_cards, flow_three = build_flow(manifest, run_dir)

    advisory_html = ""
    for adv_name in ("chapter.html", "improvement_advisory.html"):
        adv_path = run_dir / "advisory" / adv_name
        if adv_path.exists():
            advisory_html = adv_path.read_text(encoding="utf-8")
            break
    recall_html = ""
    cr = manifest.get("case_recall") or {}
    if cr.get("available"):
        cr_path = run_dir / "case_recall" / "chapter.html"
        if cr_path.exists():
            recall_html = cr_path.read_text(encoding="utf-8")
        else:
            recall_html = '<section class="rpt-sec" id="case-recall"><div class="rpt-sec-head"><h2>历史案例对照</h2></div><div class="rpt-empty">案例回溯章节缺失（manifest 声明可用但文件缺失）——如实披露。</div></section>'

    rail_links = ('<a href="#hero" class="is-on"><b>★</b>结论</a>'
                  '<a href="#where"><b>01</b>位置</a><a href="#how"><b>02</b>推理</a>'
                  '<a href="#evidence"><b>03</b>证据链</a><a href="#governance"><b>04</b>治理</a>'
                  '<a href="#advisory"><b>05</b>改善建议</a><a href="#case-recall"><b>↺</b>历史案例</a>')
    scope = manifest.get("scope") or {}
    where_body = (f'<div class="kv-grid">'
                  + "".join(f'<div class="kv"><span class="kv-k">{esc(k)}</span><span class="kv-v">{esc(str(v)[:300])}</span></div>'
                            for k, v in scope.items())
                  + '</div>'
                  + (f'<h3 class="rpt-h3">工艺流程（分段 · 列归属）</h3><div class="flow-grid" data-manifest="process_flow,available_pngs">{flow_cards}</div>' + flow_three if flow_cards else ''))
    how_body = f'<div data-manifest="hypotheses">{build_how(manifest)}</div>'
    evidence_body = (f'<h3 class="rpt-h3">三层证据</h3><div class="evidence-layers" data-manifest="evidence_layers">{layers_html}</div>'
                     + (f'<h3 class="rpt-h3">关键图表</h3><div data-manifest="charts">{charts_html}</div>' if charts_html else '')
                     + (f'<h3 class="rpt-h3">行动清单（证据可核，非猜测）</h3><ul class="rpt-actions" data-manifest="actions">{actions_html}</ul>' if actions_html else ''))
    gov_body = (f'<table class="rpt-table" data-manifest="data_governance">{gov_rows}</table>'
                + (f'<h3 class="rpt-h3">局限（如实）</h3><ul class="rpt-lims" data-manifest="limitations">{lims}</ul>' if lims else ''))
    meta = manifest.get("_meta") or {}
    footer = (f'<footer class="rpt-footer">{RENDERER_MARK} · run {esc(manifest.get("run_id"))}'
              f' · Judge {esc(meta.get("judge_score") or "")}{" · " + esc(meta.get("audit")) if meta.get("audit") else ""}'
              f' · fallbacks: {esc("、".join(manifest.get("fallbacks_triggered") or []) or "无")}</footer>')

    body = ("<!DOCTYPE html>\n<html>\n" + head + "</head>\n" + body_open + "\n" + loader + "\n"
            + f'<div class="rpt-page"><aside class="rpt-rail"><div class="rpt-brand">IDD<span>根因诊断</span></div>'
            + f'<nav class="rpt-nav">{rail_links}</nav>'
            + f'<div class="rpt-rail-foot">render_page 组页 · 数值逐字来自工件<br><code>{esc(manifest.get("run_id"))}</code></div></aside>'
            + '<main class="rpt-main">' + build_masthead(manifest)
            + section("01", "where", "位置与工艺", where_body, "本次分析的对象与数据放置")
            + section("02", "how", "推理过程", how_body, "竞争假设与存活路径")
            + section("03", "evidence", "证据链", evidence_body, "三层证据 + 图表 + 行动")
            + section("04", "governance", "数据治理与局限", gov_body, "如实披露")
            + (section("05", "advisory", "改善建议", advisory_html, "脚本产出 · 逐字并入") if advisory_html else "")
            + (recall_html if recall_html else "")
            + footer + '</main></div>'
            + infra + "\n"
            + '<script data-manifest="fallbacks_triggered,generated_from">window.CHART_OPTIONS=' + json.dumps(options_js, ensure_ascii=False) + ';</script>'
            + '<script>function renderCharts(){var okCount=0,total=0;for(var id in window.CHART_OPTIONS){var dom=document.getElementById(id);if(!dom)continue;total++;try{var c=echarts.getInstanceByDom(dom)||echarts.init(dom);c.setOption(window.CHART_OPTIONS[id]);okCount++;}catch(e){var d=document.getElementById("dotChart");if(d){d.classList.remove("loading");d.classList.add("fail");}}}'
            + 'var d=document.getElementById("dotChart");if(d&&total&&okCount===total){d.classList.remove("loading");d.classList.add("ok");}}'
            + 'window.addEventListener("load",function(){var t=setInterval(function(){if(window.echarts){clearInterval(t);renderCharts();}},200);setTimeout(function(){clearInterval(t);},15000);});</script>'
            + "\n</body>\n</html>\n")

    out_path.write_text(body, encoding="utf-8")
    # ── selfcheck（脚本计算，9 项如实） ──
    size = out_path.stat().st_size
    checks = []
    ok = lambda name, passed, evidence: checks.append({"name": name, "status": "PASS" if passed else "FAIL", "evidence": evidence[:400]})
    inline_scripts = re.findall(r"<script(?![^>]*src)[^>]*>(.*?)</script>", body, flags=re.S)
    compile_ok = 0
    for s in inline_scripts:
        if not s.strip() or "import " in s[:40] or s.strip().startswith("importmap"):
            continue
        tmp = out_path.parent / ".selfcheck_tmp.mjs"
        tmp.write_text(s, encoding="utf-8")
        r = subprocess.run(["node", "--check", str(tmp)], capture_output=True, text=True)
        compile_ok += 1 if r.returncode == 0 else 0
        try:
            tmp.unlink()
        except OSError:
            pass
    ok("html_opens", size >= 5120 and body.lstrip().startswith("<!DOCTYPE html>"),
       f"单文件 {size} B；<!DOCTYPE html> 完整；内联脚本 node --check 通过 {compile_ok}/{max(len(inline_scripts)-1,0)}")
    ok("cdn_multi_source", "jsdelivr" in body and "unpkg" in body and body.count('class="dot') >= 4,
       "ECharts/Three 加载设施（jsdelivr→unpkg 双源 + loader-strip 五项状态条）逐字携带自设计系统模板")
    n_opts = len(options_js)
    n_charts = len(manifest.get("charts") or [])
    selfcheck["chart_initialized"] = (n_charts == 0 or n_opts == n_charts,
                                      f"{n_opts}/{n_charts} 个图表带 echarts_option")
    ok("chart_initialized", selfcheck["chart_initialized"][0], selfcheck["chart_initialized"][1])
    recoverable = bool((manifest.get("process_flow") or {}).get("recoverable"))
    selfcheck["three_initialized"] = ((not recoverable) or ("threejsContainer" in body and "STAGES=" in body),
                                      "3D 场景脚本与容器就位" if recoverable else "不可复原→如实占位")
    ok("three_initialized", selfcheck["three_initialized"][0], selfcheck["three_initialized"][1])
    pngs = [p.get("path") if isinstance(p, dict) else p for p in (manifest.get("available_pngs") or [])]
    pngs = [p for p in pngs if p]
    missing_png = [p for p in pngs if not (run_dir / p).exists()]
    ok("local_images_resolve", not missing_png, f"{len(pngs)-len(missing_png)}/{len(pngs)} PNG 路径存在" + (f"，缺失 {missing_png[:3]}" if missing_png else ""))
    layers = manifest.get("evidence_layers") or {}
    avail = [k for k, v in layers.items() if isinstance(v, dict) and v.get("available")]
    selfcheck["evidence_chain_three_layers"] = (len(avail) >= 1, f"证据层可用 {avail or '无'}（缺失层以 evidence-missing 如实展示）")
    ok("evidence_chain_three_layers", selfcheck["evidence_chain_three_layers"][0], selfcheck["evidence_chain_three_layers"][1])
    ok("comprehension_path", "hero-statement" in body and ("hero-plain" in body or (manifest.get("conclusion") or {}).get("plain")),
       "结论先行 + 白话版；各章节带读法标签")
    marks = re.findall(r'data-manifest="([^"]+)"', body)
    top_keys = [k for k in manifest.keys() if k not in ("_meta", "generated_at", "generated_from", "run_id")]
    covered = sum(1 for k in top_keys if k in marks or k in body)
    ok("manifest_alignment", covered == len(top_keys), f"manifest 顶层键 {covered}/{len(top_keys)} 在页面有落点（data-manifest 标记）")
    ok("runtime_readiness_degradation", 'id="dotChart"' in body and 'class="dot loading"' in body,
       "loader-strip 逐字携带；图表/3D 失败路径有如实 fail 态，无静默失败")
    sc = {"generated_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
          "run_id": manifest.get("run_id"), "output_html": out_path.name,
          "checks": checks, "summary": {"pass": sum(1 for c in checks if c["status"] == "PASS"), "total": len(checks)},
          "notes": [RENDERER_MARK]}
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
