import { prisma } from '@sentinelpay/database';
import { publishDecision, publishInvestigationRequest, DecisionEvent } from '../kafka/producer';
import { sseManager } from './sse.service';
import type { DecisionReason, InvestigationTrigger } from './policy';

const SOURCE = process.env.SERVICE_NAME || 'analytics-service';

/** Fields of a transaction the decision event needs. */
export const DECISION_SELECT = {
    id: true,
    txId: true,
    customerId: true,
    amount: true,
    currency: true,
    channel: true,
    category: true,
    timestamp: true,
    riskLevel: true,
    fraudProbability: true,
    expectedLoss: true,
    routing: true,
    decision: true,
    decisionSource: true,
    decisionReasons: true,
    decidedAt: true,
    flaggedAt: true,
    investigation: true,
    merchant: { select: { name: true } },
} as const;

export type DecisionTx = {
    id: string;
    txId: string;
    customerId: string;
    amount: number;
    currency: string;
    channel: string;
    category: string;
    timestamp: Date;
    riskLevel: string | null;
    fraudProbability: number | null;
    expectedLoss: number | null;
    routing: string | null;
    decision: string | null;
    decisionSource: string | null;
    decisionReasons: unknown;
    decidedAt: Date | null;
    flaggedAt: Date | null;
    investigation: string | null;
    merchant: { name: string } | null;
};

export function reasonsOf(tx: { decisionReasons: unknown }): DecisionReason[] {
    return Array.isArray(tx.decisionReasons) ? (tx.decisionReasons as DecisionReason[]) : [];
}

/** Tell the other services (and open consoles) about a transaction's current decision. */
export async function announceDecision(tx: DecisionTx, source: DecisionEvent['source']) {
    if (!tx.decision) return;
    const event: DecisionEvent = {
        meta: { timestamp: new Date().toISOString(), source: SOURCE },
        tx_id: tx.txId,
        transaction_id: tx.id,
        customer_id: tx.customerId,
        decision: tx.decision,
        routing: tx.routing,
        source,
        reasons: reasonsOf(tx),
        risk_level: tx.riskLevel,
        fraud_probability: tx.fraudProbability,
        expected_loss: tx.expectedLoss,
        amount: tx.amount,
        currency: tx.currency,
        channel: tx.channel,
        merchant: tx.merchant?.name ?? null,
        category: tx.category,
        timestamp: tx.timestamp.toISOString(),
    };

    sseManager.broadcast('transaction.decided', {
        txId: tx.txId,
        routing: tx.routing,
        decision: tx.decision,
        decisionSource: tx.decisionSource,
        decisionReasons: reasonsOf(tx),
        decidedAt: tx.decidedAt,
        flaggedAt: tx.flaggedAt,
        investigation: tx.investigation,
    });

    try {
        await publishDecision(event);
    } catch (err) {
        console.error(`[${SOURCE}] Failed to publish decision for ${tx.txId}:`, err);
    }
}

const PRIORITY: Record<InvestigationTrigger, (decision: string | null) => number> = {
    RISK: (d) => (d === 'BLOCKED' ? 3 : 2),
    MANUAL: () => 2,
    AUDIT: () => 1,
};

/** Ask the investigation agent to look at a transaction. */
export async function requestInvestigation(tx: DecisionTx, trigger: InvestigationTrigger) {
    await publishInvestigationRequest({
        meta: { timestamp: new Date().toISOString(), source: SOURCE },
        tx_id: tx.txId,
        transaction_id: tx.id,
        trigger,
        priority: PRIORITY[trigger](tx.decision),
        expected_loss: tx.expectedLoss,
    });
}

export async function loadDecisionTx(where: { id: string } | { txId: string }) {
    return prisma.transaction.findUnique({ where, select: DECISION_SELECT }) as Promise<DecisionTx | null>;
}
