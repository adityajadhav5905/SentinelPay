"""
Fraud knowledge base (RAG store): ChromaDB, embedded and kept on disk.

Two kinds of content:
- documents in knowledge/ (fraud typologies, the bank's policy, regulations). A typology is
  one passage (it opens with the pattern, which is what a search should match); policies and
  regulations are split into one passage per "## " section, because their sections are
  separate rules. Re-indexed when the files change.
- confirmed fraud cases from Postgres (analyst labelled FRAUD, or the customer replied NO),
  one passage per case. Refreshed every few minutes, so the knowledge base grows as staff
  confirm cases.

Embeddings come from Chroma's built-in local model (all-MiniLM-L6-v2, downloaded once,
about 80 MB): no API key and no quota.
"""
from __future__ import annotations

import hashlib
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import structlog

logger = structlog.get_logger()

COLLECTION = "sentinelpay_knowledge"
_FRONT = re.compile(r"^---\s*\n(.*?)\n---\s*\n", re.S)


@dataclass
class Passage:
    id: str
    doc_id: str
    title: str
    kind: str
    section: str
    text: str
    distance: float | None = None
    signals: tuple[str, ...] = ()  # typologies: the payment signals the pattern involves

    def source(self) -> dict[str, str]:
        label = self.title if not self.section else f"{self.title}: {self.section}"
        return {"id": self.id, "title": label, "kind": self.kind}


WHOLE_DOCUMENT_KINDS = {"typology"}

# How much a shared signal counts when ranking typologies. Specific signals (a physical
# impossibility, a new device, an amount spike) say more about the pattern than broad ones
# (online, foreign currency) that most fraud in the dataset shares. Unlisted tags count 1.
SIGNAL_WEIGHT = {
    "impossible_travel": 4,
    "new_device": 2,
    "amount_spike": 2,
    "repeat_merchant": 2,
    "night": 2,
    "known_context": 2,
}


def parse_document(path: Path) -> list[Passage]:
    """Passages of a knowledge file with front matter (id, title, kind): see the module docstring."""
    raw = path.read_text(encoding="utf-8")
    m = _FRONT.match(raw)
    if not m:
        return []  # files without front matter (READMEs) are not indexed
    meta = dict(
        (k.strip(), v.strip())
        for k, v in (line.split(":", 1) for line in m.group(1).splitlines() if ":" in line)
    )
    doc_id, title, kind = meta.get("id"), meta.get("title"), meta.get("kind", "document")
    if not doc_id or not title:
        return []

    body = raw[m.end():].strip()
    if kind in WHOLE_DOCUMENT_KINDS:
        text = re.sub(r"(?m)^## (.*)$", r"\1:", body)
        signals = tuple(x.strip() for x in meta.get("signals", "").split(",") if x.strip())
        return [Passage(doc_id, doc_id, title, kind, "", text, signals=signals)] if text else []

    passages: list[Passage] = []
    for block in re.split(r"(?m)^## ", body):
        block = block.strip()
        if not block:
            continue
        section, _, text = block.partition("\n")
        text = text.strip()
        if not text:
            continue
        slug = re.sub(r"[^a-z0-9]+", "-", section.lower()).strip("-")
        passages.append(Passage(f"{doc_id}#{slug}", doc_id, title, kind, section.strip(), text))
    return passages


def describe_case(c: dict[str, Any]) -> str:
    """Plain-text summary of one confirmed fraud case, for embedding and for the agent."""
    facts = [
        f"{c['amount']:.2f} at {c['merchantName']} ({c['category']})",
        f"{c['channel']} payment in {c['currency']}",
        f"device {c['deviceId']}" + (" (new for the customer)" if c.get("isNewDevice") else ""),
        f"{c['amountToAvgRatio']:.1f}x the customer's average",
        f"{c['geoDistance']:.0f} map units from home",
        f"{c['txCount1h']} payments in the previous hour",
    ]
    if c.get("isNight"):
        facts.append("at night")
    how = "the customer said it was not them" if c.get("customerDenied") else "an analyst labelled it fraud"
    text = f"Confirmed fraud case {c['txId']} (customer {c['customerId']}): " + "; ".join(facts) + f". Confirmed because {how}."
    if c.get("labelNote"):
        text += f" Analyst note: {c['labelNote']}"
    if c.get("investigationSummary"):
        text += f" Investigation: {c['investigationSummary']}"
    return text


class KnowledgeBase:
    def __init__(self, knowledge_dir: Path, chroma_dir: Path):
        self.knowledge_dir = knowledge_dir
        self.chroma_dir = chroma_dir
        self._lock = threading.Lock()
        self._collection = None
        self.documents = 0
        self.passages = 0
        self.cases = 0
        self._signals: dict[str, set[str]] = {}  # passage id -> signal tags

    @property
    def ready(self) -> bool:
        return self._collection is not None

    def open(self) -> None:
        import chromadb
        from chromadb.utils.embedding_functions import DefaultEmbeddingFunction

        self.chroma_dir.mkdir(parents=True, exist_ok=True)
        client = chromadb.PersistentClient(path=str(self.chroma_dir))
        self._collection = client.get_or_create_collection(
            COLLECTION,
            embedding_function=DefaultEmbeddingFunction(),
            configuration={"hnsw": {"space": "cosine"}},
        )

    def index_documents(self) -> None:
        """(Re)index knowledge/ when its files changed since the last run."""
        files = sorted(p for p in self.knowledge_dir.rglob("*") if p.suffix.lower() in (".md", ".txt"))
        passages = [p for f in files for p in parse_document(f)]
        self._signals = {p.id: set(p.signals) for p in passages if p.signals}
        digest = hashlib.sha256("".join(p.id + p.text for p in passages).encode("utf-8")).hexdigest()
        marker = self.chroma_dir / "documents.sha256"

        with self._lock:
            col = self._collection
            existing = col.get(where={"kind": {"$ne": "case"}}, include=[])["ids"]
            if marker.exists() and marker.read_text() == digest and len(existing) == len(passages):
                logger.info("knowledge_documents_unchanged", passages=len(passages))
            else:
                if existing:
                    col.delete(ids=existing)
                if passages:
                    col.add(
                        ids=[p.id for p in passages],
                        documents=[f"{p.title}. {p.section + '. ' if p.section else ''}{p.text}" for p in passages],
                        metadatas=[{"doc_id": p.doc_id, "title": p.title, "kind": p.kind, "section": p.section} for p in passages],
                    )
                marker.write_text(digest)
                logger.info("knowledge_documents_indexed", files=len(files), passages=len(passages))
        self.documents = len({p.doc_id for p in passages})
        self.passages = len(passages)

    def sync_cases(self, cases: list[dict[str, Any]]) -> None:
        """Make the stored confirmed fraud cases match `cases` (add new, update, drop unconfirmed)."""
        wanted = {f"case-{c['txId']}": c for c in cases}
        with self._lock:
            col = self._collection
            existing = set(col.get(where={"kind": "case"}, include=[])["ids"])
            stale = list(existing - wanted.keys())
            if stale:
                col.delete(ids=stale)
            if wanted:
                ids = list(wanted)
                col.upsert(
                    ids=ids,
                    documents=[describe_case(wanted[i]) for i in ids],
                    metadatas=[
                        {
                            "doc_id": i,
                            "title": f"Confirmed fraud case {wanted[i]['txId']}",
                            "kind": "case",
                            "section": "",
                            "tx_id": wanted[i]["txId"],
                        }
                        for i in ids
                    ],
                )
        self.cases = len(wanted)

    def search(self, query: str, k: int = 4, kinds: list[str] | None = None, exclude_tx: str | None = None) -> list[Passage]:
        if not self.ready or not query.strip():
            return []
        where: dict[str, Any] | None = None
        if kinds:
            where = {"kind": kinds[0]} if len(kinds) == 1 else {"kind": {"$in": kinds}}
        with self._lock:
            total = self._collection.count()
            if total == 0:
                return []
            res = self._collection.query(
                query_texts=[query],
                n_results=min(k + 1, total),
                where=where,
                include=["documents", "metadatas", "distances"],
            )
        out: list[Passage] = []
        for pid, doc, meta, dist in zip(res["ids"][0], res["documents"][0], res["metadatas"][0], res["distances"][0]):
            if exclude_tx and meta.get("tx_id") == exclude_tx:
                continue  # never cite the case being investigated as evidence for itself
            out.append(Passage(pid, meta.get("doc_id", pid), meta.get("title", ""), meta.get("kind", ""),
                               meta.get("section", ""), doc, round(float(dist), 4)))
        return out[:k]


    def match_signals(self, signals: set[str], query: str, k: int = 3) -> list[Passage]:
        """
        Hybrid retrieval for fraud typologies: candidates are the typologies tagged with at
        least one of the payment's signals; they are ranked by the weighted signals they share
        (SIGNAL_WEIGHT), then by semantic similarity to the query.
        """
        overlap = {
            pid: sum(SIGNAL_WEIGHT.get(t, 1) for t in tags & signals)
            for pid, tags in self._signals.items()
            if tags & signals
        }
        if not overlap or not self.ready:
            return []
        with self._lock:
            res = self._collection.query(
                query_texts=[query or " ".join(sorted(signals))],
                n_results=len(overlap),
                where={"doc_id": {"$in": list(overlap)}} if len(overlap) > 1 else {"doc_id": next(iter(overlap))},
                include=["documents", "metadatas", "distances"],
            )
        found = [
            Passage(pid, meta.get("doc_id", pid), meta.get("title", ""), meta.get("kind", ""), meta.get("section", ""),
                    doc, round(float(dist), 4), tuple(sorted(self._signals.get(pid, ()))))
            for pid, doc, meta, dist in zip(res["ids"][0], res["documents"][0], res["metadatas"][0], res["distances"][0])
        ]
        found.sort(key=lambda p: (-overlap.get(p.id, 0), p.distance))
        return found[:k]


_kb: KnowledgeBase | None = None


def get_knowledge_base() -> KnowledgeBase:
    global _kb
    if _kb is None:
        from src.config import get_settings

        s = get_settings()
        _kb = KnowledgeBase(s.knowledge_dir, s.chroma_dir)
    return _kb
