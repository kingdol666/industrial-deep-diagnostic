"""Descriptive OLS against measured elapsed time. CLI reads a verified run only."""
import argparse
from datetime import datetime
import json
import math
from pathlib import Path
import re
import sys


def _hours(rows, column):
    if not column:
        raise ValueError('missing_time_column')
    times = []
    for row in rows:
        text = str(row.get(column) or '').strip().replace('/', '-')
        # Never interpret a sample number, Excel serial, or ambiguous epoch as time.
        if not re.match(r'^\d{4}-\d\d-\d\d(?:[T ]|$)', text):
            raise ValueError('unparsed_timestamp')
        try:
            times.append(datetime.fromisoformat(text.replace('Z', '+00:00')))
            if len(times) > 1 and times[-1] <= times[-2]:
                raise ValueError('non_increasing_time')
        except TypeError as exc:
            raise ValueError('mixed_timezones') from exc
    if len(times) < 2:
        raise ValueError('insufficient_timestamps')
    return [(t - times[0]).total_seconds() / 3600 for t in times]


def _fit(hours, rows, unit, left, right=None):
    x, y = [], []
    for t, row in zip(hours, rows):
        try:
            value = float(row[left])
            if right is not None:
                value -= float(row[right])
        except (KeyError, ValueError, TypeError, OverflowError):
            continue
        if math.isfinite(value):
            x.append(t)
            y.append(value)
    result = dict(available=False, unit=unit, n=len(x))
    if len(x) < 2 or x[-1] <= x[0]:
        return dict(result, reason='insufficient_valid_points')
    try:
        mx, my = math.fsum(x) / len(x), math.fsum(y) / len(y)
        cov = math.fsum((a - mx) * (b - my) for a, b in zip(x, y))
        slope = cov / math.fsum((a - mx) ** 2 for a in x)
        span = x[-1] - x[0]
        metrics = dict(mean=my, span_hours=span, slope_per_hour=slope,
                       fitted_change=slope * span, endpoint_change=y[-1] - y[0])
        if all(map(math.isfinite, metrics.values())):
            return dict(result, available=True, **metrics)
    except (ArithmeticError, ValueError):
        pass
    return dict(result, reason='nonfinite_fit')


def _formula(left, right, text):
    return bool(re.search(r'(?<!\w)' + re.escape(left) + r'\s*-\s*' + re.escape(right) + r'(?!\w)', text))


def _pairs(ontology, signals, explicit):
    pairs = {}
    for rel in ontology.get('relationships') or []:
        if not isinstance(rel, dict) or rel.get('type') != 'physical':
            continue
        left, right = rel.get('from'), rel.get('to')
        if not isinstance(left, str) or not isinstance(right, str) or left == right:
            continue
        text = ' '.join(str(rel.get(k, '')) for k in ('mechanism', 'governing_equation')).replace('−', '-')
        formula = _formula(left, right, text)
        pressure = re.search(r'[Δ∆]\s*P\b|压差|pressure (?:drop|difference)', text, re.I)
        if not formula and not pressure:
            continue
        before, after = signals.get(left, {}), signals.get(right, {})
        directed = (re.search(r'前|入口|before|upstream|inlet', str(before.get('name')), re.I)
                    and re.search(r'后|出口|after|downstream|outlet', str(after.get('name')), re.I))
        valid = rel.get('direction') == 'forward' and (formula or directed) and not _formula(right, left, text)
        pairs[left, right] = ('ontology', valid)
    for left, right in explicit:
        pairs[left, right] = ('explicit', left != right)
    return pairs


def _differences(pairs, signals, columns, hours, rows):
    for (left, right), (origin, directed) in pairs.items():
        pair = {'from': left, 'to': right, 'operation': 'from - to', 'origin': origin, 'available': False}
        unit = signals.get(left, {}).get('unit')
        if left not in columns or right not in columns:
            yield dict(pair, reason='missing_channel')
        elif not directed:
            yield dict(pair, reason='unclear_direction')
        elif (not isinstance(unit, str) or unit.strip().lower() in ('', '-', 'unknown', 'n/a', '未知')
              or unit != signals.get(right, {}).get('unit')):
            yield dict(pair, reason='incompatible_units')
        else:
            yield {**pair, **_fit(hours, rows, unit, left, right)}


def elapsed_trends(run, inputs, rows, steady, gaps, differences=()):
    time = inputs.get('time_column')
    result = dict(schema_version='elapsed-trends/1.0', time_column=time, data_source=inputs['data_source'],
                  method='Descriptive OLS on actual elapsed hours. No causal inference.')
    path = run / '01_ontology/ontology.json'
    ontology = json.loads(path.read_bytes()) if path.exists() else {}
    groups = ontology.get('signals')
    signals = {s['column']: s for group in (groups.values() if isinstance(groups, dict) else [])
               if isinstance(group, list) for s in group if isinstance(s, dict) and isinstance(s.get('column'), str)}
    pairs = _pairs(ontology, signals, differences)
    names = [c for c in inputs['source_columns'] if c not in (time, inputs.get('group_column'))]
    for key, sample in [('full', rows), ('steady', steady)]:
        section = result[key] = dict(available=False, sample_size=len(sample or []), index_gaps=gaps if key == 'steady' else 0)
        if not sample:
            section['reason'] = 'population_not_selected'
            continue
        if key == 'steady' and not result['full']['available']:
            section['reason'] = 'invalid_full_time_axis'
            continue
        try:
            hours = _hours(sample, time)
        except ValueError as exc:
            section['reason'] = str(exc)
            continue
        columns = {name: _fit(hours, sample, signals.get(name, {}).get('unit'), name) for name in names}
        section.update(available=True, span_hours=hours[-1], columns=columns,
                       differences=list(_differences(pairs, signals, columns, hours, sample)))
    return result


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    from population_stats import verified_rows, _sha, _encode
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', required=True, type=Path)
    parser.add_argument('--difference', nargs=2, action='append', default=[], metavar=('FROM', 'TO'))
    args = parser.parse_args()
    run_dir = args.run_dir.resolve()
    try:
        report = json.loads((run_dir / '02_processed/validate_report.json').read_bytes())
        info = report['statistics_input']
        selection = info['population']
        if selection not in ('raw', 'all', 'steady'):
            raise ValueError('Unknown statistics population')
        prepared, raw, full, selected, index_gaps = verified_rows(run_dir, selection)
        if (info['sample_size'] != len(selected or full)
                or info['input_sha256'] != _sha(_encode(selected) if selected else raw)):
            raise ValueError('Statistics report does not match the verified rows')
        payload = elapsed_trends(run_dir, prepared, full, selected, index_gaps, args.difference)
        print(json.dumps(payload, allow_nan=False))
    except (OSError, ValueError, TypeError, KeyError) as exc:
        parser.error(str(exc))
