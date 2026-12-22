"""
Retraining XGBoost from the console (the feedback loop).

The admin service sends the labelled live payments; this module saves them and runs
scripts/train_xgboost.py in a separate process (training takes a few minutes and must not
block live scoring):

    py scripts/train_xgboost.py --feedback <file> --gate --skip-knn --result-json <file>

The script saves a new version and activates it only when its test PR-AUC is not below the
active version's (--gate). When it was activated, the new model is loaded straight away, so
live scoring switches without a restart. One job at a time.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import structlog

logger = structlog.get_logger()

SERVICE_DIR = Path(__file__).resolve().parents[2]
SCRIPT = SERVICE_DIR / "scripts" / "train_xgboost.py"
LOG_TAIL_LINES = 40


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class RetrainJob:
    def __init__(self, models_dir: Path, dataset: Path, on_activated: Callable[[str], None]):
        self.models_dir = Path(models_dir)
        self.dataset = Path(dataset)
        self.on_activated = on_activated
        self._lock = threading.Lock()
        self.state: dict[str, Any] = {"status": "idle"}

    @property
    def work_dir(self) -> Path:
        return self.models_dir / "xgboost" / "retrain"

    def status(self) -> dict[str, Any]:
        with self._lock:
            out = dict(self.state)
        log = self.work_dir / "train.log"
        if out.get("status") == "running" and log.exists():
            out["log"] = log.read_text(encoding="utf-8", errors="replace").splitlines()[-LOG_TAIL_LINES:]
        return out

    def start(self, rows: list[dict], requested_by: str | None) -> dict[str, Any]:
        """Starts a run. Raises ValueError (bad request) or RuntimeError (cannot run now)."""
        if not rows:
            raise ValueError("No labelled payments to train on")
        if not self.dataset.exists():
            raise RuntimeError(
                f"The dataset is needed to retrain and was not found at {self.dataset}. "
                "Put FraudX_SimS.csv in the repository's dataset/ folder."
            )
        with self._lock:
            if self.state.get("status") == "running":
                raise RuntimeError("A retraining run is already in progress")
            self.work_dir.mkdir(parents=True, exist_ok=True)
            feedback = self.work_dir / "feedback.json"
            result = self.work_dir / "result.json"
            log = self.work_dir / "train.log"
            result.unlink(missing_ok=True)
            feedback.write_text(
                json.dumps({"exportedAt": _now(), "requestedBy": requested_by, "rows": rows}, indent=1),
                encoding="utf-8",
            )
            cmd = [
                sys.executable, str(SCRIPT),
                "--data", str(self.dataset),
                "--feedback", str(feedback),
                "--gate", "--skip-knn",
                "--result-json", str(result),
            ]
            log_file = log.open("w", encoding="utf-8")
            proc = subprocess.Popen(
                cmd, cwd=SERVICE_DIR, stdout=log_file, stderr=subprocess.STDOUT,
                env={**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8"},
            )
            self.state = {
                "status": "running",
                "startedAt": _now(),
                "requestedBy": requested_by,
                "labelledPayments": len(rows),
            }
        threading.Thread(target=self._wait, args=(proc, log_file, result), daemon=True).start()
        logger.info("xgboost_retrain_started", rows=len(rows), requested_by=requested_by)
        return self.status()

    def _wait(self, proc: subprocess.Popen, log_file, result: Path) -> None:
        code = proc.wait()
        log_file.close()
        log_lines = (self.work_dir / "train.log").read_text(encoding="utf-8", errors="replace").splitlines()
        summary = None
        if code == 0 and result.exists():
            summary = json.loads(result.read_text(encoding="utf-8"))
        state = {
            **self.state,
            "status": "succeeded" if summary else "failed",
            "finishedAt": _now(),
            "exitCode": code,
            "result": summary,
            "log": log_lines[-LOG_TAIL_LINES:],
        }
        if summary and summary.get("activated"):
            try:
                self.on_activated(summary["version"])
            except Exception as e:  # saved and active on disk; it loads on the next restart
                state["loadError"] = str(e)
                logger.error("xgboost_reload_failed", error=str(e))
        with self._lock:
            self.state = state
        logger.info("xgboost_retrain_finished", status=state["status"], result=summary)


_job: RetrainJob | None = None


def get_retrain_job(models_dir: Path, dataset: Path, on_activated: Callable[[str], None]) -> RetrainJob:
    global _job
    if _job is None:
        _job = RetrainJob(models_dir, dataset, on_activated)
    return _job
