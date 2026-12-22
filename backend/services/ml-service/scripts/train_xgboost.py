"""
Trains, evaluates and saves a versioned XGBoost model (Isolation Forest + XGBoost hybrid).

    cd backend/services/ml-service
    py scripts/train_xgboost.py                  # train, evaluate, activate
    py scripts/train_xgboost.py --no-activate
    py scripts/train_xgboost.py --skip-knn       # skip the slow KNN baseline
    py scripts/train_xgboost.py --feedback labels.json --gate --skip-knn
                                                 # retrain with labelled live payments (feedback loop)

Needs a trained Isolation Forest (scripts/train_isolation_forest.py): its anomaly
score is an input feature (CLAUDE.md section 4).

Rules followed (CLAUDE.md section 5):
  - same time split as the forest: day 1 warm-up, train 2-21, validation 22-26, test 27-31
  - no leakage of the forest score: the forest was fitted on the genuine training rows,
    so training rows get OUT-OF-FOLD scores (forests fitted on the other day blocks);
    validation and test rows get the active forest's score, exactly as live
  - scale_pos_weight = non-fraud / fraud in training; early stopping on validation PR-AUC
  - probabilities are corrected for the weighting, so P(fraud) x amount is an expected loss
  - LOW / MEDIUM / HIGH cut-offs tuned on validation; the test days are used once
  - baselines: rules only, Logistic Regression, KNN (k=3), Isolation Forest only,
    XGBoost only (no anomaly score), plus the hybrid without channel/currency
  - TreeSHAP contributions from XGBoost itself (pred_contribs)

Feedback loop (--feedback): labelled live payments (analyst labels, customer replies; see
src/ml/feedback.py) are added to the TRAINING rows of the proposed model only, each with
weight --feedback-weight. Validation and test stay the dataset's days 22-26 and 27-31, so the
new version is compared with the old one on exactly the same payments. With --gate the new
version is only activated when its test PR-AUC is not below the active version's. The
baselines are trained on the dataset only. With --skip-knn the KNN row is copied from the
active version when that was trained on the same dataset file and forest (KNN never sees
the feedback, so its result would be identical).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import xgboost as xgb  # noqa: E402
from sklearn.ensemble import IsolationForest  # noqa: E402
from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.neighbors import KNeighborsClassifier  # noqa: E402
from sklearn.pipeline import make_pipeline  # noqa: E402
from sklearn.preprocessing import StandardScaler  # noqa: E402

from src.ml.dataset import load_dataset  # noqa: E402
from src.ml.feedback import load_feedback  # noqa: E402
from src.ml.detector import IsolationForestDetector, outside_genuine_range  # noqa: E402
from src.ml.evaluation import (  # noqa: E402
    at_threshold,
    per_scenario_recall,
    ranking_metrics,
    rules_score,
    threshold_for_fpr,
)
from src.ml.features import apply_one_sided, build_matrix, fit_one_sided  # noqa: E402
from src.ml.supervised import (  # noqa: E402
    ANOMALY_FEATURE,
    correct_for_weighting,
    mean_abs_shap,
    top_reasons,
    with_anomaly_score,
)

REPO_ROOT = SERVICE_DIR.parents[2]
DEFAULT_DATA = REPO_ROOT / "dataset" / "FraudX_SimS.csv"
MODELS_DIR = SERVICE_DIR / "models"
FAMILY = "xgboost"

SPLITS = {"warmup": (1, 1), "train": (2, 21), "validation": (22, 26), "test": (27, 31)}
OOF_BLOCKS = [(2, 6), (7, 11), (12, 16), (17, 21)]  # day blocks for out-of-fold forest scores
CHANNEL_FEATURES = ["is_online", "is_foreign_currency"]
GRID = [
    {"max_depth": d, "min_child_weight": w}
    for d in (3, 4, 6)
    for w in (1, 5)
]


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", type=Path, default=DEFAULT_DATA)
    p.add_argument("--version", help="version name (default: next minor version, first is v1.0.0)")
    p.add_argument("--medium-fpr", type=float, default=0.02,
                   help="share of genuine validation payments at MEDIUM or above")
    p.add_argument("--high-fpr", type=float, default=0.005, help="share of genuine validation payments at HIGH")
    p.add_argument("--skip-knn", action="store_true", help="skip the KNN baseline (slowest part)")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--no-activate", action="store_true")
    p.add_argument("--feedback", type=Path, help="JSON file of labelled live payments (src/ml/feedback.py)")
    p.add_argument("--feedback-weight", type=float, default=10.0,
                   help="training weight of each labelled live payment (a dataset row weighs 1). A few dozen "
                        "labels among 476k training rows would otherwise change nothing")
    p.add_argument("--gate", action="store_true",
                   help="activate only if test PR-AUC is at least the active version's minus --max-pr-auc-drop")
    p.add_argument("--max-pr-auc-drop", type=float, default=0.0)
    p.add_argument("--result-json", type=Path, help="also write a short summary of the run here")
    return p.parse_args()


def next_version(family_dir: Path) -> str:
    found = [
        tuple(int(x) for x in m.groups())
        for d in family_dir.glob("v*.*.*")
        if d.is_dir() and (m := re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", d.name))
    ]
    if not found:
        return "v1.0.0"
    major, minor, _ = max(found)
    return f"v{major}.{minor + 1}.0"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def forest_scores(X, y, day, split, if_meta, if_model) -> np.ndarray:
    """Anomaly score per row: out-of-fold for training rows, the active forest elsewhere."""
    features = if_meta["features"]
    score = -if_model.score_samples(apply_one_sided(X[features], if_meta["one_sided"]))
    params = if_meta["params"]
    train_genuine = split["train"] & (y == 0)
    for a, b in OOF_BLOCKS:
        block = (day >= a) & (day <= b)
        fit_rows = train_genuine & ~block
        bounds = fit_one_sided(X.loc[fit_rows, features])
        forest = IsolationForest(
            n_estimators=params["n_estimators"],
            max_samples=min(params["max_samples"], int(fit_rows.sum())),
            random_state=params["random_state"],
            n_jobs=-1,
        ).fit(apply_one_sided(X.loc[fit_rows, features], bounds))
        score[block] = -forest.score_samples(apply_one_sided(X.loc[block, features], bounds))
    return score


def fit_xgb(Xtr, ytr, Xva, yva, spw, params, seed, sample_weight=None) -> xgb.XGBClassifier:
    model = xgb.XGBClassifier(
        n_estimators=3000,
        learning_rate=0.05,
        subsample=0.8,
        colsample_bytree=0.8,
        tree_method="hist",
        scale_pos_weight=spw,
        eval_metric="aucpr",
        early_stopping_rounds=150,
        random_state=seed,
        n_jobs=-1,
        **params,
    )
    model.fit(Xtr, ytr, sample_weight=sample_weight, eval_set=[(Xva, yva)], verbose=False)
    return model


def load_active(family_dir: Path) -> tuple[dict | None, xgb.Booster | None]:
    """Metadata and booster of the currently active version (None when there is none)."""
    active = family_dir / "ACTIVE"
    if not active.exists():
        return None, None
    version_dir = family_dir / active.read_text(encoding="utf-8").strip()
    try:
        meta = json.loads((version_dir / "metadata.json").read_text(encoding="utf-8"))
        booster = xgb.Booster()
        booster.load_model(version_dir / "model.json")
    except (OSError, ValueError, xgb.core.XGBoostError):
        return None, None
    return meta, booster


def caught(p: np.ndarray, y: np.ndarray, medium: float) -> dict:
    """How a model treats the labelled live payments at its MEDIUM cut-off."""
    flagged = p >= medium
    return {
        "fraud_flagged": int((flagged & (y == 1)).sum()),
        "genuine_flagged": int((flagged & (y == 0)).sum()),
        "fraud": int((y == 1).sum()),
        "genuine": int((y == 0).sum()),
    }


def evaluate_scores(frame, y, score, medium, high=None) -> dict:
    out = {**ranking_metrics(y, score), "at_medium": at_threshold(y, score, medium),
           "per_scenario_at_medium": per_scenario_recall(frame, score >= medium)}
    if high is not None:
        out["at_high"] = at_threshold(y, score, high)
    return out


def comparison(name, frame, y_va, s_va, y_te, s_te, fpr) -> dict:
    """Baseline scored the same way: flag cut-off = `fpr` of genuine validation payments."""
    cut = threshold_for_fpr(s_va[y_va == 0], fpr)
    return {"name": name, **evaluate_scores(frame, y_te, s_te, cut)}


def main() -> None:
    args = parse_args()
    if not args.data.exists():
        sys.exit(f"Dataset not found: {args.data}")
    t0 = time.time()

    detector = IsolationForestDetector()
    detector.load(MODELS_DIR)
    if_meta = detector.metadata
    if_model = detector._model
    print(f"Using Isolation Forest {detector.version}")

    family_dir = MODELS_DIR / FAMILY
    family_dir.mkdir(parents=True, exist_ok=True)
    version = args.version or next_version(family_dir)
    version_dir = family_dir / version
    if version_dir.exists():
        sys.exit(f"Version {version} already exists; choose another --version")

    print(f"Replaying {args.data.name} into features ...")
    data = load_dataset(str(args.data))
    X = build_matrix(data, if_meta["features"])
    y = data["is_fraud"].to_numpy()
    day = data["day"].to_numpy()
    split = {k: (day >= a) & (day <= b) for k, (a, b) in SPLITS.items()}
    tr, va, te = split["train"], split["validation"], split["test"]

    data_sha = sha256(args.data)
    prev_meta, prev_booster = load_active(family_dir)

    print("Isolation Forest scores (out-of-fold for training days) ...")
    anomaly = forest_scores(X, y, day, split, if_meta, if_model)
    XA = with_anomaly_score(X, anomaly)
    features = list(XA.columns)

    # Training rows of the proposed model: the dataset's training days, plus labelled live payments
    X_fit, y_fit, w_fit = XA[tr], y[tr], None
    fb, XFA = None, None
    if args.feedback:
        fb = load_feedback(args.feedback)
        if len(fb.y) == 0:
            sys.exit(f"No usable labelled payments in {args.feedback} ({fb.skipped} skipped)")
        XF = build_matrix(fb.raw, if_meta["features"])
        # Live payments get the active forest's score, exactly as when they were scored live
        fb_anomaly = -if_model.score_samples(apply_one_sided(XF, if_meta["one_sided"]))
        XFA = with_anomaly_score(XF, fb_anomaly)[features]
        X_fit = pd.concat([XA[tr], XFA], ignore_index=True)
        y_fit = np.concatenate([y[tr], fb.y])
        w_fit = np.concatenate([np.ones(int(tr.sum())), np.full(len(fb.y), args.feedback_weight)])
        print(f"Feedback: {len(fb.y)} labelled live payments ({fb.fraud} fraud, {fb.genuine} genuine, "
              f"{fb.skipped} skipped), weight {args.feedback_weight:g} each")

    spw = float((y[tr] == 0).sum() / (y[tr] == 1).sum())
    print(f"scale_pos_weight = {spw:.1f}. Choosing depth / min_child_weight on validation PR-AUC ...")
    grid_results = []
    best = None
    for params in GRID:
        m = fit_xgb(X_fit, y_fit, XA[va], y[va], spw, params, args.seed, w_fit)
        pr = ranking_metrics(y[va], m.predict_proba(XA[va])[:, 1])["pr_auc"]
        grid_results.append({**params, "best_iteration": int(m.best_iteration), "validation_pr_auc": pr})
        print(f"  {params}  trees {m.best_iteration + 1:4d}  validation PR-AUC {pr:.4f}")
        if best is None or pr > best[0]:
            best = (pr, params, m)
    _, best_params, model = best

    raw_p = model.predict_proba(XA)[:, 1]
    p = correct_for_weighting(raw_p, spw)
    thresholds = {
        "medium": threshold_for_fpr(p[va & (y == 0)], args.medium_fpr),
        "high": threshold_for_fpr(p[va & (y == 0)], args.high_fpr),
        "medium_fpr": args.medium_fpr,
        "high_fpr": args.high_fpr,
    }

    # --- comparison table (all baselines use the same validation-tuned flag budget) ---
    print("Baselines ...")
    frame_te = data[te]
    rows = []
    rs = rules_score(data)
    rules = evaluate_scores(frame_te, y[te], rs[te], 1.0)
    rows.append({"name": "Rules only (console signals, flag = one high signal)", **rules})

    lr = make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", max_iter=2000))
    lr.fit(X[tr], y[tr])
    rows.append(comparison("Logistic Regression", frame_te, y[va], lr.predict_proba(X[va])[:, 1],
                           y[te], lr.predict_proba(X[te])[:, 1], args.medium_fpr))

    if not args.skip_knn:
        # KNN (k=3, the reference paper's model). It compares every query with every stored
        # row, so it is fitted on all training fraud + 100k random genuine training rows.
        rng = np.random.default_rng(args.seed)
        gen_idx = np.flatnonzero(tr & (y == 0))
        keep = np.concatenate([np.flatnonzero(tr & (y == 1)), rng.choice(gen_idx, 100_000, replace=False)])
        knn = make_pipeline(StandardScaler(), KNeighborsClassifier(n_neighbors=3, n_jobs=-1))
        knn.fit(X.iloc[keep], y[keep])
        t_knn = time.time()
        k_va, k_te = knn.predict_proba(X[va])[:, 1], knn.predict_proba(X[te])[:, 1]
        row = comparison("KNN (k=3, reference paper)", frame_te, y[va], k_va, y[te], k_te, args.medium_fpr)
        row["predict_ms_per_tx"] = round((time.time() - t_knn) * 1000 / int((va | te).sum()), 3)
        rows.append(row)
    elif (prev_meta and prev_meta["dataset"].get("sha256") == data_sha
          and prev_meta["depends_on"]["isolation_forest"] == detector.version):
        knn_row = next((r for r in prev_meta["metrics"]["comparison_test"] if r["name"].startswith("KNN")), None)
        if knn_row:
            rows.append({**knn_row, "reused_from": prev_meta["version"]})

    outside = outside_genuine_range(X, if_meta)
    if_decision = np.where(outside, 1.0 + anomaly, anomaly)
    rows.append(comparison(f"Isolation Forest {detector.version} only", frame_te, y[va], if_decision[va],
                           y[te], if_decision[te], args.medium_fpr))

    xo = fit_xgb(X[tr], y[tr], X[va], y[va], spw, best_params, args.seed)
    rows.append(comparison("XGBoost only (no anomaly score)", frame_te, y[va], xo.predict_proba(X[va])[:, 1],
                           y[te], xo.predict_proba(X[te])[:, 1], args.medium_fpr))

    proposed = evaluate_scores(frame_te, y[te], p[te], thresholds["medium"], thresholds["high"])
    rows.append({"name": "Isolation Forest + XGBoost (proposed)", **proposed})

    no_ch = [f for f in features if f not in CHANNEL_FEATURES]
    xn = fit_xgb(XA.loc[tr, no_ch], y[tr], XA.loc[va, no_ch], y[va], spw, best_params, args.seed)
    rows.append(comparison("Isolation Forest + XGBoost, without channel/currency", frame_te, y[va],
                           xn.predict_proba(XA.loc[va, no_ch])[:, 1], y[te],
                           xn.predict_proba(XA.loc[te, no_ch])[:, 1], args.medium_fpr))

    # --- calibration, expected loss, SHAP ---
    amount = data["amount"].to_numpy()
    calibration = {
        "validation_mean_probability": round(float(p[va].mean()), 5),
        "validation_fraud_rate": round(float(y[va].mean()), 5),
        "test_mean_probability": round(float(p[te].mean()), 5),
        "test_fraud_rate": round(float(y[te].mean()), 5),
    }
    flagged_te = p[te] >= thresholds["medium"]
    fraud_amount = float(amount[te][y[te] == 1].sum())
    expected_loss = {
        "test_fraud_amount": round(fraud_amount, 2),
        "test_fraud_amount_flagged": round(float(amount[te][(y[te] == 1) & flagged_te].sum()), 2),
    }
    booster = model.get_booster()
    contribs = booster.predict(xgb.DMatrix(XA[te], feature_names=features), pred_contribs=True)
    shap_global = mean_abs_shap(contribs, features)
    fraud_rows = np.flatnonzero((y[te] == 1) & flagged_te)[:5]
    shap_examples = [
        {"scenario": [s for s in ("S1", "S2", "S3", "S4", "S5", "S6", "S7") if frame_te[s].iloc[i] == 1],
         "probability": round(float(p[te][i]), 4),
         "reasons": top_reasons(contribs[i:i + 1], features)[0]}
        for i in fraud_rows
    ]
    feedback_info = None
    if fb is not None:
        p_fb_new = correct_for_weighting(model.predict_proba(XFA)[:, 1], spw)
        feedback_info = {
            "file": "feedback.json",
            "sha256": fb.sha256,
            "exported_at": fb.exported_at,
            "rows": len(fb.y),
            "fraud": fb.fraud,
            "genuine": fb.genuine,
            "skipped": fb.skipped,
            "from_analyst": sum(1 for s in fb.sources if s == "ANALYST"),
            "from_customer": sum(1 for s in fb.sources if s == "CUSTOMER"),
            "weight": args.feedback_weight,
            # In-sample for the new model (it trained on these rows): shows the labels were learnt
            "new_at_medium": caught(p_fb_new, fb.y, thresholds["medium"]),
        }
        if (prev_meta and prev_booster is not None and prev_meta["features"] == features
                and prev_meta["depends_on"]["isolation_forest"] == detector.version):
            raw_prev = prev_booster.predict(xgb.DMatrix(XFA, feature_names=features),
                                            iteration_range=(0, prev_meta["params"]["n_trees"]))
            p_fb_prev = correct_for_weighting(raw_prev, prev_meta["params"]["scale_pos_weight"])
            feedback_info["previous_at_medium"] = caught(p_fb_prev, fb.y, prev_meta["thresholds"]["medium"])

    new_pr = proposed["pr_auc"]
    prev_pr = prev_meta["metrics"]["test"]["pr_auc"] if prev_meta else None
    if args.no_activate:
        activate, why = False, "not activated (--no-activate)"
    elif args.gate and prev_pr is not None and new_pr < prev_pr - args.max_pr_auc_drop:
        activate, why = False, (f"not activated: test PR-AUC {new_pr:.4f} is below the active "
                                f"{prev_meta['version']} ({prev_pr:.4f})")
    else:
        activate = True
        why = ("activated" if prev_pr is None else
               f"activated: test PR-AUC {new_pr:.4f} against {prev_pr:.4f} for {prev_meta['version']}")
    activation = {
        "gate": bool(args.gate),
        "max_pr_auc_drop": args.max_pr_auc_drop,
        "previous_version": prev_meta["version"] if prev_meta else None,
        "previous_test_pr_auc": prev_pr,
        "test_pr_auc": new_pr,
        "activated": activate,
        "reason": why,
    }

    levels = {
        "starting_point_0.3_0.7": {
            "medium": at_threshold(y[te], p[te], 0.3), "high": at_threshold(y[te], p[te], 0.7)
        }
    }

    meta = {
        "family": FAMILY,
        "version": version,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "depends_on": {"isolation_forest": detector.version},
        "features": features,
        "params": {**best_params, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8,
                   "n_trees": int(model.best_iteration) + 1, "scale_pos_weight": round(spw, 3),
                   "random_state": args.seed, "xgboost": xgb.__version__},
        "grid": grid_results,
        "probability": "P(fraud), corrected for scale_pos_weight",
        "dataset": {"file": args.data.name, "sha256": data_sha, "rows": int(len(data)),
                    "fraud": int(y.sum())},
        "feedback": feedback_info,
        "activation": activation,
        "split_days": SPLITS,
        "split_rows": {k: int(m.sum()) for k, m in split.items()},
        "anomaly_score_for_training_rows": f"out-of-fold over day blocks {OOF_BLOCKS}",
        "thresholds": {k: round(float(v), 6) for k, v in thresholds.items()},
        "metrics": {
            "validation": evaluate_scores(data[va], y[va], p[va], thresholds["medium"], thresholds["high"]),
            "test": proposed,
            "comparison_test": rows,
            "calibration": calibration,
            "expected_loss": expected_loss,
            "levels_at_claude_md_starting_point": levels,
        },
        "shap_mean_abs_test": shap_global,
        "shap_examples_test": shap_examples,
    }

    version_dir.mkdir(parents=True)
    booster.save_model(version_dir / "model.json")
    (version_dir / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    if fb is not None:
        shutil.copyfile(args.feedback, version_dir / "feedback.json")  # the exact labels, for traceability
    write_report(version_dir / "report.md", meta)
    if activate:
        (family_dir / "ACTIVE").write_text(version + "\n", encoding="utf-8")
    if args.result_json:
        args.result_json.write_text(json.dumps({"version": version, **activation, "feedback": feedback_info},
                                               indent=2), encoding="utf-8")

    print(f"\nSaved {version} to {version_dir}. {why[:1].upper() + why[1:]}")
    print(f"Cut-offs (validation, P(fraud)): MEDIUM >= {thresholds['medium']:.4f}, HIGH >= {thresholds['high']:.4f}")
    print("\nTest days                                             PR-AUC  ROC-AUC  R@5%FPR  Prec    Recall  F1")
    for r in rows:
        a = r["at_medium"]
        print(f"{r['name'][:53]:53s} {r['pr_auc']:.4f}  {r['roc_auc']:.4f}   {r['recall_at_5pct_fpr']:.4f}   "
              f"{a['precision']:.4f}  {a['recall']:.4f}  {a['f1']:.4f}")
    print(f"\nReport: {version_dir / 'report.md'}  ({time.time() - t0:.0f}s total)")


def feedback_lines(meta: dict) -> list[str]:
    fb, act = meta.get("feedback"), meta.get("activation")
    out = []
    if fb:
        new = fb["new_at_medium"]
        out += [
            f"Feedback loop: also trained on {fb['rows']} labelled live payments ({fb['fraud']} fraud, "
            f"{fb['genuine']} genuine; {fb['from_analyst']} labelled by analysts, {fb['from_customer']} by the "
            f"customer's reply), weight {fb['weight']:g} each. The labels are in `feedback.json`. The "
            "baselines below are trained on the dataset only.",
            "",
            f"At MEDIUM this version flags {new['fraud_flagged']} of the {new['fraud']} fraud and "
            f"{new['genuine_flagged']} of the {new['genuine']} genuine labelled payments (it trained on them)"
            + (f"; the previous version flagged {fb['previous_at_medium']['fraud_flagged']} and "
               f"{fb['previous_at_medium']['genuine_flagged']}." if fb.get("previous_at_medium") else "."),
            "",
        ]
    if act:
        out += [f"Activation: {act['reason']}.", ""]
    return out


def write_report(path: Path, meta: dict) -> None:
    m = meta["metrics"]
    t = m["test"]
    lines = [
        f"# XGBoost {meta['version']} (Isolation Forest + XGBoost)",
        "",
        f"Trained {meta['trained_at']} on `{meta['dataset']['file']}` ({meta['dataset']['rows']:,} rows, "
        f"{meta['dataset']['fraud']:,} fraud). Uses the anomaly score of Isolation Forest "
        f"{meta['depends_on']['isolation_forest']} as a feature.",
        "",
        "Split by day of January 2024: " + ", ".join(
            f"{k} days {a}-{b} ({meta['split_rows'][k]:,} rows)" for k, (a, b) in meta["split_days"].items()
        ) + ". Training rows get out-of-fold anomaly scores (forests fitted on the other day blocks).",
        "",
        f"Settings: depth {meta['params']['max_depth']}, min_child_weight {meta['params']['min_child_weight']}, "
        f"{meta['params']['n_trees']} trees (early stopping on validation PR-AUC), learning rate 0.05, "
        f"scale_pos_weight {meta['params']['scale_pos_weight']}.",
        "",
        f"Probabilities are corrected for scale_pos_weight. Mean P(fraud) on the test days "
        f"{m['calibration']['test_mean_probability']:.4f} against a fraud rate of {m['calibration']['test_fraud_rate']:.4f}.",
        "",
        *feedback_lines(meta),
        f"Cut-offs chosen on validation: MEDIUM >= {meta['thresholds']['medium']:.4f} "
        f"({meta['thresholds']['medium_fpr']:.1%} of genuine payments), HIGH >= {meta['thresholds']['high']:.4f} "
        f"({meta['thresholds']['high_fpr']:.1%}).",
        "",
        "## Test days",
        "",
        "Every model's flag cut-off flags the same share of genuine validation payments as MEDIUM above "
        "(the rules flag on one 'high' console signal).",
        "",
        "| Model | PR-AUC | ROC-AUC | Recall at 5% FPR | Precision | Recall | F1 | FPR |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in m["comparison_test"]:
        a = r["at_medium"]
        lines.append(
            f"| {r['name']} | {r['pr_auc']:.4f} | {r['roc_auc']:.4f} | {r['recall_at_5pct_fpr']:.4f} | "
            f"{a['precision']:.4f} | {a['recall']:.4f} | {a['f1']:.4f} | {a['fpr']:.4f} |"
        )
    knn = next((r for r in m["comparison_test"] if r["name"].startswith("KNN")), None)
    if knn:
        lines += ["", f"KNN prediction time: {knn['predict_ms_per_tx']} ms per transaction "
                      "(fitted on all training fraud + 100,000 genuine rows)."]
    el = m["expected_loss"]
    lines += [
        "",
        f"Fraud amount on the test days: {el['test_fraud_amount']:,.2f}; flagged at MEDIUM: "
        f"{el['test_fraud_amount_flagged']:,.2f} ({el['test_fraud_amount_flagged'] / el['test_fraud_amount']:.1%}).",
        "",
        "## Recall per fraud scenario at MEDIUM (test days)",
        "",
        "| Scenario | Fraud rows | Recall |",
        "|---|---|---|",
    ]
    for s, row in t["per_scenario_at_medium"].items():
        lines.append(f"| {s} | {row['fraud']} | " + ("not in test days |" if row["fraud"] == 0 else f"{row['recall']:.3f} |"))
    lines += ["", "## SHAP: mean |contribution| on the test days (log-odds)", "",
              "| Feature | Mean abs SHAP |", "|---|---|"]
    lines += [f"| `{k}` | {v:.4f} |" for k, v in meta["shap_mean_abs_test"].items()]
    lines += ["", "## Example reasons for caught fraud (test days)", ""]
    for ex in meta["shap_examples_test"]:
        reasons = ", ".join(f"`{r['feature']}` +{r['shap']:.2f}" for r in ex["reasons"])
        lines.append(f"- {'/'.join(ex['scenario'])}, P(fraud) {ex['probability']:.3f}: {reasons}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
