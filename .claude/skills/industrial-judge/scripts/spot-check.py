"""Read-only checks on aligned source rows. No verdicts or artifact writes."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
from statistics import fmean, stdev
import sys

import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'industrial-data-processor' / 'scripts'))
from population_stats import verified_rows


def number(value):
    try:
        return float(value)
    except (TypeError, ValueError, OverflowError):
        return np.nan


def correlation(x, y):
    if len(x) < 3 or np.ptp(x) == 0 or np.ptp(y) == 0:
        return None
    return float(np.corrcoef(x, y)[0, 1])


def check_band(sample, indices, column, lower, upper):
    lower, upper = float(lower), float(upper)
    if not (np.isfinite(lower) and np.isfinite(upper) and lower < upper):
        raise ValueError(f'{column}: expected finite LOWER < UPPER')
    if not any(column in row for row in sample):
        raise ValueError(f'Missing raw column: {column}')
    raw = np.array([number(row.get(column)) for row in sample])
    valid = np.isfinite(raw)
    values = raw[valid].tolist()
    rows = (indices[valid] + 1).tolist()
    if not values:
        raise ValueError(f'{column}: no finite raw values in population')

    def counts(lo, hi):
        # Closed interval. Original row numbers break runs at missing values
        # and gaps in the steady-state mask, even when both sides are out.
        outside = [i for i, x in zip(rows, values) if x < lo or x > hi]
        longest, length, previous, endpoints = 0, 0, None, []
        for i in outside:
            length = length + 1 if previous == i - 1 else 1
            previous = i
            if length > longest:
                longest, endpoints = length, [i - length + 1, i]
        return dict(lower=lo, upper=hi, outside_count=len(outside), longest_run=longest,
                    longest_rows_1based=endpoints)

    mean = fmean(values)
    if len(values) < 2:
        statistical = dict(status='insufficient_sample', mean=mean, sample_std=None, lower=None, upper=None,
                           outside_count=None, longest_run=None, longest_rows_1based=[])
    else:
        sd = stdev(values)
        if sd == 0:
            mean = values[0]  # keep an exactly constant series on its degenerate bounds
        statistical = dict(status='constant' if sd == 0 else 'ok', mean=mean, sample_std=sd,
                           **counts(mean - 3 * sd, mean + 3 * sd))
    return dict(column=column, n=len(values), missing=len(sample) - len(values), minimum=min(values),
                maximum=max(values), reference=counts(lower, upper), sample_3sigma=statistical)


def independently_check(sample, indices, time_key, section, pairs, bands=()):
    # Keep true timestamp gaps in steady data. A new sample number is not a clock.
    times = [datetime.fromisoformat(str(row[time_key]).strip().replace('/', '-').replace('Z', '+00:00'))
             for row in sample]
    t = np.array([(instant - times[0]).total_seconds() / 3600 for instant in times])
    if len(t) < 2 or not np.all(np.diff(t) > 0):
        raise ValueError('Invalid time axis')
    if section.get('available') is not True or section['sample_size'] != len(t):
        raise ValueError('Population unavailable or inconsistent with elapsed_trends')
    results = dict(n=len(t), span_hours=float(t[-1]), fits=0, mismatches=[], unavailable=[], differences=[], pairs=[])
    if bands:
        results['bands'] = [check_band(sample, indices, *band) for band in bands]
    columns = {}
    for key in section['columns']:
        if not any(key in row for row in sample):
            raise ValueError(f'Missing raw column: {key}')
        columns[key] = np.array([number(row.get(key)) for row in sample])

    def verify(key, source, y):
        valid = np.isfinite(y)
        x, y = t[valid], y[valid]
        if source.get('available') is not True:
            results['unavailable'].append(key)
            return
        if len(y) < 2 or len(y) != source['n']:
            results['mismatches'].append([key, 'n'])
            return
        slope = float(np.polyfit(x, y, 1)[0])
        span = float(x[-1] - x[0])
        actual = dict(slope_per_hour=slope, span_hours=span, fitted_change=slope * span,
                      endpoint_change=float(y[-1] - y[0]))
        for field, value in actual.items():
            if not np.isclose(value, source[field], rtol=1e-8, atol=1e-9):
                results['mismatches'].append([key, field, value])
        results['fits'] += 1
        if isinstance(key, list):
            results['differences'].append(dict(from_to=key, n=len(y), **actual))

    for col, values in columns.items():
        verify(col, section['columns'][col], values)
    for diff in section.get('differences', []):
        a, b = diff['from'], diff['to']
        if not diff.get('available'):
            results['unavailable'].append([a, b])
            continue
        if diff.get('operation') != 'from - to':
            raise ValueError('Unknown difference convention')
        verify([a, b], diff, columns[a] - columns[b])
    if pairs:
        from scipy.stats import rankdata
    for a, b in pairs:
        valid = np.isfinite(columns[a]) & np.isfinite(columns[b])
        x, y = columns[a][valid], columns[b][valid]
        # Both the full-pair estimates and a small systematic sample are shown.
        pick = np.linspace(0, len(x)-1, min(15, len(x)), dtype=int)
        results['pairs'].append(dict(columns=[a, b], n=len(x), pearson=correlation(x, y),
            spearman=correlation(rankdata(x), rankdata(y)), sample_pearson=correlation(x[pick], y[pick]),
            source_rows_1based=(indices[valid][pick]+1).tolist(), x=x[pick].tolist(), y=y[pick].tolist()))
    return results


def check(run, pairs, bands=()):
    out = run / '02_processed'
    load = lambda name: json.loads((out / (name + '.json')).read_bytes())
    info = load('validate_report')['statistics_input']
    population = info['population']
    if population not in ('raw', 'all', 'steady'):
        raise ValueError('Unknown statistics population')
    inputs, _, rows, steady, _ = verified_rows(run, population)
    original = (out / 'data.json').read_bytes()
    if hashlib.sha256(original).hexdigest() != inputs['data.json']:
        raise ValueError('Source data changed')
    raw = json.loads(original)
    time = inputs['time_column']
    trends = load('elapsed_trends')
    if not time or time != trends['time_column'] or len(rows) != len(raw) or any(
            r[time] != s[time] for r, s in zip(rows, raw)):
        raise ValueError('Raw and prepared timestamps differ. Align explicitly before checking.')
    if info['sample_size'] != len(steady or rows):
        raise ValueError('Statistics population size mismatch')
    # Raw values are independent of cleaning and interpolation. Report any
    # differences for the reviewer to reconcile, never impute them here.
    result = dict(source='02_processed/data.json', method='Raw OLS by elapsed hours, compare elapsed_trends.json',
                  full=independently_check(raw, np.arange(len(raw)), time, trends['full'], pairs, bands))
    if bands:
        result['band_method'] = ('Closed reference bounds and same-sample mean ± 3 sample SD (ddof=1). '
                                 'No engineering limits inferred. Runs use consecutive finite raw source rows.')
    if steady:
        pick = np.array(load('production_regime_filter')['steady_row_indices'])
        result['steady'] = independently_check([raw[i] for i in pick], pick, time, trends['steady'], pairs, bands)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', type=Path)
    parser.add_argument('--pair', action='append', nargs=2, default=[], metavar=('X', 'Y'))
    parser.add_argument('--band', action='append', nargs=3, default=[], metavar=('COLUMN', 'LOWER', 'UPPER'),
                        help='Check a closed reference band and same-sample mean ± 3 sample SD. Neither establishes engineering limits.')
    args = parser.parse_args()
    try:
        report = check(args.run, args.pair, args.band)
        print(json.dumps(report, allow_nan=False, ensure_ascii=False, separators=(',', ':')))
        if any(report.get(group, {}).get('mismatches') for group in ['full', 'steady']):
            sys.exit(1)
    except (OSError, ValueError, TypeError, KeyError, IndexError) as error:
        parser.error(str(error))
