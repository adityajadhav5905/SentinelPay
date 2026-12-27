from datetime import datetime
from pathlib import Path

import pytest

from src.agent import FALLBACK_MODEL, TransactionNotFound, build_agent
from src.knowledge import Passage, parse_document
from src.llm import AgentAnswer, GeminiClient, LLMUnavailable
from src.tools import customer_baseline, payment_signals

KNOWLEDGE = Path(__file__).resolve().parents[1] / "knowledge"


def make_tx(**over):
    tx = {
        "txId": "tx_test", "customerId": "C0001", "amount": 40.0, "currency": "EUR", "channel": "Web",
        "category": "Electronics", "merchantName": "Volt #001", "merchantId": 7, "deviceId": "dev_bot_x",
        "timestamp": datetime(2026, 12, 22, 3, 10), "hour": 3, "isNight": True, "isNewDevice": True,
        "amountToAvgRatio": 0.45, "txCount1h": 6, "amount24h": 200.0, "timeSinceLastTxnMin": 1.5,
        "geoDistance": 40.0, "visitCount": 0, "highRiskMcc": False,
        "riskLevel": "MEDIUM", "fraudProbability": 0.06, "expectedLoss": 2.4,
        "riskReasons": [{"feature": "is_new_device", "shap": 1.2, "text": "New device for this customer"}],
        "anomalySeverity": "HIGH", "anomalyExplanation": "Night-time payment",
        "decision": "FLAGGED", "decisionSource": "ROUTING", "decisionReasons": [],
        "customerAvgAmount": 90.0, "customerStdAmount": 30.0, "customerTxPerDay": 24.0,
        "customerKnownDevices": ["dev_1"], "customerUsualMerchants": [1, 2],
    }
    tx.update(over)
    return tx


HISTORY = [
    {"txId": f"tx_h{i}", "timestamp": datetime(2026, 12, 10, 14, i), "amount": 80.0 + i, "currency": "USD", "channel": "POS", "hour": 14, "isNight": False,
     "deviceId": "dev_1", "merchantId": 1, "merchantName": "Shop", "category": "Grocery Stores"}
    for i in range(20)
]

PASSAGES = [
    Passage("typology-s6", "typology-s6", "Bot card testing", "typology", "", "Burst of small payments from a new device."),
    Passage("policy#who", "policy", "Fraud operations policy", "policy", "Who can change a decision", "The agent can only escalate."),
]


class FakeTools:
    def __init__(self, tx=None, links=None):
        self.tx = tx or make_tx()
        self.links = links or {}
        self.searches = []

    def load(self, tx_id):
        return None if tx_id == "missing" else (self.tx, HISTORY)

    def fraud_links(self, tx):
        return self.links

    def typologies(self, signals, query):
        return [PASSAGES[0]] if "new_device" in signals else []

    def search(self, query, kinds, exclude_tx, k):
        self.searches.append((query, tuple(kinds)))
        if "policy" in kinds and "case" not in kinds:
            return [PASSAGES[1]]
        if query.startswith("follow"):
            return [Passage("case-tx_old", "case-tx_old", "Confirmed fraud case tx_old", "case", "", "Same device.")]
        return []


class FakeLLM:
    name = "fake-model"

    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = 0
        self.prompts = []

    def available(self):
        return True

    def generate(self, system, prompt):
        self.calls += 1
        self.prompts.append(prompt)
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a


def answer(**over):
    base = dict(risk_assessment="HIGH", confidence=0.85, recommended_action="BLOCK",
                summary="Small payments from a new device.", key_evidence=["new device"],
                cited_sources=["typology-s6"], follow_up_query=None)
    base.update(over)
    return AgentAnswer(**base)


def test_signals_describe_a_bot_test():
    s = payment_signals(make_tx(), HISTORY)
    assert {"new_device", "velocity", "small_amount", "night", "online", "foreign_currency", "new_channel_for_customer"} <= s
    assert "known_context" not in s


def test_baseline_keeps_capitals_and_spots_first_online_foreign_payment():
    e = customer_baseline(make_tx(), HISTORY)
    assert "EUR" in e.finding and "first Web (online) payment" in e.finding
    assert e.finding[0].isupper()
    assert e.risk_points > e.genuine_points


def test_without_a_model_the_agent_falls_back_on_rules():
    result = build_agent(FakeTools(), None)("tx_test", "RISK")
    assert result.model == FALLBACK_MODEL
    assert result.recommended_action == "VERIFY"  # FLAGGED stays a verification
    assert result.confidence == 0.5
    assert [s["step"] for s in result.steps] == ["plan", "collect", "analyse", "reason", "fallback", "recommend"]
    assert {s["id"] for s in result.sources} <= {"typology-s6", "policy#who"}


def test_model_answer_is_used_and_unknown_sources_are_removed():
    llm = FakeLLM([answer(cited_sources=["typology-s6", "made-up-id"])])
    result = build_agent(FakeTools(), llm)("tx_test", "RISK")
    assert result.model == "fake-model" and result.recommended_action == "BLOCK"
    assert [s["id"] for s in result.sources] == ["typology-s6"]
    assert "removed" in result.steps[-1]["detail"]
    assert "[typology-s6]" in llm.prompts[0]  # the passage was shown to the model


def test_follow_up_search_then_final_answer():
    tools = FakeTools()
    llm = FakeLLM([answer(follow_up_query="follow up: device in earlier cases"), answer(cited_sources=["case-tx_old"])])
    result = build_agent(tools, llm, max_llm_calls=2)("tx_test", "RISK")
    assert llm.calls == 2
    assert [s["step"] for s in result.steps] == ["plan", "collect", "analyse", "reason", "follow_up", "reason", "recommend"]
    assert [s["id"] for s in result.sources] == ["case-tx_old"]
    assert "final answer" in llm.prompts[1]


def test_never_more_model_calls_than_allowed():
    llm = FakeLLM([answer(follow_up_query="follow up 1")])
    result = build_agent(FakeTools(), llm, max_llm_calls=1)("tx_test", "RISK")
    assert llm.calls == 1 and result.model == "fake-model"


def test_model_failure_falls_back():
    llm = FakeLLM([LLMUnavailable("429: quota")])
    result = build_agent(FakeTools(), llm)("tx_test", "AUDIT")
    assert result.model == FALLBACK_MODEL and "429" in result.steps[3]["detail"]


def test_fallback_on_an_approved_payment_linked_to_fraud_asks_for_verification():
    tools = FakeTools(tx=make_tx(decision="APPROVED", riskLevel="LOW"), links={"device_cases": 2, "device_examples": ["tx_a"]})
    result = build_agent(tools, None)("tx_test", "AUDIT")
    assert result.recommended_action == "VERIFY"


def test_unknown_transaction():
    with pytest.raises(TransactionNotFound):
        build_agent(FakeTools(), None)("missing", "MANUAL")


def test_documents_are_parsed_by_kind():
    s6 = parse_document(KNOWLEDGE / "typologies" / "s6-bot-card-testing.md")
    assert len(s6) == 1 and set(s6[0].signals) == {"new_device", "velocity", "small_amount"}
    policy = parse_document(KNOWLEDGE / "policy" / "fraud-operations-policy.md")
    assert len(policy) > 3 and all(p.kind == "policy" and p.section for p in policy)
    assert parse_document(KNOWLEDGE / "regulations" / "README.md") == []


def test_gemini_without_key_is_unavailable():
    c = GeminiClient(None, "gemini-flash-lite-latest", 0, 10, 5)
    assert not c.available()
    with pytest.raises(LLMUnavailable):
        c.generate("s", "p")


def test_gemini_daily_limit():
    c = GeminiClient("key", "m", 0, 0, 5)
    assert not c.available()
    with pytest.raises(LLMUnavailable, match="daily limit"):
        c.generate("s", "p")


def test_worker_runs_automatic_requests_once(monkeypatch):

    from src import worker as w

    monkeypatch.setattr(w, "get_knowledge_base", lambda: None)
    monkeypatch.setattr(w, "get_llm", lambda: None)
    monkeypatch.setattr(w, "build_agent", lambda *a, **k: None)
    worker = w.InvestigationWorker()
    assert worker.enqueue("tx_1", "RISK", 2, 1.0)
    assert not worker.enqueue("tx_1", "RISK", 2, 1.0)  # already queued
    assert worker._pop() == ("tx_1", "RISK")
    worker._done.add("tx_1")
    assert not worker.enqueue("tx_1", "AUDIT", 1, 1.0)  # already investigated
    assert worker.enqueue("tx_1", "MANUAL", 2, 1.0)  # a person asked again


def test_worker_queue_order_follows_priority_then_expected_loss(monkeypatch):
    from src import worker as w

    monkeypatch.setattr(w, "get_knowledge_base", lambda: None)
    monkeypatch.setattr(w, "get_llm", lambda: None)
    monkeypatch.setattr(w, "build_agent", lambda *a, **k: None)
    worker = w.InvestigationWorker()
    worker.enqueue("audit", "AUDIT", 1, 500.0)
    worker.enqueue("flagged_small", "RISK", 2, 1.0)
    worker.enqueue("blocked", "RISK", 3, 0.5)
    worker.enqueue("flagged_big", "RISK", 2, 9.0)
    assert [worker._pop()[0] for _ in range(4)] == ["blocked", "flagged_big", "flagged_small", "audit"]


def test_recent_burst_is_not_treated_as_normal_behaviour():
    from datetime import timedelta

    tx = make_tx()
    burst = [dict(HISTORY[0], txId=f"tx_b{i}", timestamp=tx["timestamp"] - timedelta(minutes=i + 1),
                  deviceId="dev_bot_x", channel="Web", currency="EUR") for i in range(10)]
    e = customer_baseline(tx, burst + HISTORY)
    assert "device dev_bot_x is new for this customer, and it has made 10 of their payments in the last 24 hours" in e.finding
    assert "first Web (online) payment" in e.finding  # the burst does not make online look familiar
    assert e.facts["baseline_payments"] == 20 and e.facts["recent_payments"] == 10


def test_fallback_summary_is_short_and_balanced():
    result = build_agent(FakeTools(), None)("tx_test", "RISK")
    assert result.summary.startswith("XGBoost rated this payment medium risk (6.0%). Pointing to fraud: ")
    assert len(result.summary) < 500
    assert not any(e["tool"] == "agent" for e in result.evidence)
