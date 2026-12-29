#!/usr/bin/env python3
"""Unified stats pipeline — single entry point for all statistical analysis.
Usage: python stats/run.py --run-dir <RUN_DIR> [--mode full|correlation|spurious|batch]
Input:  RUN_DIR/02_processed/cleaned_data.json
Output: RUN_DIR/02_processed/validate_report.json
"""
import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path


# Ensure the package can be found when called directly
_script_dir = Path(__file__).resolve().parent
if str(_script_dir) not in sys.path:
    sys.path.insert(0, str(_script_dir))


def _cache(action, args, data_sha):
    """Cache the exact invocation only. An unavailable cache never blocks analysis."""
    run_dir = Path(args.run_dir)
    if (not os.environ.get('IDD_LINE_ID', '').strip() or os.environ.get('IDD_PROC_CACHE') == '0'
            or not (run_dir / '01_ontology' / 'ontology.json').is_file()):
        return False
    root = next((p.parent for p in _script_dir.parents if p.name in ('.claude', '.hermes', '.agents')), None)
    if root is None:
        return False
    cli = root / '.claude' / 'shared' / 'scripts' / 'proc_cache.mjs'
    if not cli.is_file():
        return False
    options = {key: v for key, v in vars(args).items() if key != 'run_dir'}
    options['python'] = sys.version
    try:
        for package in ('numpy', 'scipy'):
            try:
                options[package] = version(package)
            except PackageNotFoundError:
                options[package] = None
        result = subprocess.run(
            ['node', str(cli), action, '--run-dir', str(run_dir), '--sha', data_sha,
             '--source-run-id', run_dir.name, '--stats-args', json.dumps(options)],
            capture_output=True, encoding='utf-8', timeout=30, check=False)
        if result.returncode == 0:
            print(result.stdout.strip())
            return True
        if result.returncode != 2:
            print('proc-cache unavailable: ' + result.stderr[:300], file=sys.stderr)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        print(f'proc-cache unavailable: {exc}', file=sys.stderr)
    return False


def main():
    parser = argparse.ArgumentParser(description="Unified stats pipeline")
    parser.add_argument('--run-dir', required=True, help="Run directory")
    parser.add_argument('--mode', default='full',
                        choices=['full', 'correlation', 'spurious', 'batch'],
                        help="Analysis mode (default: full)")
    parser.add_argument('--target-cols', default=None,
                        help="Comma-separated target column names")
    parser.add_argument('--predictor-cols', default=None,
                        help="Comma-separated predictor column names")
    parser.add_argument('--exclude-cols', default=None,
                        help="Comma-separated columns to exclude")
    parser.add_argument('--group-col', default=None,
                        help="Group/stratification column")
    parser.add_argument('--time-col', default=None,
                        help="Time column")
    parser.add_argument('--max-lag', type=int, default=20,
                        help="Maximum CCF lag (default: 20)")
    parser.add_argument('--alpha', type=float, default=0.05,
                        help="Significance level (default: 0.05)")
    parser.add_argument('--data-view-mode', default='unknown',
                        choices=['process_plus_inspection', 'process_only',
                                 'inspection_only', 'unknown'],
                        help="Data view mode")
    args = parser.parse_args()

    run_dir = Path(args.run_dir)
    data_path = run_dir / '02_processed' / 'cleaned_data.json'

    if not data_path.exists():
        print(f"ERROR: {data_path} not found", file=sys.stderr)
        sys.exit(1)

    (data_path.parent / 'proc_cache_hit.json').unlink(missing_ok=True)
    if args.mode in ('full', 'batch'):
        (data_path.parent / 'duplicate_batch_report.csv').unlink(missing_ok=True)
    raw = data_path.read_bytes()
    data_sha = hashlib.sha256(raw).hexdigest()
    if _cache('get', args, data_sha):
        return
    data = json.loads(raw)
    del raw
    if isinstance(data, dict):
        data = data.get('data', data.get('rows', data.get('preview', [])))
    if not isinstance(data, list) or len(data) == 0:
        print("ERROR: Expected JSON array of objects", file=sys.stderr)
        sys.exit(1)

    rows = data

    # Parse column lists
    target_cols = [c.strip() for c in args.target_cols.split(',')] if args.target_cols else []
    predictor_cols = [c.strip() for c in args.predictor_cols.split(',')] if args.predictor_cols else []
    exclude_cols = set(c.strip() for c in args.exclude_cols.split(',')) if args.exclude_cols else set()

    results = {}

    # Use absolute imports (works when called from any directory)
    sys.path.insert(0, str(_script_dir))
    import core_stats, anti_spurious, batch_integrity as bi

    if args.mode in ('full', 'correlation'):
        results['correlation'] = core_stats.run_correlation_analysis(
            rows, run_dir,
            target_cols=target_cols,
            predictor_cols=predictor_cols,
            exclude_cols=exclude_cols,
            time_col=args.time_col,
            group_col=args.group_col,
            max_lag=args.max_lag,
            alpha=args.alpha,
            data_view_mode=args.data_view_mode,
        )

    if args.mode in ('full', 'spurious'):
        results['anti_spurious'] = anti_spurious.run_anti_spurious_checks(
            rows, run_dir,
            correlation_result=results.get('correlation'),
            target_cols=target_cols,
            group_col=args.group_col,
            time_col=args.time_col,
        )

    if args.mode in ('full', 'batch'):
        results['batch'] = bi.run_batch_checks(rows, run_dir)

    output = run_dir / '02_processed' / 'validate_report.json'
    # JSON has no way to spell Infinity or NaN. Python's json module emits the
    # bare tokens `Infinity` / `-Infinity` / `NaN` anyway, which every strict
    # parser (JS JSON.parse, jq, Go, Rust) rejects — so a single non-finite
    # statistic silently makes the whole report unreadable to downstream tools.
    # That already happened once via mean_median_ratio on zero-median driver
    # columns. Replace non-finite numbers with None (valid JSON = null) and
    # report how many were replaced, rather than letting them escape.
    replaced = [0]

    def _finite(o):
        if isinstance(o, float) and not math.isfinite(o):
            replaced[0] += 1
            return None
        if isinstance(o, dict):
            return {k: _finite(v) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [_finite(v) for v in o]
        return o

    results = _finite(results)
    output.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding='utf-8')
    _cache('put', args, data_sha)
    print(f"Stats pipeline complete \u2192 {output}")
    if replaced[0]:
        print(f"  note: {replaced[0]} non-finite statistic(s) written as null (JSON cannot encode Infinity/NaN)")


if __name__ == '__main__':
    main()
