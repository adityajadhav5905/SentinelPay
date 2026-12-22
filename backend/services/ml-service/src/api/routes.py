"""SentinelPay ML Service - REST API."""
import json
import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.api.schemas import HealthResponse, ScoreRequest, ScoreResponse, Severity, ShapReason, XGBoostResult
from src.config import get_settings
from src.kafka.consumer import get_consumer
from src.ml.detector import MODEL_FAMILY, get_detector
from src.ml.xgb_scorer import MODEL_FAMILY as XGB_FAMILY
from src.ml.retrain import get_retrain_job
from src.ml.xgb_scorer import get_xgb_scorer

router = APIRouter(prefix="/v1", tags=["ml"])


@router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    detector = get_detector()
    return HealthResponse(
        status="healthy" if detector.is_loaded else "degraded",
        model_version=detector.version,
        xgboost_version=get_xgb_scorer().version,
        kafka_connected=get_consumer().is_connected,
    )


@router.get("/model")
async def model_info() -> dict:
    """The active model's metadata: features, cut-offs, split and test metrics."""
    detector = get_detector()
    if not detector.is_loaded or detector.metadata is None:
        raise HTTPException(status_code=503, detail="No model loaded")
    meta = detector.metadata
    consumer = get_consumer()
    return {
        "family": meta["family"],
        "version": meta["version"],
        "trainedAt": meta["trained_at"],
        "score": meta["score"],
        "features": meta["features"],
        "params": meta["params"],
        "dataset": meta["dataset"],
        "splitDays": meta["split_days"],
        "splitRows": meta["split_rows"],
        "trainRowsGenuine": meta["train_rows_genuine"],
        "thresholds": meta["thresholds"],
        "metrics": meta["metrics"],
        "live": {
            "scored": consumer.processed,
            "flagged": consumer.flagged,
            "risky": consumer.risky,
            "skipped": consumer.skipped,
        },
    }


@router.get("/xgboost")
async def xgboost_info() -> dict:
    """The active XGBoost model: settings, cut-offs, comparison with the baselines, SHAP ranking."""
    scorer = get_xgb_scorer()
    if not scorer.is_loaded or scorer.metadata is None:
        raise HTTPException(status_code=503, detail="No XGBoost model loaded")
    meta = scorer.metadata
    m = meta["metrics"]
    return {
        "family": meta["family"],
        "version": meta["version"],
        "trainedAt": meta["trained_at"],
        "dependsOn": meta["depends_on"],
        "features": meta["features"],
        "params": meta["params"],
        "dataset": meta["dataset"],
        "splitDays": meta["split_days"],
        "thresholds": meta["thresholds"],
        "test": m["test"],
        "comparison": [
            {k: r[k] for k in ("name", "pr_auc", "roc_auc", "recall_at_5pct_fpr", "at_medium")}
            for r in m["comparison_test"]
        ],
        "calibration": m["calibration"],
        "expectedLoss": m["expected_loss"],
        "shapMeanAbs": meta["shap_mean_abs_test"],
        "feedback": meta.get("feedback"),
        "activation": meta.get("activation"),
        "live": {"scored": get_consumer().processed, "risky": get_consumer().risky},
    }


def _versions(family: str, loaded: str | None) -> tuple[str | None, list[dict]]:
    family_dir = Path(get_settings().ml_models_dir) / family
    active_file = family_dir / "ACTIVE"
    active = active_file.read_text(encoding="utf-8").strip() if active_file.exists() else None
    versions = []
    for meta_file in family_dir.glob("*/metadata.json"):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        test = meta.get("metrics", {}).get("test", {})
        versions.append({
            "family": family,
            "version": meta.get("version", meta_file.parent.name),
            "trainedAt": meta.get("trained_at"),
            "features": len(meta.get("features", [])),
            "testPrAuc": test.get("pr_auc"),
            "testRecallAt5pctFpr": test.get("recall_at_5pct_fpr"),
            "feedbackRows": (meta.get("feedback") or {}).get("rows"),
            "activationReason": (meta.get("activation") or {}).get("reason"),
            "isActive": meta_file.parent.name == active,
            "isLoaded": meta_file.parent.name == loaded,
        })
    versions.sort(key=lambda v: v["trainedAt"] or "", reverse=True)
    return active, versions


@router.get("/models")
async def list_versions() -> dict:
    """Every saved Isolation Forest and XGBoost version, newest first, with its test results."""
    active, forests = _versions(MODEL_FAMILY, get_detector().version)
    xgb_active, boosters = _versions(XGB_FAMILY, get_xgb_scorer().version)
    return {"active": active, "versions": forests, "xgboostActive": xgb_active, "xgboostVersions": boosters}


def _retrain_job():
    settings = get_settings()

    def load_activated(version: str) -> None:
        get_xgb_scorer().load(settings.ml_models_dir, get_detector().version, version)

    return get_retrain_job(settings.ml_models_dir, settings.ml_dataset_path, load_activated)


class RetrainRequest(BaseModel):
    rows: list[dict] = Field(description="labelled live payments, see src/ml/feedback.py")
    requested_by: str | None = Field(default=None, alias="requestedBy")


@router.post("/xgboost/retrain", status_code=202)
async def retrain(request: RetrainRequest) -> dict:
    """
    Retrains XGBoost with the labelled live payments (the feedback loop), in the background.
    The new version is activated, and loaded, only if its test PR-AUC is not below the active one's.
    """
    try:
        return _retrain_job().start(request.rows, request.requested_by)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


@router.get("/xgboost/retrain")
async def retrain_status() -> dict:
    """The current or last retraining run: running / succeeded / failed, its result and log."""
    return _retrain_job().status()


class ActivateRequest(BaseModel):
    version: str


@router.post("/xgboost/activate")
async def activate(request: ActivateRequest) -> dict:
    """Makes a saved XGBoost version the live one (also to roll back), without a restart."""
    settings = get_settings()
    family_dir = Path(settings.ml_models_dir) / XGB_FAMILY
    if not re.fullmatch(r"v\d+\.\d+\.\d+", request.version) or not (family_dir / request.version / "metadata.json").exists():
        raise HTTPException(status_code=404, detail=f"No saved XGBoost version {request.version}")
    if _retrain_job().status().get("status") == "running":
        raise HTTPException(status_code=409, detail="Wait for the retraining run to finish")
    try:
        get_xgb_scorer().load(settings.ml_models_dir, get_detector().version, request.version)
    except Exception as e:
        raise HTTPException(status_code=409, detail=f"Cannot load {request.version}: {e}") from e
    (family_dir / "ACTIVE").write_text(request.version + "\n", encoding="utf-8")
    return {"version": request.version, "active": True}


@router.post("/score", response_model=ScoreResponse)
async def score(request: ScoreRequest) -> ScoreResponse:
    """Scores one transaction given its raw fields (for testing; nothing is published)."""
    detector = get_detector()
    if not detector.is_loaded:
        raise HTTPException(status_code=503, detail="No model loaded")
    result = detector.score_transaction(request.model_dump())
    scorer = get_xgb_scorer()
    xgb_result = None
    if scorer.is_loaded:
        risk = scorer.score(result.features, result.exact_score, result.raw)
        xgb_result = XGBoostResult(
            model_version=scorer.version or "unknown",
            fraud_probability=risk.probability,
            risk_level=Severity(risk.risk_level),
            expected_loss=risk.expected_loss,
            reasons=[ShapReason(**r) for r in risk.reasons],
        )
    return ScoreResponse(
        score=result.score,
        severity=Severity(result.severity),
        flagged=result.severity != "LOW",
        flags=result.flags,
        reasons=result.reasons,
        explanation=result.explanation,
        model_version=detector.version or "unknown",
        xgboost=xgb_result,
    )
