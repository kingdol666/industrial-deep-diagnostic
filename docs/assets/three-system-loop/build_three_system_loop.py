# -*- coding: utf-8 -*-
"""Build the three-system closed-loop architecture diagram (drawio + PNG preview).

Three systems: AWS (AgentWorkShop) · rag_knowledge · IDD (Industrial Deep Diagnostic)
Layout: circular closed loop, three system cards at the three corners, 3 flow arcs
(1 experience -> 2 knowledge injection -> 3 problem feedback / pilot validation),
center medallion, design-principle panel and safety-boundary footer.

Usage: python build_three_system_loop.py
Outputs:
  docs/architecture/three-system-closed-loop.drawio
  docs/assets/three-system-loop/bg-layer.svg        (debug / editable background layer)
"""
import base64
import math
import os
import urllib.parse

from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(BASE, "..", "..", ".."))
ARCH = os.path.join(ROOT, "docs", "architecture")
OUT_DRAWIO = os.path.join(ARCH, "three-system-closed-loop.drawio")
OUT_SVG = os.path.join(BASE, "bg-layer.svg")

W, H = 2000, 1400
CX, CY, R = 1000, 706, 460

# ---------------------------------------------------------------- palette
ORANGE = "#FF9F43"
ORANGE_L = "#FFC57E"
ORANGE_B = "#FFB056"
PURPLE = "#A78BFA"
PURPLE_L = "#C4B5FD"
CYAN = "#38BDF8"
CYAN_L = "#7DD3FC"
TEXT = "#C6D6E8"
TITLE = "#F2F8FF"
MUTED = "#8FA7C4"
FONT = "Microsoft YaHei"

# card rectangles (x, y, w, h) — shared by SVG layer and native cells
CARD_AWS = (730, 76, 540, 340)
CARD_RAG = (1128, 766, 540, 340)
CARD_IDD = (332, 766, 540, 340)
CARD_RECTS = [CARD_AWS, CARD_RAG, CARD_IDD]


def blend(c1, c2, t):
    def rgb(h):
        h = h.lstrip("#")
        return [int(h[i:i + 2], 16) for i in (0, 2, 4)]
    a, b = rgb(c1), rgb(c2)
    return "#%02X%02X%02X" % tuple(round(a[i] * (1 - t) + b[i] * t) for i in range(3))


# ---------------------------------------------------------------- icons
def process_icons():
    specs = [
        ("raw-aws.png", "icon-aws.png"),
        ("raw-rag.png", "icon-rag.png"),
        ("raw-idd.png", "icon-idd.png"),
        ("raw-film.png", "icon-film.png"),
    ]
    for src, dst in specs:
        im = Image.open(os.path.join(BASE, src)).convert("RGBA")
        alpha = im.getchannel("A").point(lambda v: 255 if v > 24 else 0)
        bbox = alpha.getbbox()
        im = im.crop(bbox)
        w, h = im.size
        side = int(max(w, h) * 1.12)
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(im, ((side - w) // 2, (side - h) // 2))
        canvas = canvas.resize((256, 256), Image.LANCZOS)
        canvas.save(os.path.join(BASE, dst), optimize=True)
        print("icon ->", dst, os.path.getsize(os.path.join(BASE, dst)))


def b64file(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


# ---------------------------------------------------------------- background svg
def pol(r, deg, cx=CX, cy=CY):
    a = math.radians(deg)
    return cx + r * math.cos(a), cy + r * math.sin(a)


def arc_path(r, a0, a1):
    x0, y0 = pol(r, a0)
    x1, y1 = pol(r, a1)
    large = 1 if (a1 - a0) > 180 else 0
    return "M %.1f %.1f A %s %s 0 %d 1 %.1f %.1f" % (x0, y0, r, r, large, x1, y1)


def visible_segments(pad=8):
    n = 3600
    flags = []
    for i in range(n):
        x, y = pol(R, i * 360.0 / n)
        inside = any(x0 - pad <= x <= x0 + w + pad and y0 - pad <= y <= y0 + h + pad
                     for (x0, y0, w, h) in CARD_RECTS)
        flags.append(not inside)
    start = None
    for i in range(n):
        if flags[i] and not flags[(i - 1) % n]:
            start = i
            break
    runs = []
    if start is None:
        return [(0, 360)]
    cur = None
    for k in range(n + 1):
        f = flags[(start + k) % n] if k < n else False
        if f and cur is None:
            cur = k
        if (not f) and cur is not None:
            runs.append(((start + cur) * 360.0 / n, (start + k) * 360.0 / n))
            cur = None
    return runs


def build_svg():
    runs = visible_segments()
    targets = [-23.5, 90.0, 203.5]
    picked = []
    for t in targets:
        def dist(s):
            mid = (s[0] + s[1]) / 2.0
            d = abs(mid - t) % 360
            return min(d, 360 - d)
        picked.append(min(runs, key=dist))
    arc_meta = [
        {"seg": picked[0], "grad": "g1", "c1": ORANGE_B, "c2": PURPLE, "end": PURPLE, "num": "1"},
        {"seg": picked[1], "grad": "g2", "c1": PURPLE, "c2": CYAN, "end": CYAN, "num": "2"},
        {"seg": picked[2], "grad": "g3", "c1": CYAN, "c2": ORANGE_B, "end": ORANGE_B, "num": "3"},
    ]

    s = []
    s.append('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">' % (W, H, W, H))
    # ---------- defs
    s.append("<defs>")
    s.append('<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
             '<stop offset="0" stop-color="#081625"/><stop offset="0.5" stop-color="#0B1D33"/>'
             '<stop offset="1" stop-color="#061120"/></linearGradient>')
    s.append('<radialGradient id="vignette" cx="0.5" cy="0.5" r="0.72">'
             '<stop offset="0.55" stop-color="#000000" stop-opacity="0"/>'
             '<stop offset="1" stop-color="#000000" stop-opacity="0.42"/></radialGradient>')
    s.append('<radialGradient id="glowO" cx="0.5" cy="0.5" r="0.5">'
             '<stop offset="0" stop-color="%s" stop-opacity="0.22"/>'
             '<stop offset="1" stop-color="%s" stop-opacity="0"/></radialGradient>' % (ORANGE, ORANGE))
    s.append('<radialGradient id="glowP" cx="0.5" cy="0.5" r="0.5">'
             '<stop offset="0" stop-color="%s" stop-opacity="0.24"/>'
             '<stop offset="1" stop-color="%s" stop-opacity="0"/></radialGradient>' % (PURPLE, PURPLE))
    s.append('<radialGradient id="glowC" cx="0.5" cy="0.5" r="0.5">'
             '<stop offset="0" stop-color="%s" stop-opacity="0.24"/>'
             '<stop offset="1" stop-color="%s" stop-opacity="0"/></radialGradient>' % (CYAN, CYAN))
    s.append('<radialGradient id="glowCenter" cx="0.5" cy="0.5" r="0.5">'
             '<stop offset="0" stop-color="%s" stop-opacity="0.26"/>'
             '<stop offset="0.55" stop-color="%s" stop-opacity="0.08"/>'
             '<stop offset="1" stop-color="%s" stop-opacity="0"/></radialGradient>' % (CYAN, CYAN, CYAN))
    s.append('<radialGradient id="innerDisc" cx="0.5" cy="0.5" r="0.5">'
             '<stop offset="0" stop-color="#5FA8E0" stop-opacity="0.00"/>'
             '<stop offset="0.72" stop-color="#3E7CB5" stop-opacity="0.05"/>'
             '<stop offset="1" stop-color="#3E7CB5" stop-opacity="0.13"/></radialGradient>')
    for m in arc_meta:
        a0, a1 = m["seg"]
        x0, y0 = pol(R, a0)
        x1, y1 = pol(R, a1)
        s.append('<linearGradient id="%s" gradientUnits="userSpaceOnUse" x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f">'
                 '<stop offset="0" stop-color="%s"/><stop offset="1" stop-color="%s"/></linearGradient>'
                 % (m["grad"], x0, y0, x1, y1, m["c1"], m["c2"]))
    s.append('<filter id="blur8" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="8"/></filter>')
    s.append('<filter id="blur16" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="16"/></filter>')
    s.append('<filter id="blur36" x="-45%" y="-45%" width="190%" height="190%"><feGaussianBlur stdDeviation="36"/></filter>')
    s.append('<pattern id="dots" width="46" height="46" patternUnits="userSpaceOnUse">'
             '<circle cx="4" cy="4" r="1.15" fill="#9FC3EA" opacity="0.11"/></pattern>')
    s.append("</defs>")

    # ---------- canvas
    s.append('<rect x="0" y="0" width="%d" height="%d" fill="url(#bg)"/>' % (W, H))
    s.append('<rect x="0" y="0" width="%d" height="%d" fill="url(#dots)"/>' % (W, H))
    # ambient glows
    s.append('<ellipse cx="1000" cy="230" rx="520" ry="330" fill="url(#glowO)"/>')
    s.append('<ellipse cx="1430" cy="1010" rx="470" ry="330" fill="url(#glowP)"/>')
    s.append('<ellipse cx="570" cy="1010" rx="470" ry="330" fill="url(#glowC)"/>')
    # frame
    s.append('<rect x="22" y="22" width="%d" height="%d" rx="30" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.3"/>' % (W - 44, H - 44))
    s.append('<rect x="0" y="0" width="%d" height="%d" fill="url(#vignette)"/>' % (W, H))

    # card auras
    for (rect, col) in [(CARD_AWS, ORANGE), (CARD_RAG, PURPLE), (CARD_IDD, CYAN)]:
        x, y, w, h = rect
        s.append('<rect x="%d" y="%d" width="%d" height="%d" rx="34" fill="%s" opacity="0.20" filter="url(#blur36)"/>'
                 % (x - 10, y - 10, w + 20, h + 20, col))

    # ---------- outer tick ring
    for deg in range(0, 360, 5):
        major = (deg % 15 == 0)
        r1 = 492
        r2 = 492 + (15 if major else 7)
        x0, y0 = pol(r1, deg)
        x1, y1 = pol(r2, deg)
        s.append('<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="#A9CCEA" stroke-opacity="%s" stroke-width="%s" stroke-linecap="round"/>'
                 % (x0, y0, x1, y1, "0.22" if major else "0.11", "1.4" if major else "1"))
    s.append('<circle cx="%d" cy="%d" r="482" fill="none" stroke="#9CC4E8" stroke-opacity="0.15" stroke-width="1.3" stroke-dasharray="1 9"/>' % (CX, CY))

    # ---------- ring base
    s.append('<circle cx="%d" cy="%d" r="%d" fill="url(#innerDisc)"/>' % (CX, CY, 440))
    s.append('<circle cx="%d" cy="%d" r="%d" fill="none" stroke="#16314E" stroke-opacity="0.9" stroke-width="24"/>' % (CX, CY, R))
    s.append('<circle cx="%d" cy="%d" r="%d" fill="none" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="1.2"/>' % (CX, CY, R - 15))
    s.append('<circle cx="%d" cy="%d" r="%d" fill="none" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="1.2"/>' % (CX, CY, R + 15))
    # center glows
    s.append('<circle cx="%d" cy="%d" r="185" fill="url(#glowCenter)"/>' % (CX, CY))
    s.append('<circle cx="%d" cy="%d" r="140" fill="none" stroke="#7DD3FC" stroke-opacity="0.36" stroke-width="1.7" stroke-dasharray="2.5 8"/>' % (CX, CY))
    s.append('<circle cx="%d" cy="%d" r="153" fill="none" stroke="#7DD3FC" stroke-opacity="0.12" stroke-width="1.1"/>' % (CX, CY))

    # ---------- arcs
    for m in arc_meta:
        a0, a1 = m["seg"]
        a_start = a0 + 1.0
        tip = a1 - 0.9
        dl = math.degrees(27.0 / R)
        base = tip - dl
        p = arc_path(R, a_start, base + 0.15)
        g = m["grad"]
        # glow
        s.append('<path d="%s" fill="none" stroke="url(#%s)" stroke-width="22" stroke-linecap="round" opacity="0.28" filter="url(#blur8)"/>' % (p, g))
        # main stroke
        s.append('<path d="%s" fill="none" stroke="url(#%s)" stroke-width="9.6" stroke-linecap="round"/>' % (p, g))
        # inner highlight
        p_hi = arc_path(R - 2.6, a_start, base + 0.15)
        s.append('<path d="%s" fill="none" stroke="#FFFFFF" stroke-opacity="0.26" stroke-width="1.5" stroke-linecap="round"/>' % p_hi)
        # dashed flow beads
        p_dash = arc_path(R, a_start + 1.2, base - 0.4)
        s.append('<path d="%s" fill="none" stroke="#FFFFFF" stroke-opacity="0.62" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="0.1 15"/>' % p_dash)
        # chevrons
        mid = (a0 + a1) / 2.0
        for frac in (0.30, 0.70):
            ang = a_start + (base - a_start) * frac
            if abs(ang - mid) < 15:
                continue
            x, y = pol(R, ang)
            rot = ang + 90
            s.append('<path d="M -5 -9 L 6 0 L -5 9" fill="none" stroke="#FFFFFF" stroke-opacity="0.9" stroke-width="2.6" '
                     'stroke-linecap="round" stroke-linejoin="round" transform="translate(%.1f,%.1f) rotate(%.1f)"/>' % (x, y, rot))
        # arrow head
        tx, ty = pol(R, tip)
        bx, by = pol(R, base)
        nx, ny = tx - CX, ty - CY
        nl = math.hypot(nx, ny)
        nx, ny = nx / nl, ny / nl
        hw = 14.0
        pts = [(tx, ty), (bx + nx * hw, by + ny * hw), (bx - nx * hw, by - ny * hw)]
        pts_s = " ".join("%.1f,%.1f" % p for p in pts)
        s.append('<polygon points="%s" fill="%s" opacity="0.45" filter="url(#blur8)"/>' % (pts_s, m["end"]))
        s.append('<polygon points="%s" fill="%s"/>' % (pts_s, m["end"]))
        s.append('<polygon points="%s" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="1"/>' % pts_s)
        # numbered badge
        mx, my = pol(R, mid)
        s.append('<circle cx="%.1f" cy="%.1f" r="23" fill="none" stroke="%s" stroke-opacity="0.42" stroke-width="1.3"/>' % (mx, my, m["end"]))
        s.append('<circle cx="%.1f" cy="%.1f" r="18.5" fill="#0A1829" stroke="#E9F2FC" stroke-width="2.2"/>' % (mx, my))
        s.append('<text x="%.1f" y="%.1f" text-anchor="middle" dominant-baseline="central" '
                 'font-family="Bahnschrift, Segoe UI, Microsoft YaHei, sans-serif" font-size="18.5" font-weight="700" fill="#F6FAFF">%s</text>'
                 % (mx, my + 0.5, m["num"]))
    s.append("</svg>")
    return "\n".join(s)


# ---------------------------------------------------------------- drawio xml
CELLS = []
_uid = 0


def esc(v):
    return (v.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


def nid(prefix="c"):
    global _uid
    _uid += 1
    return "%s-%d" % (prefix, _uid)


def vertex(value, style, x, y, w, h, cid=None):
    cid = cid or nid()
    CELLS.append('<mxCell id="%s" value="%s" style="%s" vertex="1" parent="1">'
                 '<mxGeometry x="%.1f" y="%.1f" width="%.1f" height="%.1f" as="geometry"/></mxCell>'
                 % (cid, esc(value), esc(style), x, y, w, h))


def rect(x, y, w, h, fill, stroke="none", sw=1.2, arc=18, grad=None, gdir="south", extra=""):
    style = ("rounded=1;absoluteArcSize=1;arcSize=%s;html=1;whiteSpace=wrap;fillColor=%s;strokeColor=%s;strokeWidth=%s;"
             % (arc, fill, stroke, sw))
    if grad:
        style += "gradientColor=%s;gradientDirection=%s;" % (grad, gdir)
    vertex("", style + extra, x, y, w, h)


def text(html, x, y, w, h, size=13.5, color=TEXT, align="left", valign="middle",
         bold=False, spacing=0, cid=None):
    style = ("text;html=1;strokeColor=none;fillColor=none;align=%s;verticalAlign=%s;whiteSpace=wrap;rounded=0;"
             "fontFamily=%s;fontSize=%s;fontColor=%s;spacing=%s;" % (align, valign, FONT, size, color, spacing))
    if bold:
        style += "fontStyle=1;"
    vertex(html, style, x, y, w, h, cid)


def image_cell(data_uri, x, y, w, h):
    vertex("", "shape=image;html=1;verticalLabelPosition=bottom;verticalAlign=top;imageAspect=1;aspect=fixed;"
                "image=%s;strokeColor=none;fillColor=none;" % data_uri, x, y, w, h)


def pill(html, x, y, w, h, fill, stroke, font_color, size=12.2, bold=True, cid=None):
    style = ("rounded=1;absoluteArcSize=1;arcSize=%s;html=1;whiteSpace=wrap;fillColor=%s;strokeColor=%s;strokeWidth=1.1;"
             "fontFamily=%s;fontSize=%s;fontColor=%s;align=center;verticalAlign=middle;spacing=0;"
             % (h // 2, fill, stroke, FONT, size, font_color))
    if bold:
        style += "fontStyle=1;"
    vertex(html, style, x, y, w, h, cid)


def build_cells(svg_b64, icons):
    CARD_FILL, CARD_GRAD, CARD_STROKE = "#112640", "#0A1628", "#2B4A6C"
    DARK = "#0C1B2E"
    CELLS.clear()

    # ---- 0. background layer (ring, ticks, arcs, badges, glows)
    vertex("", "shape=image;imageAspect=0;aspect=fixed;strokeColor=none;fillColor=none;image=%s" % svg_b64, 0, 0, W, H, cid="bg-layer")

    # ---- 1. header
    pill("R8 实机验收 · 薄膜双拉（BOPET）· 三系统协同架构", 56, 46, 372, 28,
         blend(DARK, CYAN, 0.12), blend(DARK, CYAN, 0.50), CYAN_L, size=12.0, bold=True, cid="eyebrow")
    text("三系统协同闭环", 52, 80, 640, 60, size=43, color="#F4F9FF", bold=True, cid="h1")
    text('从<span style="color:#FFB86B;font-weight:700">薄膜小试中试</span>到<span style="color:#7DD3FC;font-weight:700">量产在线诊断</span>',
         56, 140, 640, 40, size=23.5, color="#D6E4F5", bold=False, cid="h2")
    text("实验有闭环 · 经验可复用 · 诊断有依据 —— 三段分工，一个闭环", 56, 186, 640, 26,
         size=14.5, color=MUTED, cid="sub")
    pill('<span style="color:%s">●</span> 唯一可写控 · AWS 小试 / 中试' % ORANGE_B, 56, 230, 214, 34,
         blend(DARK, ORANGE, 0.12), blend(DARK, ORANGE, 0.50), "#FFD9A6", size=12.0, bold=False, cid="lg1")
    pill('<span style="color:%s">●</span> 只读知识 · rag_knowledge' % PURPLE, 282, 230, 190, 34,
         blend(DARK, PURPLE, 0.12), blend(DARK, PURPLE, 0.50), "#DDD0FF", size=12.0, bold=False, cid="lg2")
    pill('<span style="color:%s">●</span> 只读诊断 · IDD 量产线' % CYAN, 484, 230, 180, 34,
         blend(DARK, CYAN, 0.12), blend(DARK, CYAN, 0.50), "#A5E1FC", size=12.0, bold=False, cid="lg3")

    # ---- 2. design-principle panel (top-right)
    px, py, pw, ph = 1310, 44, 638, 272
    rect(px, py, pw, ph, "#0F2037", CARD_STROKE, sw=1.3, arc=20, grad="#0A1628")
    rect(px + 24, py - 2, pw - 48, 4, ORANGE_B, "none", sw=0, arc=2, grad=CYAN, gdir="east")
    text("为什么这样分工更优？", px + 26, py + 18, 420, 30, size=19, color=TITLE, bold=True)
    text("设计原则", px + pw - 150, py + 20, 124, 24, size=12.4, color=CYAN_L, align="right", bold=True)
    text("安全边界即设计 —— 把试错留在小试线，把风险挡在量产线之外", px + 26, py + 50, pw - 52, 22,
         size=12.4, color=MUTED)
    principles = [
        (ORANGE_B, "风险隔离", "量产线写控 = 质量 / 停线风险；IDD 只分析、只建议，永不下发参数"),
        (ORANGE_B, "试错最优", "小试 / 中试允许失败；AWS 用 HITL 门控闭环快速试错，负结果也沉淀"),
        (PURPLE, "知识复用", "rag_knowledge 把两端经验结构化，GHR 精准召回让量产诊断有据可依"),
        (CYAN, "闭环进化", "量产异常 → COMPETING_SET 假设 → AWS 小试验证 → 新经验回到知识库"),
    ]
    for i, (col, lead, body) in enumerate(principles):
        html = ('<div style="line-height:1.5"><span style="color:%s;font-weight:700">0%d</span>'
                '　<span style="color:#F2F8FF;font-weight:700">%s</span>　<span style="color:#C3D4E8">%s</span></div>'
                % (col, i + 1, lead, body))
        text(html, px + 26, py + 78 + i * 43, pw - 52, 40, size=13.2, color="#C3D4E8", valign="top")

    # ---- 3. flow cards
    def flow_header(x, y, w, num, title, tag, c_from, c_to, accent_text):
        rect(x, y, w, (268 if num != "2" else 136), CARD_FILL, CARD_STROKE, sw=1.3, arc=22, grad=CARD_GRAD)
        rect(x + 20, y - 2, w - 40, 4, c_from, "none", sw=0, arc=2, grad=c_to, gdir="east")
        # badge circle
        vertex(num, "ellipse;whiteSpace=wrap;html=1;aspect=fixed;fillColor=#0B1A2C;strokeColor=#E9F2FC;strokeWidth=1.8;"
                    "fontFamily=%s;fontSize=15.5;fontStyle=1;fontColor=#F5F9FF;align=center;verticalAlign=middle;spacing=0;"
               % FONT, x + 22, y + 20, 34, 34, cid="flow-num-" + num)
        text(title, x + 66, y + 18, 300, 28, size=18, color=TITLE, bold=True)
        pill(tag, x + w - 22 - 112, y + 22, 112, 24, blend(DARK, c_from, 0.14), blend(DARK, c_from, 0.55),
             accent_text, size=11.2, bold=True)

    # card 1 — experience solidification (right)
    fx, fy, fw = 1478, 400, 464
    flow_header(fx, fy, fw, "1", "经验固化 · 知识沉淀", "AWS → RAG", ORANGE_B, PURPLE, "#FFD9A6")
    lab = "#FFC57E"
    body1 = [
        ('输入｜', "试验记录 / 配方版本 / 失败方向 / 单因子效应"),
        ('动作｜', "经验卡（场景·步长·证据·标签）→ index → tags"),
        ('结果｜', "aw-industrial 可检索 → 下轮诊断直接复用"),
    ]
    for i, (k, v) in enumerate(body1):
        html = '<span style="color:%s;font-weight:700">%s</span><span style="color:#C9D8EA">%s</span>' % (lab, k, v)
        text(html, fx + 22, fy + 66 + i * 36, fw - 44, 32, size=13.0, color=TEXT)
    rect(fx + 20, fy + 206, fw - 40, 42, blend(DARK, ORANGE, 0.08), blend(DARK, ORANGE, 0.34), sw=1, arc=12)
    text('<span style="color:#FFD9A6;font-weight:700">R8</span>｜新经验入库 → GHR Top1 0.8462',
         fx + 20, fy + 206, fw - 40, 42, size=12.2, color="#FFD9A6", align="left", spacing=14)

    # card 2 — knowledge injection (bottom center)
    bx, by, bw = 660, 1194, 680
    flow_header(bx, by, bw, "2", "知识注入 · 诊断有据", "RAG → IDD", PURPLE, CYAN, "#C4B5FD")
    text('<span style="color:#C4B5FD;font-weight:700">链路｜</span>'
         '<span style="color:#C9D8EA">GHR v2 精确召回（固定 kb_scope）→ kb_doc_search → 注入诊断上下文与改善建议依据</span>',
         bx + 22, by + 54, bw - 44, 26, size=13.0)
    text('<span style="color:#C4B5FD;font-weight:700">R8｜</span>'
         '<span style="color:#C4B5FD">dieGap 0.724 · 注塑克重 0.783 · 报告入库后 Top1 0.7277 / 0.7035</span>',
         bx + 22, by + 84, bw - 44, 24, size=12.1)

    # card 3 — problem feedback / pilot validation (left)
    gx, gy, gw = 58, 400, 464
    flow_header(gx, gy, gw, "3", "问题回流 · 小试验证", "IDD → AWS", CYAN, ORANGE_B, "#A5E1FC")
    lab3 = "#9BDCFB"
    body3 = [
        ('输入｜', "量产告警 + COMPETING_SET 假设（共线因子）"),
        ('动作｜', "小试单因子试验 → recipe_trial → HITL → recipe_apply"),
        ('结果｜', "PLC 回读判定 → 新经验回填知识库 → 进入下一轮 ①"),
    ]
    for i, (k, v) in enumerate(body3):
        html = '<span style="color:%s;font-weight:700">%s</span><span style="color:#C9D8EA">%s</span>' % (lab3, k, v)
        text(html, gx + 22, gy + 66 + i * 36, gw - 44, 32, size=13.0, color=TEXT)
    rect(gx + 20, gy + 206, gw - 40, 42, blend(DARK, CYAN, 0.08), blend(DARK, CYAN, 0.34), sw=1, arc=12)
    text('<span style="color:#A5E1FC;font-weight:700">R8</span>｜16e90934 → 小试 −0.1 bar / −4.5 ℃',
         gx + 20, gy + 206, gw - 40, 42, size=12.2, color="#A5E1FC", align="left", spacing=14)

    # ---- 4. system cards
    ev_size = 12.2

    # --- AWS card
    x, y, w, h = CARD_AWS
    rect(x, y, w, h, CARD_FILL, CARD_STROKE, sw=1.4, arc=24, grad=CARD_GRAD)
    rect(x + 26, y - 2.5, w - 52, 5, ORANGE, "none", sw=0, arc=3, grad="#FFD08A", gdir="east")
    rect(x + 24, y + 22, 72, 72, blend(DARK, ORANGE, 0.22), blend(DARK, ORANGE, 0.55), sw=1.3, arc=16, grad="#101B2C")
    image_cell(icons["aws"], x + 31, y + 29, 58, 58)
    text('<span style="color:#FFB056;font-weight:800">AWS</span> · AgentWorkShop', x + 110, y + 22, 232, 28,
         size=18.2, color="#F3F8FF", bold=True)
    text("小试中试 · 试错探索与参数下发", x + 110, y + 52, 236, 24, size=13.3, color=ORANGE_L)
    pill("唯一可写控 · HITL 门控", x + w - 24 - 170, y + 26, 170, 28, blend(CARD_FILL, ORANGE, 0.16),
         blend(CARD_FILL, ORANGE, 0.55), "#FFD08A", size=11.4, bold=True)
    rect(x + 24, y + 104, w - 48, 1, "#223D5A", "none", sw=0, arc=0)
    aws_bullets = [
        ("试验编排", "recipe_trial → HITL → recipe_apply → PLC 回读校验"),
        ("自主探索", "单因子步进 · 孪生虚拟试验（twin / MPC）找规律"),
        ("实时数采", "14 DAQ 在线 · dcw_judge 15 条 judged-keep · 经验 74 条"),
        ("经验产出", "试验记录 · 配方版本 · 失败方向与回退闭环 → 交 rag 固化"),
    ]
    for i, (k, v) in enumerate(aws_bullets):
        html = ('<span style="color:%s">▸</span> <span style="color:#F2F8FF;font-weight:700">%s</span>　<span style="color:#C6D6E8">%s</span>'
                % (ORANGE_B, k, v))
        text(html, x + 24, y + 112 + i * 32, w - 48, 28, size=13.4)
    rect(x + 24, y + 274, w - 48, 46, blend(CARD_FILL, ORANGE, 0.10), blend(CARD_FILL, ORANGE, 0.36), sw=1, arc=12)
    text('<span style="color:#FFD9A6;font-weight:700">R8 实测</span>｜14/14 DAQ 在线 · 259,825 样本 · 0 丢包 · v2 12 SP 回读一致',
         x + 24, y + 274, w - 48, 46, size=ev_size, color="#FFD9A6", spacing=14)

    # --- RAG card
    x, y, w, h = CARD_RAG
    rect(x, y, w, h, CARD_FILL, CARD_STROKE, sw=1.4, arc=24, grad=CARD_GRAD)
    rect(x + 26, y - 2.5, w - 52, 5, PURPLE, "none", sw=0, arc=3, grad="#D8CCFF", gdir="east")
    rect(x + 24, y + 22, 72, 72, blend(DARK, PURPLE, 0.22), blend(DARK, PURPLE, 0.55), sw=1.3, arc=16, grad="#101B2C")
    image_cell(icons["rag"], x + 31, y + 29, 58, 58)
    text('<span style="color:#C4B5FD;font-weight:800">RAG</span> · rag_knowledge', x + 110, y + 20, 262, 30,
         size=19.5, color="#F3F8FF", bold=True)
    text("知识库 · 归类 · 解析上传 · 精确检索", x + 110, y + 52, 270, 24, size=13.3, color=PURPLE_L)
    pill("只读 · 知识桥梁", x + w - 24 - 128, y + 26, 128, 28, blend(CARD_FILL, PURPLE, 0.16),
         blend(CARD_FILL, PURPLE, 0.55), "#DDD0FF", size=11.8, bold=True)
    rect(x + 24, y + 104, w - 48, 1, "#223D5A", "none", sw=0, arc=0)
    rag_bullets = [
        ("知识入库", "MinerU 解析 → index-document（bge-m3）→ tags 归类", 13.4),
        ("精确检索", "GHR v2 分层路由 → score · confidence · abstain", 13.4),
        ("知识资产", "54 KB · 经验 90 条 · 图谱 5,214 节点 / 17,705 边 · tags 1,250", 13.0),
        ("双向复用", "向 IDD 注入机理与步长依据；向 AWS 提供历史经验与负结果", 13.4),
    ]
    for i, (k, v, fs) in enumerate(rag_bullets):
        html = ('<span style="color:%s">▸</span> <span style="color:#F2F8FF;font-weight:700">%s</span>　<span style="color:#C6D6E8">%s</span>'
                % (PURPLE, k, v))
        text(html, x + 24, y + 112 + i * 32, w - 48, 28, size=fs)
    rect(x + 24, y + 274, w - 48, 46, blend(CARD_FILL, PURPLE, 0.10), blend(CARD_FILL, PURPLE, 0.36), sw=1, arc=12)
    text('<span style="color:#DDD0FF;font-weight:700">R8 实测</span>｜专业检索 Top1 0.69–0.79 · 新文档 Top1 0.8462 · 解析 4.1 s',
         x + 24, y + 274, w - 48, 46, size=ev_size, color="#DDD0FF", spacing=14)

    # --- IDD card
    x, y, w, h = CARD_IDD
    rect(x, y, w, h, CARD_FILL, CARD_STROKE, sw=1.4, arc=24, grad=CARD_GRAD)
    rect(x + 26, y - 2.5, w - 52, 5, CYAN, "none", sw=0, arc=3, grad="#A5E8FF", gdir="east")
    rect(x + 24, y + 22, 72, 72, blend(DARK, CYAN, 0.22), blend(DARK, CYAN, 0.55), sw=1.3, arc=16, grad="#101B2C")
    image_cell(icons["idd"], x + 31, y + 29, 58, 58)
    text('<span style="color:#7DD3FC;font-weight:800">IDD</span> · 工业深度诊断', x + 110, y + 20, 240, 30,
         size=19.5, color="#F3F8FF", bold=True)
    text("量产线 · 在线分析、诊断与只读建议", x + 110, y + 52, 250, 24, size=13.3, color=CYAN_L)
    pill("纯分析 · 永不下发", x + w - 24 - 136, y + 26, 136, 28, blend(CARD_FILL, CYAN, 0.16),
         blend(CARD_FILL, CYAN, 0.55), "#A5E1FC", size=11.8, bold=True)
    rect(x + 24, y + 104, w - 48, 1, "#223D5A", "none", sw=0, arc=0)
    idd_bullets = [
        ("8 个 intent", "快筛/在线诊断/稳定性/深度诊断/DOE/经验挖掘/优化/改善建议", 13.0),
        ("在线快筛", "SPC / 多变量 / 事件聚类 → alert.json + HTML + 可续聊", 13.4),
        ("记忆与本体", "line_memory · ontology 复用 / 演进 · 结果库 322", 13.4),
        ("只读建议", "A/B/C 分级（95% CI + 回滚条款）· 永不下发参数", 13.4),
    ]
    for i, (k, v, fs) in enumerate(idd_bullets):
        html = ('<span style="color:%s">▸</span> <span style="color:#F2F8FF;font-weight:700">%s</span>　<span style="color:#C6D6E8">%s</span>'
                % (CYAN, k, v))
        text(html, x + 24, y + 112 + i * 32, w - 48, 28, size=fs)
    rect(x + 24, y + 274, w - 48, 46, blend(CARD_FILL, CYAN, 0.10), blend(CARD_FILL, CYAN, 0.36), sw=1, arc=12)
    text('<span style="color:#A5E1FC;font-weight:700">R8 实测</span>｜0881cfa1 7.3min·100 alerts｜16e90934 12.2min·121 alerts·221 行 &gt;51µm',
         x + 24, y + 274, w - 48, 46, size=11.3, color="#A5E1FC", spacing=14)

    # ---- 5. center medallion
    vertex("", "ellipse;whiteSpace=wrap;html=1;aspect=fixed;fillColor=#0F2942;gradientColor=#0A1626;gradientDirection=south;"
               "strokeColor=#58C4F2;strokeWidth=2.2;", 882, 588, 236, 236, cid="medallion")
    image_cell(icons["film"], 979, 611, 42, 42)
    text("全链条闭环", 906, 655, 188, 36, size=24.5, color="#F4F9FF", align="center", bold=True)
    text("BOPET 薄膜双拉", 906, 692, 188, 22, size=12.4, color="#9FC4E8", align="center")
    text("小试 → 中试 → 量产", 906, 716, 188, 22, size=12.4, color=CYAN_L, align="center")

    # ---- 6. footer
    rect(56, 1339, 1888, 1, "#1E3956", "none", sw=0, arc=0)
    text('<span style="color:#A9C0DA;font-weight:700">安全边界</span>　AWS 可写控仅限小试 / 中试（HITL 审批 · 配方窗 · PLC 回读 · 可回滚）｜rag_knowledge 只沉淀与检索｜IDD 只诊断与建议，永不下发参数',
         56, 1348, 1340, 26, size=12.2, color="#7E96B3")
    text("依据：三系统联调验收报告 R8（2026-12-21）· 实测数据", 1380, 1348, 564, 26, size=12.2, color="#7E96B3", align="right")


def main():
    process_icons()
    svg = build_svg()
    with open(OUT_SVG, "w", encoding="utf-8") as f:
        f.write(svg)
    svg_b64 = "data:image/svg+xml," + urllib.parse.quote(svg, safe="")
    icons = {
        "aws": "data:image/png%3Bbase64," + b64file(os.path.join(BASE, "icon-aws.png")),
        "rag": "data:image/png%3Bbase64," + b64file(os.path.join(BASE, "icon-rag.png")),
        "idd": "data:image/png%3Bbase64," + b64file(os.path.join(BASE, "icon-idd.png")),
        "film": "data:image/png%3Bbase64," + b64file(os.path.join(BASE, "icon-film.png")),
    }
    build_cells(svg_b64, icons)
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           '<mxfile host="app.diagrams.net" modified="2026-12-21T07:00:00.000Z" agent="Doubao" version="24.0.0" type="device" pages="1">\n'
           '  <diagram id="three-system-closed-loop" name="三系统协同闭环">\n'
           '    <mxGraphModel dx="0" dy="0" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" '
           'pageScale="1" pageWidth="%d" pageHeight="%d" math="0" shadow="0" background="#0A1626">\n'
           '      <root>\n        <mxCell id="0"/>\n        <mxCell id="1" parent="0"/>\n        %s\n      </root>\n'
           '    </mxGraphModel>\n  </diagram>\n</mxfile>\n' % (W, H, "\n        ".join(CELLS)))
    os.makedirs(ARCH, exist_ok=True)
    with open(OUT_DRAWIO, "w", encoding="utf-8") as f:
        f.write(xml)
    print("drawio ->", OUT_DRAWIO, os.path.getsize(OUT_DRAWIO), "bytes,", len(CELLS), "cells")


if __name__ == "__main__":
    main()