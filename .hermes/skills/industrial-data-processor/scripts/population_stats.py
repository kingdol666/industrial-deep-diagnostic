"""Run stats/run.py on verified rows, keeping a separate full-window control."""
import argparse
import csv
import hashlib
import json
from itertools import zip_longest
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


HERE = Path(__file__).resolve().parent
ENV = {**os.environ, 'PYTHONUTF8': '1'}


def _json(path):
    return json.loads(path.read_bytes())


def _encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _csv_rows(path):
    with open(path, encoding='utf-8-sig', newline='') as stream:
        for row in csv.DictReader(stream):
            yield {key: value.strip() or None for key, value in row.items()}


def invalidate_prepared_stats(out, source):
    """Retire the old window before replacing its CSV, never on a stats-only retry."""
    names = ('stats_inputs.json', 'validate_report.json', 'validate_report_full.json', 'elapsed_trends.json',
             'proc_cache_hit.json', 'proc_cache_hit_full.json', 'production_regime_filter.json',
             'cleaned_data_steady_only.csv', 'cleaned_data_steady_only.json', 'cleaning_integrity.json',
             'data.json', 'cleaned_data.json', 'batch_integrity.json', 'duplicate_batch_report.csv')
    if Path(source).resolve() in {(out / name).resolve() for name in (*names, 'cleaned_data.csv')}:
        raise ValueError('Preprocessing source overlaps its outputs. Use an independent input CSV.')
    for name in names:
        (out / name).unlink(missing_ok=True)


def prepare_inputs(out, source, columns, numeric, time, group):
    """Use the existing four-check gate and detect regimes in cleaned row order."""
    gate = [sys.executable, HERE / 'cleaning_integrity_check.py', out.parent, source]
    if numeric:
        gate.extend(['--numeric-cols', ','.join(numeric)])
    subprocess.run(gate, check=True, env=ENV, stdout=subprocess.DEVNULL)
    decision = _json(out / 'cleaning_integrity.json')['data_source']
    inputs = {'data_source': decision, 'time_column': time, 'group_column': group, 'source_columns': columns,
              'cleaned_data.csv': _sha((out / 'cleaned_data.csv').read_bytes()),
              'cleaning_integrity.json': _sha((out / 'cleaning_integrity.json').read_bytes())}
    for path, name in [(source, 'data.json'), (out / 'cleaned_data.csv', 'cleaned_data.json')]:
        data = _encode(list(_csv_rows(path)))
        (out / name).write_bytes(data)
        inputs[name] = _sha(data)
        del data
    if decision == 'cleaned':
        # The detector must not count derived deviations as extra physical sensors.
        with TemporaryDirectory(dir=out) as tmp:
            detector_csv = Path(tmp) / 'channels.csv'
            with detector_csv.open('w', newline='', encoding='utf-8') as stream:
                writer = csv.DictWriter(stream, fieldnames=columns, extrasaction='ignore')
                writer.writeheader()
                writer.writerows(_csv_rows(out / 'cleaned_data.csv'))
            command = [sys.executable, HERE / 'production_regime_detector.py', detector_csv, out]
            if time:
                command.extend(['--time-col', time])
            if group:
                command.extend(['--group-col', group])
            result = subprocess.run(command, env=ENV, check=True, capture_output=True, encoding='utf-8')
            print(result.stdout, end='')
            inputs['detector_warnings'] = [line for line in result.stdout.splitlines() if 'WARNING:' in line]
        inputs['production_regime_filter.json'] = _sha((out / 'production_regime_filter.json').read_bytes())
    (out / 'stats_inputs.json').write_bytes(_encode(inputs))
    print('Prepared statistics input:', decision)


def _steady_rows(out, rows, inputs):
    path = out / 'production_regime_filter.json'
    data = path.read_bytes()
    if inputs.get(path.name) != _sha(data):
        raise ValueError('Stale regime filter. Re-run preprocess --prepare-stats.')
    regime = json.loads(data)
    if inputs.get('detector_warnings'):
        raise ValueError('Regime detector reported incomplete checks. Review warnings before using --population all.')
    indices = regime['steady_row_indices']
    labels = regime['per_row_labels']
    if (regime['total_rows'] != len(rows) or len(labels) != len(rows)
            or not all(type(i) is int for i in indices)
            or indices != [i for i, label in enumerate(labels) if label == 'steady']):
        raise ValueError('Steady indices and labels do not match the cleaned rows')
    if regime['sufficient_steady_data'] is not True or len(indices) < 3:
        raise ValueError('Insufficient steady rows. Disclose the limitation and explicitly choose --population all.')
    steady = [rows[i] for i in indices]
    actual = _csv_rows(out / 'cleaned_data_steady_only.csv')
    for row, expected in zip_longest(actual, steady):
        if (not row or not expected or list(row) != inputs['source_columns']
                or any(key not in expected or expected[key] != value for key, value in row.items())):
            raise ValueError('Steady CSV does not match the selected rows')
    gaps = sum(b != a + 1 for a, b in zip(indices, indices[1:]))
    return steady, gaps


def _compute(run, stage, population, raw, count, total, gaps, options):
    """Keep the original run id for cache provenance. Never swap the live input."""
    out = stage / '02_processed'
    out.mkdir(parents=True)
    for rel in ('01_ontology/ontology.json', '00_input/run_config.json'):
        if (run / rel).is_file():
            (stage / rel).parent.mkdir(exist_ok=True)
            shutil.copyfile(run / rel, stage / rel)
    (out / 'cleaned_data.json').write_bytes(raw)
    subprocess.run([sys.executable, HERE / 'stats/run.py', *options, '--run-dir', stage], env=ENV, check=True)
    path = out / 'validate_report.json'
    report = _json(path)
    if 'correlation' in report and report['correlation']['data_summary']['total_rows'] != count:
        raise ValueError('Statistical report row count differs from selected input')
    marker = out / 'proc_cache_hit.json'
    info = {'population': population, 'sample_size': count, 'full_rows': total,
            'input_sha256': _sha(raw), 'index_gaps': gaps, 'cache_hit': marker.exists()}
    if gaps:
        info['lag_warning'] = 'Discontinuous rows. Recheck temporal claims within each uninterrupted segment.'
    if marker.exists():
        hit = _json(marker)
        if hit['parts']['data_sha'] != info['input_sha256']:
            raise ValueError('Cache provenance does not match selected rows')
        info.update(cache_source_run_id=hit['source_run_id'], cache_key=hit['key'])
    report['statistics_input'] = info
    path.write_bytes(_encode(report))
    subprocess.run(['node', HERE / 'validation_report.mjs', '--run-dir', stage], check=True)
    return info


def verified_rows(run, population):
    out = run / '02_processed'
    inputs = _json(out / 'stats_inputs.json')
    gate_raw = (out / 'cleaning_integrity.json').read_bytes()
    if _sha(gate_raw) != inputs['cleaning_integrity.json']:
        raise ValueError('Cleaning gate changed. Re-run preprocess --prepare-stats.')
    gate = json.loads(gate_raw)
    source = 'raw_fallback' if population == 'raw' else 'cleaned'
    if gate['data_source'] != source or inputs['data_source'] != source:
        raise ValueError('Requested population contradicts the cleaning integrity gate')
    if source == 'cleaned' and inputs['cleaned_data.csv'] != _sha((out / 'cleaned_data.csv').read_bytes()):
        raise ValueError('Cleaned CSV changed after integrity checks')
    path = out / ('data.json' if population == 'raw' else 'cleaned_data.json')
    raw = path.read_bytes()
    if inputs[path.name] != _sha(raw):
        raise ValueError('Input changed after checks. Re-run preprocess --prepare-stats.')
    rows = json.loads(raw)
    counts = gate['integrity_checks']['row_count_check']
    if not rows or len(rows) != counts['raw_rows' if population == 'raw' else 'cleaned_rows']:
        raise ValueError('Integrity row count mismatch')
    steady, gaps = _steady_rows(out, rows, inputs) if population == 'steady' else (None, 0)
    return inputs, raw, rows, steady, gaps


def run_population(run, population, options, time=None, group=None, differences=()):
    from elapsed_trends import elapsed_trends
    out = run / '02_processed'
    inputs, raw, rows, steady, gaps = verified_rows(run, population)
    for flag, provided, expected in (('--time-col', time, inputs['time_column']),
                                     ('--group-col', group, inputs['group_column'])):
        if provided is not None and provided != expected:
            raise ValueError(f'{flag} differs from the field used to prepare the rows')
        if expected:
            options.extend([flag, expected])
    with TemporaryDirectory(dir=out) as tmp:
        base = Path(tmp) / 'all' / run.name
        full = _compute(run, base, 'raw' if population == 'raw' else 'all', raw, len(rows), len(rows), 0, options)
        primary, info = base, full
        if population == 'steady':
            if len(steady) == len(rows):
                info = {**full, 'population': 'steady'}
            else:
                primary = Path(tmp) / 'steady' / run.name
                info = _compute(run, primary, 'steady', _encode(steady), len(steady), len(rows), gaps, options)
        trends = _encode(elapsed_trends(run, inputs, rows, steady, gaps, differences))
        # A new preparation may have superseded this input during computation.
        if inputs != _json(out / 'stats_inputs.json'):
            raise ValueError('Inputs were re-prepared while statistics were running')
        # Only publish after every requested calculation succeeded. Keep the
        # original batch and duplicate evidence for the entire input.
        for folder, name, dest in [
            (base, 'validate_report.json', 'validate_report_full.json'),
            (base, 'proc_cache_hit.json', 'proc_cache_hit_full.json'),
            (base, 'batch_integrity.json', 'batch_integrity.json'),
            (base, 'duplicate_batch_report.csv', 'duplicate_batch_report.csv'),
            (primary, 'proc_cache_hit.json', 'proc_cache_hit.json'),
        ]:
            artifact = folder / '02_processed' / name
            if artifact.exists():
                shutil.copyfile(artifact, out / dest)
            elif name == 'proc_cache_hit.json':
                (out / dest).unlink(missing_ok=True)
        report = _json(primary / '02_processed/validate_report.json')
        report['statistics_input'] = info
        (out / 'validate_report.json').write_bytes(_encode(report))
        (out / 'elapsed_trends.json').write_bytes(trends)
        if population == 'steady':
            (out / 'cleaned_data_steady_only.json').write_bytes(_encode(steady))
        else:
            (out / 'cleaned_data_steady_only.json').unlink(missing_ok=True)
    print(json.dumps({'primary': info, 'full': full}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--population', required=True, choices=['steady', 'all', 'raw'])
    parser.add_argument('--time-col')
    parser.add_argument('--group-col')
    parser.add_argument('--batch-offset', help='Confirmed plant offset for supplemental start_time/end_time tables')
    parser.add_argument('--difference', nargs=2, action='append', default=[], metavar=('FROM', 'TO'))
    args, rest = parser.parse_known_args()
    try:
        if args.batch_offset:
            from batch_windows import publish
            publish(args.run_dir.resolve(), args.batch_offset)
        run_population(args.run_dir.resolve(), args.population, rest, args.time_col, args.group_col, args.difference)
    except (OSError, ValueError, TypeError, KeyError, csv.Error, OverflowError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
