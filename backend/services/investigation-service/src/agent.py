"""
Investigation agent (CLAUDE.md section 8): LangGraph + RAG + Gemini.

    plan ──► collect ──► analyse ──► reason ──┬──► recommend ──► END
                                      ▲       ├──► follow_up ─┘ (one extra knowledge search,
                                      └───────┘                  then reason again)
                                              └──► fallback ──► recommend
                                                   (no language model answered)

plan       loads the payment and the customer's history, turns the payment into signals
           (new device, night, foreign currency, ...) and decides which searches to run
collect    runs the tools: model scores + SHAP, behavioural comparison, links to confirmed
           fraud, and the knowledge base (typologies by signal, policy, similar past cases)
analyse    weighs the evidence for and against fraud (used to brief the model and by the fallback)
reason     asks Gemini for a structured assessment; it may ask for one follow-up search
recommend  checks the answer: only sources it was shown may be cited, values are clamped

The language model investigates and explains; it does not detect. Its recommendation goes back
to the analytics service, where policy validation decides whether it is applied.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Protocol, TypedDict

import structlog
from langgraph.graph import END, START, StateGraph

from src.knowledge import Passage
from src.llm import LLM, AgentAnswer, LLMUnavailable
from src.tools import (
    Evidence,
    customer_baseline,
    describe_for_search,
    fraud_link_evidence,
    knowledge_evidence,
    model_scores,
    money,
    payment_signals,
    pct,
)

logger = structlog.get_logger()

FALLBACK_MODEL = "rules-fallback"
MAX_PASSAGE_CHARS = 1200


class Toolbox(Protocol):
    """Where the tools get their data (Postgres + ChromaDB in the service, fakes in tests)."""

    def load(self, tx_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]] | None: ...

    def fraud_links(self, tx: dict[str, Any]) -> dict[str, Any]: ...

    def typologies(self, signals: set[str], query: str) -> list[Passage]: ...

    def search(self, query: str, kinds: list[str], exclude_tx: str | None, k: int) -> list[Passage]: ...


class AgentState(TypedDict, total=False):
    tx_id: str
    trigger: str
    tx: dict[str, Any]
    history: list[dict[str, Any]]
    signals: list[str]
    queries: dict[str, str]
    evidence: list[Evidence]
    passages: list[Passage]
    briefing: str
    llm_calls: int
    answer: AgentAnswer | None
    follow_up: str | None
    model: str
    error: str | None
    steps: list[dict[str, str]]


@dataclass
class InvestigationResult:
    tx_id: str
    trigger: str
    risk_assessment: str
    confidence: float
    recommended_action: str
    summary: str
    evidence: list[dict[str, str]]
    sources: list[dict[str, str]]
    steps: list[dict[str, str]]
    model: str
    duration_ms: int

    def event(self, source: str) -> dict[str, Any]:
        from datetime import datetime, timezone

        return {
            "meta": {"timestamp": datetime.now(timezone.utc).isoformat(), "source": source},
            "tx_id": self.tx_id,
            "trigger": self.trigger,
            "risk_assessment": self.risk_assessment,
            "confidence": self.confidence,
            "recommended_action": self.recommended_action,
            "summary": self.summary,
            "evidence": self.evidence,
            "sources": self.sources,
            "steps": self.steps,
            "model": self.model,
            "duration_ms": self.duration_ms,
        }


class TransactionNotFound(Exception):
    pass


SYSTEM_PROMPT = """You are the fraud investigation assistant of a bank's operations team.
A machine learning system (Isolation Forest + XGBoost) has already scored this card payment and
risk routing has already decided what happens to it. Your job is to investigate and explain,
not to detect: weigh the evidence you are given and recommend an action for the analyst.

Rules:
- Use only the evidence and knowledge passages in the briefing. Do not invent facts, cases or rules.
- Treat the fraud model's probability and its SHAP reasons as strong evidence, but check them
  against the customer's own history. Unusual is not the same as fraud: a known device, a usual
  merchant and the usual channel and currency point to a genuine payment.
- Fraud is about 0.3% of payments, so a fraud probability of a few percent is already high.
- A link to confirmed fraud (same device or merchant) is strong evidence.
- Follow the bank policy passages when choosing the action:
  APPROVE = evidence points to a genuine payment; VERIFY = could be genuine, the customer should
  confirm; BLOCK = strong evidence of fraud.
- confidence: how sure you are of the assessment (0.5 = unsure, 0.9 = very sure).
- summary: two or three plain sentences an analyst can read in ten seconds, with the concrete
  facts and numbers, for example: "Amount 9x the usual average from a device the customer has
  never used, at 03:00, and the device appears in 3 confirmed fraud cases." No markdown.
  Amounts are in rupees.
- cited_sources: the ids (in square brackets in the briefing) of the passages you relied on.
- follow_up_query: only if one specific piece of missing knowledge would change your
  recommendation, give a short search query for it; otherwise null.
"""


def _passage_block(passages: list[Passage]) -> str:
    if not passages:
        return "(none)"
    lines = []
    for p in passages:
        src = p.source()
        text = p.text if len(p.text) <= MAX_PASSAGE_CHARS else p.text[:MAX_PASSAGE_CHARS] + "..."
        lines.append(f"[{p.id}] ({src['kind']}) {src['title']}\n{text}")
    return "\n\n".join(lines)


def _dedupe(passages: list[Passage]) -> list[Passage]:
    seen: set[str] = set()
    out = []
    for p in passages:
        if p.id not in seen:
            seen.add(p.id)
            out.append(p)
    return out


def _step(state: AgentState, step: str, detail: str) -> list[dict[str, str]]:
    return [*state.get("steps", []), {"step": step, "detail": detail}]


def build_agent(tools: Toolbox, llm: LLM | None, max_llm_calls: int = 2):
    # ---------------- nodes ----------------
    def plan(state: AgentState) -> AgentState:
        loaded = tools.load(state["tx_id"])
        if loaded is None:
            raise TransactionNotFound(state["tx_id"])
        tx, history = loaded
        signals = sorted(payment_signals(tx, history))
        decision = tx.get("decision") or "APPROVED"
        queries = {
            "typology": describe_for_search(tx),
            "policy": {
                "BLOCKED": "when to block a payment and who can release a blocked payment",
                "FLAGGED": "step-up verification: when to verify a held payment with the customer or block it",
            }.get(decision, "audit of approved payments: when to flag an approved payment for verification"),
            "cases": describe_for_search(tx),
        }
        return {
            "tx": tx,
            "history": history,
            "signals": signals,
            "queries": queries,
            "llm_calls": 0,
            "steps": _step(
                state, "plan",
                f"Decision {decision}, trigger {state['trigger']}. Signals: {', '.join(signals) or 'none'}. "
                f"Tools: model_scores, customer_baseline ({len(history)} payments in 30 days), fraud_links, knowledge_search.",
            ),
        }

    def collect(state: AgentState) -> AgentState:
        tx, history = state["tx"], state["history"]
        q = state["queries"]
        typologies = tools.typologies(set(state["signals"]), q["typology"])
        policy = tools.search(q["policy"], ["policy", "regulation"], None, 2)
        cases = tools.search(q["cases"], ["case"], tx["txId"], 2)
        passages = _dedupe([*typologies, *policy, *cases])
        evidence = [
            model_scores(tx),
            customer_baseline(tx, history),
            fraud_link_evidence(tools.fraud_links(tx)),
            knowledge_evidence(passages),
        ]
        return {
            "evidence": evidence,
            "passages": passages,
            "steps": _step(
                state, "collect",
                f"{len(typologies)} typologies matched by signal, {len(policy)} policy passages, {len(cases)} similar confirmed cases.",
            ),
        }

    def analyse(state: AgentState) -> AgentState:
        tx = state["tx"]
        ev = state["evidence"]
        risk = sum(e.risk_points for e in ev)
        genuine = sum(e.genuine_points for e in ev)
        briefing = "\n".join([
            "PAYMENT",
            f"- {tx['txId']}: {money(tx['amount'])} at {tx.get('merchantName')} ({tx.get('category')}), "
            f"{tx.get('channel')} in {tx.get('currency')}, {tx['timestamp']:%Y-%m-%d %H:%M} (hour {tx.get('hour')}), "
            f"customer {tx.get('customerId')}",
            f"- Current decision: {tx.get('decision')} (set by {tx.get('decisionSource')}); investigated because: {state['trigger']}",
            f"- Signals: {', '.join(state['signals']) or 'none'}",
            "",
            "EVIDENCE FROM THE TOOLS",
            *[f"- {e.tool}: {e.finding}" for e in ev],
            "",
            f"Rough tally from the tools: {risk} points towards fraud, {genuine} towards a genuine payment.",
            "",
            "KNOWLEDGE BASE PASSAGES",
            _passage_block(state["passages"]),
        ])
        return {
            "briefing": briefing,
            "steps": _step(state, "analyse", f"{risk} risk points against {genuine} genuine points."),
        }

    def reason(state: AgentState) -> AgentState:
        calls = state.get("llm_calls", 0)
        if llm is None or not llm.available():
            why = "no language model configured" if llm is None else "language model unavailable (no key or free-tier limit)"
            return {"answer": None, "error": why, "steps": _step(state, "reason", why)}
        prompt = state["briefing"] + (
            "\n\nThis is your final answer: set follow_up_query to null." if calls + 1 >= max_llm_calls else ""
        )
        try:
            answer = llm.generate(SYSTEM_PROMPT, prompt)
        except LLMUnavailable as e:
            return {"answer": None, "error": str(e), "llm_calls": calls + 1, "steps": _step(state, "reason", f"Gemini failed: {e}")}
        follow = (answer.follow_up_query or "").strip() or None
        if calls + 1 >= max_llm_calls:
            follow = None
        return {
            "answer": answer,
            "model": llm.name,
            "follow_up": follow,
            "llm_calls": calls + 1,
            "steps": _step(
                state, "reason",
                f"{llm.name}: {answer.recommended_action}, {answer.risk_assessment} risk, confidence {answer.confidence:.2f}"
                + (f"; asked to search for: {follow}" if follow else ""),
            ),
        }

    def follow_up(state: AgentState) -> AgentState:
        query = state["follow_up"] or ""
        found = tools.search(query, ["typology", "policy", "regulation", "case"], state["tx"]["txId"], 3)
        known = {p.id for p in state["passages"]}
        new = [p for p in found if p.id not in known]
        passages = [*state["passages"], *new]
        briefing = state["briefing"] + "\n\nFOLLOW-UP SEARCH: " + query + "\n" + _passage_block(new)
        return {
            "passages": passages,
            "briefing": briefing,
            "follow_up": None,
            "steps": _step(state, "follow_up", f"Searched the knowledge base for '{query}': {len(new)} new passages."),
        }

    def fallback(state: AgentState) -> AgentState:
        tx = state["tx"]
        ev = state["evidence"]
        decision = tx.get("decision") or "APPROVED"
        links = next((e for e in ev if e.tool == "fraud_links"), None)
        linked = bool(links and links.risk_points >= 3)
        action = {"BLOCKED": "BLOCK", "FLAGGED": "VERIFY"}.get(decision, "VERIFY" if linked else "APPROVE")
        risk = tx.get("riskLevel") or {"BLOCK": "HIGH", "VERIFY": "MEDIUM"}.get(action, "LOW")
        highlights = [h for e in ev for h in e.highlights]
        against = [t for w, t in sorted(highlights, key=lambda h: -h[0]) if w > 0][:3]
        for_genuine = [t for w, t in sorted(highlights, key=lambda h: h[0]) if w < 0][:2]
        summary = f"XGBoost rated this payment {str(tx.get('riskLevel') or 'unknown').lower()} risk ({pct(tx.get('fraudProbability'))})."
        if against:
            summary += " Pointing to fraud: " + "; ".join(against) + "."
        if for_genuine:
            summary += " Pointing to a genuine payment: " + "; ".join(for_genuine) + "."
        summary += " Written by rules because no language model answered."
        answer = AgentAnswer(
            risk_assessment=risk if risk in ("LOW", "MEDIUM", "HIGH") else "MEDIUM",
            confidence=0.5,
            recommended_action=action,
            summary=summary,
            key_evidence=[],  # the tool findings are already the evidence
            cited_sources=[p.id for p in state["passages"][:3]],
        )
        return {
            "answer": answer,
            "model": FALLBACK_MODEL,
            "steps": _step(state, "fallback", f"Rule-based summary ({state.get('error') or 'no model'})."),
        }

    def recommend(state: AgentState) -> AgentState:
        answer = state["answer"]
        assert answer is not None
        shown = {p.id: p for p in state["passages"]}
        cited = [shown[i] for i in dict.fromkeys(answer.cited_sources) if i in shown]
        dropped = len(set(answer.cited_sources) - set(shown))
        answer = answer.model_copy(update={
            "confidence": round(min(max(answer.confidence, 0.0), 1.0), 2),
            "summary": " ".join(answer.summary.split())[:1500],
            "cited_sources": [p.id for p in cited],
        })
        detail = f"{answer.recommended_action} with confidence {answer.confidence:.2f}; {len(cited)} sources cited"
        if dropped:
            detail += f" ({dropped} unknown source ids removed)"
        return {"answer": answer, "steps": _step(state, "recommend", detail)}

    # ---------------- edges ----------------
    def after_reason(state: AgentState) -> str:
        if state.get("answer") is None:
            return "fallback"
        return "follow_up" if state.get("follow_up") else "recommend"

    g = StateGraph(AgentState)
    for name, fn in [("plan", plan), ("collect", collect), ("analyse", analyse), ("reason", reason),
                     ("follow_up", follow_up), ("fallback", fallback), ("recommend", recommend)]:
        g.add_node(name, fn)
    g.add_edge(START, "plan")
    g.add_edge("plan", "collect")
    g.add_edge("collect", "analyse")
    g.add_edge("analyse", "reason")
    g.add_conditional_edges("reason", after_reason, {"fallback": "fallback", "follow_up": "follow_up", "recommend": "recommend"})
    g.add_edge("follow_up", "reason")
    g.add_edge("fallback", "recommend")
    g.add_edge("recommend", END)
    graph = g.compile()

    def run(tx_id: str, trigger: str) -> InvestigationResult:
        started = time.monotonic()
        final: AgentState = graph.invoke({"tx_id": tx_id, "trigger": trigger, "steps": []})
        answer = final["answer"]
        assert answer is not None
        shown = {p.id: p for p in final["passages"]}
        evidence = [e.public() for e in final["evidence"] if e.tool != "knowledge_search"]
        evidence += [{"tool": "agent", "finding": k} for k in answer.key_evidence[:5] if k.strip()]
        return InvestigationResult(
            tx_id=tx_id,
            trigger=trigger,
            risk_assessment=answer.risk_assessment,
            confidence=answer.confidence,
            recommended_action=answer.recommended_action,
            summary=answer.summary,
            evidence=evidence,
            sources=[shown[i].source() for i in answer.cited_sources if i in shown],
            steps=final["steps"],
            model=final.get("model") or FALLBACK_MODEL,
            duration_ms=int((time.monotonic() - started) * 1000),
        )

    return run
