"""
SentinelPay Investigation Service - FastAPI application (port 8001).

On start-up it opens the knowledge base (ChromaDB on disk), indexes knowledge/ when it changed,
then consumes `investigation-requests`, runs the LangGraph agent one payment at a time and
publishes each result to `investigations`, where the analytics service stores it and applies
policy validation. Without GEMINI_API_KEY the agent still runs and writes rule-based summaries.
"""
import asyncio
import logging
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from src.agent import TransactionNotFound
from src.config import get_settings
from src.knowledge import get_knowledge_base
from src.llm import get_llm
from src.worker import get_worker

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
    llm = get_llm()
    logger.info("starting_investigation_service", llm_configured=llm.configured, model=llm.name)

    kb = get_knowledge_base()
    try:
        await asyncio.to_thread(kb.open)
        await asyncio.to_thread(kb.index_documents)
    except Exception as e:
        logger.error("knowledge_base_failed", error=str(e))

    worker = get_worker()
    tasks = [asyncio.create_task(worker.work_loop()), asyncio.create_task(worker.cases_loop())]
    try:
        recovered = await asyncio.to_thread(worker.recover_pending)
        if recovered:
            logger.info("investigations_recovered", count=recovered)
    except Exception as e:
        logger.error("recover_pending_failed", error=str(e))
    if await asyncio.to_thread(worker.connect):
        tasks.append(asyncio.create_task(worker.consume_loop()))

    yield

    logger.info("shutting_down_investigation_service")
    worker.stop()
    for t in tasks:
        try:
            await asyncio.wait_for(t, timeout=5)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            t.cancel()
    worker.close()


app = FastAPI(
    title="SentinelPay Investigation Service",
    description="LangGraph investigation agent with RAG over the fraud knowledge base (ChromaDB) and Gemini",
    version="1.0.0",
    lifespan=lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/")
async def root():
    return {"service": "SentinelPay Investigation Service", "docs": "/docs"}


@app.get("/v1/health")
async def health():
    kb, worker, llm = get_knowledge_base(), get_worker(), get_llm()
    return {
        "status": "healthy" if kb.ready else "degraded",
        "knowledge_ready": kb.ready,
        "llm_configured": llm.configured,
        "model": llm.name,
        "kafka_connected": worker.kafka_connected,
    }


@app.get("/v1/status")
async def status():
    """Queue, results so far, Gemini usage against the free-tier limits, knowledge base size."""
    kb = get_knowledge_base()
    return {
        "agent": get_worker().status(),
        "llm": get_llm().status(),
        "knowledge": {"ready": kb.ready, "documents": kb.documents, "passages": kb.passages, "confirmedCases": kb.cases},
    }


@app.get("/v1/knowledge/search")
async def knowledge_search(q: str = Query(min_length=2), k: int = Query(default=4, ge=1, le=10)):
    """Search the knowledge base the way the agent does (for checking what it can find)."""
    found = await asyncio.to_thread(get_knowledge_base().search, q, k)
    return [{**p.source(), "distance": p.distance, "text": p.text} for p in found]


@app.post("/v1/investigate/{tx_id}")
async def investigate_now(tx_id: str, publish: bool = False):
    """
    Run the agent on one payment now and return the result (for testing and demos).
    With publish=true the result is also sent to analytics like a queued investigation.
    """
    worker = get_worker()
    try:
        result = await asyncio.to_thread(worker.run_agent, tx_id, "MANUAL")
    except TransactionNotFound:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if publish:
        worker.publish(result)
    return result.event(get_settings().service_name)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("src.main:app", host="127.0.0.1", port=get_settings().service_port)
