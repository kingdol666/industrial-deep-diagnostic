"""Baseline schema fingerprint — compatibility gate for prior baselines.

A persisted baseline was computed over some schema: which time/group columns,
which numeric parameter columns, which indicator (spec/quality) columns, which
groups, and which correlation columns. If the current window's schema differs
(or the baseline file predates the fingerprint field), the prior statistics
must not be reused: their limits/groups would silently be applied to a
different feature set.

The fingerprint material is order-insensitive (sorted lists); the comparable
part is the sha256 digest. Data-source identifiers recorded in
`generated_from` (history CSV hash, DOE run dir) are carried by the baseline
file itself for provenance and are NOT part of the digest: a baseline rebuilt
over the same schema must still match.

Watch-side observable fields are the time/group columns, the numeric columns
and the current group names. Indicator/correlation columns live inside the
baseline group stores and are part of the stored material (so a rebuilt
baseline over the same schema still fingerprints equal); the gate compares the
fields both sides can observe.
"""

import hashlib
import json

# Fields the gate treats as a hard schema mismatch. Time/group column and the
# registered group keys are recorded in the stored fingerprint for provenance,
# but are NOT a hard mismatch: a baseline built without a timestamp column, or
# a later-registered rogue group, are coverage gaps handled by the regular
# checks (e.g. UNSEEN_GROUP), not a stale-statistics situation.
_HARD_MISMATCH_FIELDS = ("numeric_columns",)

_ALL_FIELDS = (
    "time_col",
    "group_col",
    "numeric_columns",
    "indicator_columns",
    "group_keys",
    "corr_columns",
)


def baseline_fingerprint(time_col, group_col, cols, stores, *, source_columns=None):
    """Compute the fingerprint for a baseline record's schema and group stores.

    `stores` maps group name -> baseline store (parameters/indicators/
    correlation). Returns ``{"material": {...}, "schema_hash": <sha256>}``.
    """
    stores = stores or {}
    indicators = sorted({
        ind for store in stores.values()
        for ind in ((store or {}).get("indicators") or {})
    })
    corr_cols = sorted({
        c for store in stores.values()
        for c in ((store or {}).get("correlation") or {}).get("cols") or []
    })
    material = {
        "time_col": time_col,
        "group_col": group_col,
        "numeric_columns": sorted(cols or []),
        "indicator_columns": indicators,
        "group_keys": sorted(stores.keys()),
        "corr_columns": corr_cols,
    }
    # Explicit parameter baselines cover only a projection of the table.
    # Also bind the table header so an added/removed column is still detected
    # even when unselected features vary in only one of the two windows.
    if source_columns is not None:
        material["source_columns"] = sorted(map(str, source_columns))
    digest = hashlib.sha256(
        json.dumps(material, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()
    return {"material": material, "schema_hash": digest}


def _diff_fields(prior_material, current_material):
    """Human-readable list of hard-mismatch schema parts that differ."""
    return [key for key in _HARD_MISMATCH_FIELDS
            if prior_material.get(key) != current_material.get(key)]


def reconcile_prior_baseline(baseline, time_col, group_col, cols, group_names,
                             *, source_columns=None, parameters=None):
    """Decide whether a loaded prior baseline may be reused for this run.

    Returns ``(baseline_or_None, reason_or_None)``. On rejection the baseline
    is dropped and the caller falls back to the current-run self baseline.

    Safe default for legacy baseline files written before the fingerprint
    field: no fingerprint = unknown provenance/schema → do NOT reuse as prior;
    rebuild self. The file itself is never modified or deleted.
    """
    if baseline is None:
        return None, None

    current_material = {
        "time_col": time_col,
        "group_col": group_col,
        "numeric_columns": sorted(cols or []),
        "group_keys": sorted(group_names or []),
    }
    prior_fp = baseline.get("fingerprint")
    if not prior_fp:
        return None, (
            "legacy baseline without fingerprint — refused as prior "
            "(safe default: rebuild self; schema/data-source provenance unknown)"
        )

    prior_material = prior_fp.get("material") or {}
    if "source_columns" in prior_material:
        if not prior_fp.get("schema_hash"):
            return None, "fingerprint mismatch (missing schema_hash)"
        if prior_material["source_columns"] != sorted(map(str, source_columns or [])):
            return None, "fingerprint mismatch (source_columns)"
        # Check the requested projection and its numeric eligibility against
        # the watch data, never just the prior's declared column names.
        registered = sorted((baseline.get("global") or {}).get("numeric_columns") or [])
        if registered != prior_material.get("numeric_columns") or (
                parameters and sorted(parameters) != registered):
            return None, "fingerprint mismatch (numeric_columns: parameter selection)"
        eligible = set(cols)
        current_material["numeric_columns"] = [c for c in registered if c in eligible]
    changed = _diff_fields(prior_material, current_material)
    if changed:
        return None, f"fingerprint mismatch ({', '.join(changed) or 'schema_hash'})"

    # Observable schema matches; the stored digest also guards the hidden
    # indicator/correlation sets. Recompute from the record's own identifiers
    # (never the watch-side time/group columns) so a normal watch timestamp does
    # not read as a baseline tamper.
    if prior_fp.get("schema_hash"):
        stored = prior_fp["schema_hash"]
        recomputed = baseline_fingerprint(
            prior_material.get("time_col"), prior_material.get("group_col"),
            prior_material.get("numeric_columns"),
            baseline.get("groups") or {},
            source_columns=prior_material.get("source_columns"))["schema_hash"]
        if stored != recomputed:
            return None, "fingerprint mismatch (stored schema_hash differs from record)"
    return baseline, None
