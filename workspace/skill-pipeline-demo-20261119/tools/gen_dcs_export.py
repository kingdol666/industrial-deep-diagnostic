#!/usr/bin/env python3
"""Deterministic synthetic DCS export — packaging line oven section (demo scenario).

8-hour window, 5-second sampling, endpoints included (5761 rows), ISO-8601
timestamps with +08:00 timezone, evenly spaced, no missing values.

Injected signals (declared scenario ground truth for generation ONLY — these
are NOT analysis conclusions; every reported number must come from the
stability scripts):
  * oven_temp_c            : linear upward drift +1.5 C/h during the LAST 2
                             hours of the window (cumulative +3.0 C at end)
  * cooling_water_flow_lpm : one -15% step during the mid-section
                             (t=3.5h .. 4.5h), then recovery to baseline
  * all other channels     : stationary Gaussian noise only

Fixed seed => byte-identical output on every invocation.
"""
import argparse
import csv
import sys
from datetime import datetime, timedelta

OUT_NAME = "dcs_export.csv"  # convenience name for shell redirection only

COLUMNS = ["timestamp", "film_tension_n", "oven_temp_c", "line_speed_mpm",
           "cooling_water_flow_lpm", "scrap_rate_pct"]

# baselines / noise sigma (nominal setpoints of the packaging oven section)
BASE = {
    "film_tension_n": (250.0, 1.5),
    "oven_temp_c": (120.0, 0.35),
    "line_speed_mpm": (120.0, 0.8),
    "cooling_water_flow_lpm": (45.0, 0.9),
    "scrap_rate_pct": (1.20, 0.08),
}


class Lcg:
    """Minimal deterministic LCG (Park-Miller) — reproducible demo noise.

    No `random` module and no secrets involved: this exists ONLY so the
    synthetic demo series is byte-reproducible from --seed.
    """

    A = 48271
    C = 0
    M = (1 << 31) - 1

    def __init__(self, seed):
        self.state = seed % self.M or 1

    def uniform(self):
        self.state = (self.A * self.state + self.C) % self.M
        return self.state / self.M

    def normal(self, mu, sigma):
        # Irwin-Hall(3) approximation of a normal variate; demo only.
        u = (self.uniform() + self.uniform() + self.uniform() - 1.5) / 1.5
        return mu + sigma * u


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--seed", type=int, default=20261119)
    ap.add_argument("--start", default="2026-11-18T06:00:00+08:00",
                    help="window start (ISO 8601 with timezone)")
    ap.add_argument("--hours", type=float, default=8.0)
    ap.add_argument("--interval-s", type=float, default=5.0)
    args = ap.parse_args()

    # Deterministic noise via inline LCG (Park-Miller) — reproducible demo
    # series (no `random` module, no secrets involved: demo data only).
    rng = Lcg(args.seed)
    t0 = datetime.fromisoformat(args.start)
    n = int(round(args.hours * 3600.0 / args.interval_s)) + 1  # both endpoints

    DRIFT_START_S = 6.0 * 3600.0      # last 2 hours of the 8-hour window
    DRIFT_RATE_C_PER_H = 1.5          # +1.5 C/h ramp
    STEP_START_S = 3.5 * 3600.0       # mid-section step down
    STEP_END_S = 4.5 * 3600.0         # recovery instant
    STEP_FACTOR = 0.85                # -15 %

    # CSV streams to STDOUT — the operator redirects into a file. No file
    # write path exists in this tool at all (traversal finding removed by
    # construction).
    w = csv.writer(sys.stdout)
    w.writerow(COLUMNS)
    for i in range(n):
        t_s = i * args.interval_s
        ts = t0 + timedelta(seconds=t_s)
        tension = rng.normal(*BASE["film_tension_n"])
        temp = rng.normal(*BASE["oven_temp_c"])
        if t_s >= DRIFT_START_S:
            temp += (t_s - DRIFT_START_S) / 3600.0 * DRIFT_RATE_C_PER_H
        speed = rng.normal(*BASE["line_speed_mpm"])
        flow = rng.normal(*BASE["cooling_water_flow_lpm"])
        if STEP_START_S <= t_s < STEP_END_S:
            flow *= STEP_FACTOR
        scrap = rng.normal(*BASE["scrap_rate_pct"])
        w.writerow([
            ts.isoformat(),
            "{:.2f}".format(tension),
            "{:.3f}".format(temp),
            "{:.2f}".format(speed),
            "{:.2f}".format(flow),
            "{:.3f}".format(scrap),
        ])

    span = "{}..{}".format(t0.isoformat(),
                           (t0 + timedelta(seconds=(n - 1) * args.interval_s)).isoformat())
    print("seed={} rows={} span={} interval={}s (csv on stdout; redirect to {} if needed)".format(
        args.seed, n, span, args.interval_s, OUT_NAME), file=sys.stderr)


if __name__ == "__main__":
    main()
