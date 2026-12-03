"""Per-parameter stability metrics: capability + Theil-Sen drift.

SPC convention matches industrial-sentinel: sigma_within = MRbar / 1.128.
Nelson judging lives in spc_adapter (sentinelcore reuse) — this module keeps
capability and drift only.
"""
from __future__ import annotations

import numpy as np
from scipy import stats

SECONDS_PER_DAY = 86400.0

# scipy.stats.theilslopes materializes ALL n*(n-1)/2 pairwise slopes at once
# (two n×n float arrays). At n=25_921 that is ~5.4 GB per array — the run
# thrashes instead of finishing. Above this cap the series is decimated on a
# deterministic integer grid (every `stride`-th point, original row indices
# kept as the time axis, so the slope stays in [unit]/original-row and the
# per-day conversion is unchanged). No randomness, no resampling, no
# reordering: identical inputs always yield identical slopes.
THEIL_SEN_MAX_POINTS = 4000


def mrbar_sigma(x: np.ndarray) -> float | None:
    """sigma estimate from mean moving range (sentinel-compatible)."""
    x = x[~np.isnan(x)]
    if len(x) < 2:
        return None
    mr = np.abs(np.diff(x))
    return float(np.mean(mr) / 1.128)


def capability(x: np.ndarray, lsl: float | None, usl: float | None) -> dict:
    """Cp/Cpk (within, MRbar sigma) and Pp/Ppk (overall sigma). None when undefined."""
    clean = x[~np.isnan(x)]
    if len(clean) < 8 or (lsl is None and usl is None):
        return {"cp": None, "cpk": None, "pp": None, "ppk": None}
    mu = float(np.mean(clean))
    s_within = mrbar_sigma(clean)
    s_overall = float(np.std(clean, ddof=1))
    if not s_within or not s_overall:
        return {"cp": None, "cpk": None, "pp": None, "ppk": None}
    cp = cpk = pp = ppk = None
    if lsl is not None and usl is not None and usl > lsl:
        cp = (usl - lsl) / (6 * s_within)
        pp = (usl - lsl) / (6 * s_overall)
    cpu = (usl - mu) / (3 * s_within) if usl is not None else None
    cpl = (mu - lsl) / (3 * s_within) if lsl is not None else None
    ppu = (usl - mu) / (3 * s_overall) if usl is not None else None
    ppl = (mu - lsl) / (3 * s_overall) if lsl is not None else None
    mins = [v for v in (cpu, cpl) if v is not None]
    minp = [v for v in (ppu, ppl) if v is not None]
    cpk = min(mins) if mins else None
    ppk = min(minp) if minp else None
    return {"cp": _r(cp), "cpk": _r(cpk), "pp": _r(pp), "ppk": _r(ppk)}


def drift(x: np.ndarray, interval_seconds: float | None) -> dict:
    """Theil-Sen slope + Mann-Kendall significance, expressed relative per day.

    Honesty gates: drift counts as significant only when BOTH
    mk_p < 0.01 AND relative drift >= 0.1%/day. A pure-noise series routinely
    passes p<0.05 on ~1000 points, and extrapolating its tiny slope to a full
    day produces absurd percentages — the materiality gate prevents that.

    Performance: when the relative slope is below the 0.1%/day materiality
    gate, Mann-Kendall is SKIPPED (its p-value cannot change the verdict) and
    mk_skipped records why — kendalltau is O(n^2) and dominated wide-table
    runs. Significance outcomes are bit-identical to always computing it.

    Series longer than THEIL_SEN_MAX_POINTS are decimated on a deterministic
    grid before the slope estimate; `theil_sen_stride` records the step so the
    report can disclose it (1 = no decimation).
    """
    clean = x[~np.isnan(x)]
    res = {"slope_per_second": None, "per_day_relative": None,
           "mk_p": None, "significant": False, "theil_sen_stride": 1}
    if len(clean) < 20:
        return res
    n = len(clean)
    t_axis = np.arange(n, dtype=float)
    stride = 1
    if n > THEIL_SEN_MAX_POINTS:
        stride = int(np.ceil(n / float(THEIL_SEN_MAX_POINTS)))
        grid = np.arange(0, n, stride)
        res["theil_points"] = int(len(grid))
        t_fit, clean_ts = t_axis[grid], clean[grid]
    else:
        t_fit, clean_ts = t_axis, clean
    res["theil_sen_stride"] = stride
    try:
        slope = stats.theilslopes(clean_ts, t_fit)[0]
    except Exception:
        return res
    if not np.isfinite(slope):
        return res
    scale = float(np.median(clean))
    if abs(scale) < 1e-12:
        scale = float(np.std(clean, ddof=1) * 4.0)
    # slope is [unit]/row; one row spans `interval_seconds`, so [unit]/s = slope/interval
    per_sec = float(slope) / (interval_seconds or 1.0)
    # slope magnitudes live around 1e-7..1e-2, so a fixed 6-decimal round would
    # zero (or misreport) small slopes — round to significant digits instead.
    res["slope_per_second"] = _r_sig(per_sec)
    if scale and np.isfinite(scale) and abs(scale) > 1e-12:
        per_day_rel = _r(abs(per_sec) * SECONDS_PER_DAY / abs(scale))
        res["per_day_relative"] = per_day_rel
    per_day_rel = res["per_day_relative"]
    if per_day_rel is None or per_day_rel < 0.001:
        # 无法过显著性双门槛的第二条 → MK 检验不改变判定，跳过并如实记录
        res["mk_skipped"] = "相对漂移低于 0.1%/天 门槛，Mann-Kendall 检验未执行"
        return res
    try:
        mk_p = float(stats.kendalltau(t_axis, clean).pvalue)
    except Exception:
        return res
    if not np.isfinite(mk_p):
        return res
    res["mk_p"] = round(mk_p, 6)
    res["significant"] = bool(mk_p < 0.01 and per_day_rel is not None
                              and per_day_rel >= 0.001)
    return res


def _r(v):
    return round(float(v), 6) if v is not None and np.isfinite(v) else None


def _r_sig(v, sig: int = 8):
    if v is None or not np.isfinite(v):
        return None
    f = float(v)
    if f == 0.0:
        return 0.0
    return float(f"{f:.{sig}g}")
