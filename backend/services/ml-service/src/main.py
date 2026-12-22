"""
SentinelPay ML Service - FastAPI application.

On start-up it loads the active Isolation Forest and XGBoost models
(models/<family>/ACTIVE), then consumes the `transactions` topic: every payment's
results go to `scores`, Isolation Forest flags also to `anomalies`.
Models are trained offline with scripts/train_isolation_forest.py and scripts/train_xgboost.py.
"""
import asyncio
import logging
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from src.api.routes import router
from src.config import get_settings
from src.kafka.consumer import get_consumer
from src.kafka.producer import get_producer
from src.ml.detector import get_detector
from src.ml.xgb_scorer import get_xgb_scorer

logging.basicConfig(format="%(message)s", level=logging.INFO)
structlog.configure(
    processors=[
        structlog.stdlib.filter_by_level,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.add_log_level,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.JSONRenderer(),
    ],
    context_class=dict,
    logger_factory=structlog.stdlib.LoggerFactory(),
    wrapper_class=structlog.stdlib.BoundLogger,
    cache_logger_on_first_use=True,
)
logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    logger.info("starting_ml_service", service=settings.service_name)

    detector = get_detector()
    try:
        detector.load(settings.ml_models_dir, settings.ml_model_version)
        logger.info("model_loaded", version=detector.version)
    except Exception as e:
        logger.error("model_load_failed", error=str(e))

    scorer = get_xgb_scorer()
    try:
        scorer.load(settings.ml_models_dir, detector.version, settings.ml_xgboost_version)
        logger.info("xgboost_loaded", version=scorer.version, isolation_forest=detector.version)
    except Exception as e:
        logger.error("xgboost_load_failed", error=str(e))

    producer = get_producer()
    producer.connect()

    consumer = get_consumer()
    consumer._producer = producer
    consumer_task = asyncio.create_task(consumer.run()) if consumer.connect() else None

    yield

    logger.info("shutting_down_ml_service")
    consumer.stop()
    if consumer_task:
        try:
            await asyncio.wait_for(consumer_task, timeout=5)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            consumer_task.cancel()
    consumer.close()
    producer.disconnect()


app = FastAPI(
    title="SentinelPay ML Service",
    description="Isolation Forest scoring for SentinelPay transactions",
    version="2.0.0",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(router)


@app.get("/")
async def root():
    return {"service": "SentinelPay ML Service", "docs": "/docs"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("src.main:app", host="127.0.0.1", port=get_settings().service_port)
