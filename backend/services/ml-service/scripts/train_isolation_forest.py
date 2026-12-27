"""
Trains, evaluates and saves a versioned Isolation Forest from dataset/FraudX_SimS.csv.

    cd backend/services/ml-service
    py scripts/train_isolation_forest.py                 # train, evaluate, activate
    py scripts/train_isolation_forest.py --no-activate   # keep the current active model
    py scripts/train_isolation_forest.py --exclude is_online,is_foreign_currency --no-activate

Rules followed (CLAUDE.md section 5):
  - time-based split: day 1 warm-up (history only), train days 2-21,
    validation days 22-26, test days 27-31
  - the forest is fitted on GENUINE training rows only
  - velocity and distance features are one-sided: their safe side is pinned to the
    genuine training median (see features.fit_one_sided), fitted on training rows only
  - features use each customer's earlier payments only (no look-ahead)
  - MEDIUM / HIGH cut-offs are tuned on validation, never on test
  - PR-AUC is the main metric; recall at 5% FPR as in the BAF benchmark
  - every run is saved under a new version with its metadata and metrics
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))

import joblib  # noqa: E402
import numpy as np  # noqa: E402
import sklearn  # noqa: E402
from sklearn.ensemble import IsolationForest  # noqa: E402

from src.ml.dataset import load_dataset  # noqa: E402
from src.ml.detector import MODEL_FAMILY, outside_genuine_range  # noqa: E402
from src.ml.evaluation import (  # noqa: E402
    at_threshold,
    per_scenario_recall,
    ranking_metrics,
    rules_score,
    threshold_for_fpr,
)
from src.ml.features import FEATURE_NAMES, apply_one_sided, build_matrix, fit_one_sided  # noqa: E402

REPO_ROOT = SERVICE_DIR.parents[2]
DEFAULT_DATA = REPO_ROOT / "dataset" / "FraudX_SimS.csv"
MODELS_DIR = SERVICE_DIR / "models"

SPLITS = {
    "warmup": (1, 1),
    "train": (2, 21),
    "validation": (22, 26),
    "test": (27, 31),
}
RULES_THRESHOLD = 1.0  # at least one 'high' console signal


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", type=Path, default=DEFAULT_DATA, help="path to FraudX_SimS.csv")
    p.add_argument("--version", help="version name, e.g. v2.1.0 (default: next minor version)")
    p.add_argument("--n-estimators", type=int, default=300)
    p.add_argument("--max-samples", type=int, default=4096)
    p.add_argument("--medium-fpr", type=float, default=0.02,
                   help="share of genuine validation payments flagged MEDIUM or above")
    p.add_argument("--high-fpr", type=float, default=0.005,
                   help="share of genuine validation payments flagged HIGH")
    p.add_argument("--exclude", default="", help="comma-separated feature names to leave out")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--no-activate", action="store_true", help="do not make this the live model")
    return p.parse_args()


def next_version(family_dir: Path) -> str:
    found = []
    for d in family_dir.glob("v*.*.*"):
        m = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", d.name)
        if m and d.is_dir():
            found.append(tuple(int(x) for x in m.groups()))
    if not found:
        return "v2.0.0"  # v1.0.0 was the old synthetic-data model
    major, minor, _ = max(found)
    return f"v{major}.{minor + 1}.0"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def genuine_reference(X, features: list[str]) -> dict:
    """Distribution of each feature over genuine training payments, used for explanations."""
    ref = {}
    for name in features:
        col = X[name].to_numpy(dtype=float)
        if set(np.unique(col)) <= {0.0, 1.0}:
            ref[name] = {"kind": "binary", "share_of_ones": round(float(col.mean()), 6)}
        else:
            q = np.quantile(col, np.linspace(0, 1, 1001))
            ref[name] = {"kind": "continuous", "quantiles": [round(float(v), 5) for v in q]}
    return ref


def evaluate(frame, y, score, thresholds) -> dict:
    flagged_medium = score >= thresholds["medium"]
    return {
        **ranking_metrics(y, score),
        "at_medium": at_threshold(y, score, thresholds["medium"]),
        "at_high": at_threshold(y, score, thresholds["high"]),
        "per_scenario_at_medium": per_scenario_recall(frame, flagged_medium),
    }


def evaluate_rules(frame, y, score) -> dict:
    return {
        **ranking_metrics(y, score),
        "at_flag": at_threshold(y, score, RULES_THRESHOLD),
        "per_scenario_at_flag": per_scenario_recall(frame, score >= RULES_THRESHOLD),
    }


def fmt_row(name: str, m: dict, at: dict) -> str:
    return (
        f"| {name} | {m['pr_auc']:.4f} | {m['roc_auc']:.4f} | {m['recall_at_5pct_fpr']:.4f} | "
        f"{at['precision']:.4f} | {at['recall']:.4f} | {at['f1']:.4f} | {at['fpr']:.4f} |"
    )


def write_report(path: Path, meta: dict) -> None:
    t, r = meta["metrics"]["test"], meta["metrics"]["rules_only_test"]
    v = meta["metrics"]["validation"]
    lines = [
        f"# Isolation Forest {meta['version']}",
        "",
        f"Trained {meta['trained_at']} on `{meta['dataset']['file']}` "
        f"({meta['dataset']['rows']:,} rows, {meta['dataset']['fraud']:,} fraud).",
        "",
        "Split by day of January 2024: " + ", ".join(
            f"{k} days {a}-{b} ({meta['split_rows'][k]:,} rows)" for k, (a, b) in meta["split_days"].items()
        ) + ". Fitted on genuine training rows only.",
        "",
        f"Features ({len(meta['features'])}): " + ", ".join(f"`{f}`" for f in meta["features"]),
        "",
        "One-sided features (safe side pinned to the genuine training median): " + ", ".join(
            f"`{k}` ({'raised to' if b['pin'] == 'below' else 'capped at'} {b['value']:.3f})" for k, b in meta["one_sided"].items()
        ),
        "",
        "Outside the genuine range (a value above every genuine training payment, or a "
        "yes/no signal found in under 0.1% of genuine payments) is HIGH: "
        f"{meta['metrics']['outside_genuine_range']['validation_genuine']} genuine and "
        f"{meta['metrics']['outside_genuine_range']['validation_fraud']} fraud validation payments, "
        f"{meta['metrics']['outside_genuine_range']['test_genuine']} genuine and "
        f"{meta['metrics']['outside_genuine_range']['test_fraud']} fraud test payments.",
        "",
        f"Cut-offs chosen on validation: MEDIUM >= {meta['thresholds']['medium']:.4f} "
        f"({meta['thresholds']['medium_fpr']:.1%} of genuine flagged), HIGH >= "
        f"{meta['thresholds']['high']:.4f} ({meta['thresholds']['high_fpr']:.1%}).",
        "",
        "## Test days",
        "",
        "Precision, recall, F1 and FPR are at the flag cut-off "
        "(MEDIUM for the forest, one 'high' console signal for the rules).",
        "",
        "| Model | PR-AUC | ROC-AUC | Recall at 5% FPR | Precision | Recall | F1 | FPR |",
        "|---|---|---|---|---|---|---|---|",
        fmt_row("Rules only (console signals)", r, r["at_flag"]),
        fmt_row(f"Isolation Forest {meta['version']}", t, t["at_medium"]),
        "",
        f"Forest score alone on the test days: PR-AUC {meta['metrics']['forest_score_only_test']['pr_auc']:.4f}, "
        f"recall at 5% FPR {meta['metrics']['forest_score_only_test']['recall_at_5pct_fpr']:.4f}.",
        "",
        f"Validation, for reference: PR-AUC {v['pr_auc']:.4f}, recall at 5% FPR {v['recall_at_5pct_fpr']:.4f}.",
        "",
        "## Recall per fraud scenario (test days)",
        "",
        "| Scenario | Fraud rows | Isolation Forest | Rules only |",
        "|---|---|---|---|",
    ]
    for s, row in t["per_scenario_at_medium"].items():
        rr = r["per_scenario_at_flag"][s]
        if row["fraud"] == 0:
            lines.append(f"| {s} | 0 | not in test days | not in test days |")
        else:
            lines.append(f"| {s} | {row['fraud']} | {row['recall']:.3f} | {rr['recall']:.3f} |")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    args = parse_args()
    if not args.data.exists():
        sys.exit(f"Dataset not found: {args.data}")
    excluded = [f.strip() for f in args.exclude.split(",") if f.strip()]
    unknown = [f for f in excluded if f not in FEATURE_NAMES]
    if unknown:
        sys.exit(f"Unknown features: {', '.join(unknown)}")
    features = [f for f in FEATURE_NAMES if f not in excluded]

    family_dir = MODELS_DIR / MODEL_FAMILY
    family_dir.mkdir(parents=True, exist_ok=True)
    version = args.version or next_version(family_dir)
    version_dir = family_dir / version
    if version_dir.exists():
        sys.exit(f"Version {version} already exists; choose another --version")

    t0 = time.time()
    print(f"Replaying {args.data.name} into features ...")
    data = load_dataset(str(args.data))
    X = build_matrix(data, features)
    y = data["is_fraud"].to_numpy()
    day = data["day"].to_numpy()
    split = {k: (day >= a) & (day <= b) for k, (a, b) in SPLITS.items()}
    print(f"  {len(data):,} rows in {time.time() - t0:.1f}s")

    train_genuine = split["train"] & (y == 0)
    one_sided = fit_one_sided(X[train_genuine])
    X_model = apply_one_sided(X, one_sided)
    print(f"Fitting Isolation Forest on {int(train_genuine.sum()):,} genuine training rows ...")
    model = IsolationForest(
        n_estimators=args.n_estimators,
        max_samples=min(args.max_samples, int(train_genuine.sum())),
        random_state=args.seed,
        n_jobs=-1,
    ).fit(X_model[train_genuine])
    # Single-threaded at serving time: one transaction at a time.
    model.set_params(n_jobs=1)
    score = -model.score_samples(X_model)

    # The live decision: forest score cut-offs, plus HIGH for any value beyond every
    # genuine training payment (detector.outside_genuine_range). `decision` ranks those
    # rows first; ranking metrics (PR-AUC, ROC-AUC) are reported for both.
    reference = genuine_reference(X[train_genuine], features)
    outside = outside_genuine_range(X, {"features": features, "genuine_reference": reference})
    decision = np.where(outside, 1.0 + score, score)

    va, te = split["validation"], split["test"]
    thresholds = {
        "medium": threshold_for_fpr(decision[va & (y == 0)], args.medium_fpr),
        "high": threshold_for_fpr(decision[va & (y == 0)], args.high_fpr),
        "medium_fpr": args.medium_fpr,
        "high_fpr": args.high_fpr,
    }
    rules = rules_score(data)
    metrics = {
        "validation": evaluate(data[va], y[va], decision[va], thresholds),
        "test": evaluate(data[te], y[te], decision[te], thresholds),
        "forest_score_only_test": ranking_metrics(y[te], score[te]),
        "outside_genuine_range": {
            "validation_genuine": int(outside[va & (y == 0)].sum()),
            "validation_fraud": int(outside[va & (y == 1)].sum()),
            "test_genuine": int(outside[te & (y == 0)].sum()),
            "test_fraud": int(outside[te & (y == 1)].sum()),
        },
        "rules_only_test": evaluate_rules(data[te], y[te], rules[te]),
    }

    meta = {
        "family": MODEL_FAMILY,
        "version": version,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "score": "Isolation Forest anomaly score s(x) = -score_samples(x), in (0, 1]",
        "features": features,
        "excluded_features": excluded,
        "one_sided": one_sided,
        "params": {
            "n_estimators": args.n_estimators,
            "max_samples": model.max_samples_,
            "random_state": args.seed,
            "sklearn": sklearn.__version__,
        },
        "dataset": {
            "file": args.data.name,
            "sha256": sha256(args.data),
            "rows": int(len(data)),
            "fraud": int(y.sum()),
        },
        "split_days": SPLITS,
        "split_rows": {k: int(m.sum()) for k, m in split.items()},
        "train_rows_genuine": int(train_genuine.sum()),
        "thresholds": {k: round(float(v), 6) for k, v in thresholds.items()},
        "metrics": metrics,
        "genuine_reference": reference,
    }

    version_dir.mkdir(parents=True)
    joblib.dump(model, version_dir / "model.joblib", compress=3)
    (version_dir / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    write_report(version_dir / "report.md", meta)
    if not args.no_activate:
        (family_dir / "ACTIVE").write_text(version + "\n", encoding="utf-8")

    size_mb = (version_dir / "model.joblib").stat().st_size / 1e6
    t, r = metrics["test"], metrics["rules_only_test"]
    print(f"\nSaved {version} to {version_dir} (model {size_mb:.1f} MB)"
          f"{'' if args.no_activate else ', now ACTIVE'}")
    print(f"Cut-offs (validation): MEDIUM >= {thresholds['medium']:.4f}, HIGH >= {thresholds['high']:.4f}")
    print("\nTest days            PR-AUC  ROC-AUC  R@5%FPR  Precision  Recall  F1      FPR")
    for name, m, at in (("Rules only", r, r["at_flag"]), ("Isolation Forest", t, t["at_medium"])):
        print(f"{name:20s} {m['pr_auc']:.4f}  {m['roc_auc']:.4f}   {m['recall_at_5pct_fpr']:.4f}   "
              f"{at['precision']:.4f}     {at['recall']:.4f}  {at['f1']:.4f}  {at['fpr']:.4f}")
    print(f"\nReport: {version_dir / 'report.md'}  ({time.time() - t0:.0f}s total)")


if __name__ == "__main__":
    main()
