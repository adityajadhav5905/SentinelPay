"""
Investigation worker: Kafka in, agent, Kafka out.

investigation-requests ──► priority queue ──► agent (one at a time) ──► investigations
                            3 blocked, 2 flagged / manual, 1 audit;
                            ties: larger expected loss first (CLAUDE.md: expected loss
                            = P(fraud) x amount, for alert prioritisation)

Requests are committed when they are read. If the service stops with requests still queued,
they are not lost: on start-up the worker re-queues every payment that was sent for
investigation in the last day but has no result yet (read from Postgres).
"""
from __future__ import annotations

import asyncio
import heapq
import itertools
import json
import threading
from typing import Any

import structlog
from confluent_kafka import Consumer, KafkaError, Producer
from confluent_kafka.admin import AdminClient, NewTopic

from src import db
from src.agent import InvestigationResult, Toolbox, TransactionNotFound, build_agent
from src.config import get_settings
from src.knowledge import KnowledgeBase, Passage, get_knowledge_base
from src.llm import get_llm

logger = structlog.get_logger()

PRIORITY = {"RISK": 2, "MANUAL": 2, "AUDIT": 1}


class ServiceToolbox(Toolbox):
    """The agent's tools backed by Postgres and the ChromaDB knowledge base."""

    def __init__(self, kb: KnowledgeBase):
        self.kb = kb

    def load(self, tx_id: str):
        with db.connect() as conn:
            tx = db.load_transaction(conn, tx_id)
            if tx is None:
                return None
            history = db.customer_history(conn, tx["customerId"], tx["timestamp"])
        return tx, history

    def fraud_links(self, tx: dict[str, Any]) -> dict[str, Any]:
        with db.connect() as conn:
            return db.fraud_links(conn, tx["txId"], tx["deviceId"], tx["merchantId"], tx["customerId"])

    def typologies(self, signals: set[str], query: str) -> list[Passage]:
        return self.kb.match_signals(signals, query, k=3)

    def search(self, query: str, kinds: list[str], exclude_tx: str | None, k: int) -> list[Passage]:
        return self.kb.search(query, k=k, kinds=kinds, exclude_tx=exclude_tx)


class InvestigationWorker:
    def __init__(self):
        self.settings = get_settings()
        self.kb = get_knowledge_base()
        self.llm = get_llm()
        self.run_agent = build_agent(ServiceToolbox(self.kb), self.llm, self.settings.agent_max_llm_calls)
        self._queue: list[tuple[int, float, int, str, str]] = []
        self._queued: dict[str, str] = {}  # tx_id -> trigger
        # Investigated by this process: start-up recovery and Kafka can both deliver the same
        # request, so automatic requests (RISK, AUDIT) run once; MANUAL always runs again.
        self._done: set[str] = set()
        self._counter = itertools.count()
        self._lock = threading.Lock()
        self._wakeup = asyncio.Event()
        self._consumer: Consumer | None = None
        self._producer: Producer | None = None
        self._running = False
        self.completed = 0
        self.by_model: dict[str, int] = {}
        self.failed = 0
        self.current: str | None = None
        self.last_error: str | None = None

    # ---------------- queue ----------------
    def enqueue(self, tx_id: str, trigger: str, priority: int, expected_loss: float | None) -> bool:
        with self._lock:
            if trigger != "MANUAL" and (tx_id in self._queued or tx_id in self._done):
                return False
            self._queued[tx_id] = trigger
            heapq.heappush(self._queue, (-priority, -(expected_loss or 0.0), next(self._counter), tx_id, trigger))
        self._wakeup.set()
        return True

    def _pop(self) -> tuple[str, str] | None:
        with self._lock:
            while self._queue:
                _, _, _, tx_id, trigger = heapq.heappop(self._queue)
                if self._queued.get(tx_id) == trigger:
                    del self._queued[tx_id]
                    return tx_id, trigger
            return None

    @property
    def queue_size(self) -> int:
        with self._lock:
            return len(self._queued)

    # ---------------- Kafka ----------------
    def connect(self) -> bool:
        s = self.settings
        try:
            admin = AdminClient({"bootstrap.servers": s.kafka_bootstrap_servers})
            existing = admin.list_topics(timeout=10).topics
            missing = [t for t in (s.kafka_requests_topic, s.kafka_investigations_topic) if t not in existing]
            if missing:
                for f in admin.create_topics([NewTopic(t, num_partitions=1, replication_factor=1) for t in missing]).values():
                    try:
                        f.result(10)
                    except Exception as e:  # created meanwhile by another service
                        logger.info("topic_create_skipped", error=str(e))
            self._producer = Producer({"bootstrap.servers": s.kafka_bootstrap_servers, "client.id": f"{s.service_name}-producer"})
            self._consumer = Consumer({
                "bootstrap.servers": s.kafka_bootstrap_servers,
                "group.id": s.kafka_group_id,
                "auto.offset.reset": "earliest",
                "enable.auto.commit": True,
            })
            self._consumer.subscribe([s.kafka_requests_topic])
            logger.info("kafka_connected", requests=s.kafka_requests_topic, results=s.kafka_investigations_topic)
            return True
        except Exception as e:
            logger.error("kafka_connect_failed", error=str(e))
            self._consumer = self._producer = None
            return False

    @property
    def kafka_connected(self) -> bool:
        return self._consumer is not None

    def _poll(self) -> list[dict[str, Any]]:
        out = []
        assert self._consumer is not None
        for msg in self._consumer.consume(num_messages=100, timeout=1.0):
            if msg.error():
                if msg.error().code() != KafkaError._PARTITION_EOF:
                    logger.warning("kafka_message_error", error=str(msg.error()))
                continue
            try:
                out.append(json.loads(msg.value()))
            except (ValueError, TypeError):
                logger.warning("bad_request_message")
        return out

    def publish(self, result: InvestigationResult) -> None:
        if self._producer is None:
            return
        self._producer.produce(
            self.settings.kafka_investigations_topic,
            key=result.tx_id,
            value=json.dumps(result.event(self.settings.service_name), default=str),
        )
        self._producer.poll(0)

    # ---------------- loops ----------------
    async def consume_loop(self) -> None:
        self._running = True
        while self._running and self._consumer is not None:
            try:
                requests = await asyncio.to_thread(self._poll)
            except Exception as e:
                logger.error("kafka_poll_failed", error=str(e))
                await asyncio.sleep(2)
                continue
            for r in requests:
                tx_id, trigger = r.get("tx_id"), r.get("trigger", "RISK")
                if not tx_id:
                    continue
                priority = int(r.get("priority") or PRIORITY.get(trigger, 1))
                if self.enqueue(tx_id, trigger, priority, r.get("expected_loss")):
                    logger.info("investigation_queued", tx_id=tx_id, trigger=trigger, priority=priority, queue=self.queue_size)

    async def work_loop(self) -> None:
        self._running = True
        while self._running:
            item = self._pop()
            if item is None:
                self._wakeup.clear()
                try:
                    await asyncio.wait_for(self._wakeup.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    pass
                continue
            tx_id, trigger = item
            self.current = tx_id
            try:
                result = await asyncio.to_thread(self.run_agent, tx_id, trigger)
                self.publish(result)
                with self._lock:
                    self._done.add(tx_id)
                self.completed += 1
                self.by_model[result.model] = self.by_model.get(result.model, 0) + 1
                logger.info("investigation_done", tx_id=tx_id, action=result.recommended_action,
                            confidence=result.confidence, model=result.model, ms=result.duration_ms)
            except TransactionNotFound:
                logger.warning("investigation_unknown_transaction", tx_id=tx_id)
            except Exception as e:
                self.failed += 1
                self.last_error = f"{tx_id}: {e}"[:300]
                logger.exception("investigation_failed", tx_id=tx_id)
            finally:
                self.current = None

    async def cases_loop(self) -> None:
        """Keep the confirmed fraud cases in the knowledge base up to date."""
        self._running = True
        while self._running:
            try:
                def sync():
                    with db.connect() as conn:
                        self.kb.sync_cases(db.confirmed_fraud_cases(conn))
                await asyncio.to_thread(sync)
            except Exception as e:
                logger.warning("cases_sync_failed", error=str(e))
            for _ in range(self.settings.cases_refresh_s):
                if not self._running:
                    return
                await asyncio.sleep(1)

    def recover_pending(self) -> int:
        """Re-queue payments sent for investigation in the last day that have no result yet."""
        with db.connect() as conn:
            rows = conn.execute(
                """
                SELECT t."txId", t.investigation, t.decision, t."expectedLoss"
                FROM transactions t
                WHERE t.investigation IS NOT NULL AND t."decidedAt" > NOW() - INTERVAL '1 day'
                  AND NOT EXISTS (SELECT 1 FROM investigations i WHERE i."transactionId" = t.id)
                """
            ).fetchall()
        for r in rows:
            priority = 3 if r["decision"] == "BLOCKED" else PRIORITY.get(r["investigation"], 1)
            self.enqueue(r["txId"], r["investigation"], priority, r["expectedLoss"])
        return len(rows)

    def stop(self) -> None:
        self._running = False
        self._wakeup.set()

    def close(self) -> None:
        if self._consumer is not None:
            self._consumer.close()
        if self._producer is not None:
            self._producer.flush(5)

    def status(self) -> dict[str, Any]:
        return {
            "queue": self.queue_size,
            "current": self.current,
            "completed": self.completed,
            "byModel": self.by_model,
            "failed": self.failed,
            "lastError": self.last_error,
        }


_worker: InvestigationWorker | None = None


def get_worker() -> InvestigationWorker:
    global _worker
    if _worker is None:
        _worker = InvestigationWorker()
    return _worker
