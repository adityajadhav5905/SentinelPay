"""
SentinelPay ML Service - consumer for the `transactions` topic.

For every payment ingestion publishes:
  1. read the Transaction row (data.details), which already carries the Context
     Engine features computed by ingestion
  2. score it with the active Isolation Forest, then with XGBoost (forest features
     + the forest's anomaly score), including the top SHAP reasons
  3. publish both results to the `scores` topic (every transaction)
  4. publish Isolation Forest MEDIUM / HIGH results to the `anomalies` topic
"""
import asyncio
import json

import structlog
from confluent_kafka import Consumer, KafkaError, KafkaException

from src.api.schemas import (
    AnalysisResult,
    AnomalyEvent,
    ForestResult,
    ScoreEvent,
    Severity,
    ShapReason,
    TransactionEvent,
    Verdict,
    XGBoostResult,
)
from src.config import get_settings
from src.ml.detector import get_detector
from src.ml.xgb_scorer import get_xgb_scorer

logger = structlog.get_logger()


class TransactionConsumer:
    def __init__(self, producer=None):
        self.settings = get_settings()
        self._consumer: Consumer | None = None
        self._producer = producer
        self._running = False
        self.processed = 0
        self.flagged = 0  # Isolation Forest MEDIUM / HIGH
        self.risky = 0  # XGBoost MEDIUM / HIGH
        self.skipped = 0

    @property
    def is_connected(self) -> bool:
        return self._consumer is not None

    def connect(self) -> bool:
        try:
            config = {
                "bootstrap.servers": self.settings.kafka_bootstrap_servers,
                "group.id": self.settings.kafka_group_id,
                "auto.offset.reset": "earliest",
                "enable.auto.commit": True,
            }
            if self.settings.kafka_security_protocol != "PLAINTEXT":
                config.update({
                    "security.protocol": self.settings.kafka_security_protocol,
                    "sasl.mechanism": self.settings.kafka_sasl_mechanism,
                    "sasl.username": self.settings.kafka_sasl_username,
                    "sasl.password": self.settings.kafka_sasl_password,
                })
            self._consumer = Consumer(config)
            self._consumer.subscribe([self.settings.kafka_transactions_topic])
            logger.info("kafka_consumer_connected", topic=self.settings.kafka_transactions_topic)
            return True
        except Exception as e:
            logger.error("kafka_consumer_connection_failed", error=str(e))
            self._consumer = None
            return False

    def stop(self) -> None:
        self._running = False

    def close(self) -> None:
        if self._consumer:
            self._consumer.close()
            self._consumer = None
            logger.info("kafka_consumer_disconnected")

    async def run(self) -> None:
        if not self._consumer and not self.connect():
            return
        self._running = True
        logger.info("kafka_consumer_started")
        while self._running:
            try:
                # poll() blocks; run it in a thread so the API stays responsive.
                msg = await asyncio.to_thread(self._consumer.poll, 1.0)
                if msg is None:
                    continue
                if msg.error():
                    if msg.error().code() != KafkaError._PARTITION_EOF:
                        logger.error("kafka_error", error=str(msg.error()))
                    continue
                await self._process(msg.value())
            except KafkaException as e:
                logger.error("kafka_exception", error=str(e))
                await asyncio.sleep(1)
            except Exception as e:
                logger.error("consumer_loop_error", error=str(e))
                await asyncio.sleep(1)

    async def _process(self, value: bytes) -> None:
        try:
            event = TransactionEvent.model_validate(json.loads(value.decode("utf-8")))
        except Exception as e:
            self.skipped += 1
            logger.warning("unreadable_transaction_event", error=str(e))
            return

        details = event.data.details
        if not details:
            self.skipped += 1
            logger.warning("transaction_without_details", tx_id=event.data.tx_id)
            return

        detector = get_detector()
        if not detector.is_loaded:
            self.skipped += 1
            logger.warning("model_not_loaded_skipping", tx_id=event.data.tx_id)
            return

        try:
            result = detector.score_transaction(details)
        except ValueError as e:  # missing feature fields
            self.skipped += 1
            logger.warning("transaction_not_scored", tx_id=event.data.tx_id, error=str(e))
            return

        risk = None
        scorer = get_xgb_scorer()
        if scorer.is_loaded:
            try:
                risk = scorer.score(result.features, result.exact_score, result.raw)
            except Exception as e:  # keep the forest result even if XGBoost fails
                logger.error("xgboost_scoring_failed", tx_id=event.data.tx_id, error=str(e))

        self.processed += 1
        logger.info(
            "transaction_scored",
            tx_id=event.data.tx_id,
            score=result.score,
            severity=result.severity,
            fraud_probability=risk.probability if risk else None,
            risk_level=risk.risk_level if risk else None,
        )
        if not self._producer:
            logger.warning("no_producer_configured_skipping_publish")
            return

        await self._producer.produce_score(ScoreEvent(
            meta=event.meta,
            tx_id=event.data.tx_id,
            isolation_forest=ForestResult(
                model_version=detector.version or "unknown",
                score=result.score,
                severity=Severity(result.severity),
                flags=result.flags,
                explanation=result.explanation,
            ),
            xgboost=XGBoostResult(
                model_version=scorer.version or "unknown",
                fraud_probability=risk.probability,
                risk_level=Severity(risk.risk_level),
                expected_loss=risk.expected_loss,
                reasons=[ShapReason(**r) for r in risk.reasons],
            ) if risk else None,
        ))
        if risk and risk.risk_level != "LOW":
            self.risky += 1

        if result.severity == "LOW":
            return
        self.flagged += 1
        anomaly = AnomalyEvent(
            meta=event.meta,
            data=event.data.model_copy(update={"details": None}),
            analysis=AnalysisResult(
                rule_flags=result.flags,
                ml_score=result.score,
                ml_prediction="ANOMALY",
                model_version=detector.version or "unknown",
            ),
            verdict=Verdict(final_severity=Severity(result.severity), explanation=result.explanation),
        )
        await self._producer.produce_anomaly(anomaly)
        logger.info("anomaly_published", tx_id=event.data.tx_id, severity=result.severity)


_consumer: TransactionConsumer | None = None


def get_consumer() -> TransactionConsumer:
    global _consumer
    if _consumer is None:
        _consumer = TransactionConsumer()
    return _consumer
