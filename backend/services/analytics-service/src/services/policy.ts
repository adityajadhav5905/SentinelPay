/**
 * Risk routing and policy validation (CLAUDE.md layers 4 and 6).
 *
 * Routing turns the model scores into the first decision:
 *   XGBoost HIGH   -> BLOCKED  (held immediately, the agent investigates)
 *   XGBoost MEDIUM -> FLAGGED  (customer asked "Was this you?", the agent investigates)
 *   XGBoost LOW    -> APPROVED (a random sample still goes to the agent as an audit)
 * plus deterministic rules that can raise APPROVED to FLAGGED.
 *
 * Policy validation applies the agent's recommendation afterwards. The agent can only make a
 * decision stricter, never looser: releasing a held payment needs the customer's own reply.
 */

export type DecisionState = 'APPROVED' | 'FLAGGED' | 'VERIFIED' | 'BLOCKED';
export type InvestigationTrigger = 'RISK' | 'AUDIT' | 'MANUAL';

export interface DecisionReason {
    code: string;
    text: string;
}

/**
 * Impossible travel: an in-store payment far from the previous payment, minutes later.
 * The dataset's map is not real geography: genuine customers often move 100+ map units
 * within minutes. These values are set so that 0.05% of genuine training payments
 * (FraudX_SimS days 2-21, in-store, at most 10 minutes since the previous payment)
 * would trip the rule; 117 units is the 99.95th percentile of that jump.
 */
export const IMPOSSIBLE_TRAVEL = { maxMinutes: 10, minDistance: 117 } as const;

/** Share of approved payments sent to the agent as an audit (CLAUDE.md: 1-2%). */
export const AUDIT_RATE = clampRate(Number(process.env.INVESTIGATION_AUDIT_RATE ?? '0.02'));

/** Minimum agent confidence for an escalation to be applied. */
export const ESCALATION_MIN_CONFIDENCE = 0.6;

function clampRate(x: number) {
    return Number.isFinite(x) ? Math.min(Math.max(x, 0), 1) : 0.02;
}

export interface RoutingInput {
    channel: string;
    timeSinceLastTxnMin: number | null;
    distanceFromLastTxn: number | null;
    riskLevel: string | null;
    fraudProbability: number | null;
    anomalySeverity: string | null;
}

export interface RoutingResult {
    decision: DecisionState;
    reasons: DecisionReason[];
    investigation: InvestigationTrigger | null;
}

export function isImpossibleTravel(t: Pick<RoutingInput, 'channel' | 'timeSinceLastTxnMin' | 'distanceFromLastTxn'>) {
    return (
        t.channel === 'POS' &&
        t.timeSinceLastTxnMin !== null &&
        t.distanceFromLastTxn !== null &&
        t.timeSinceLastTxnMin <= IMPOSSIBLE_TRAVEL.maxMinutes &&
        t.distanceFromLastTxn >= IMPOSSIBLE_TRAVEL.minDistance
    );
}

const RANK: Record<DecisionState, number> = { APPROVED: 0, VERIFIED: 0, FLAGGED: 1, BLOCKED: 2 };

function stricter(a: DecisionState, b: DecisionState): DecisionState {
    return RANK[b] > RANK[a] ? b : a;
}

function pct(p: number | null) {
    return p === null ? '' : ` (fraud probability ${(p * 100).toFixed(1)}%)`;
}

/** First decision for a freshly scored payment. `random` is injectable for tests. */
export function routeTransaction(t: RoutingInput, random: () => number = Math.random): RoutingResult {
    const reasons: DecisionReason[] = [];
    let decision: DecisionState = 'APPROVED';

    if (t.riskLevel === 'HIGH') {
        decision = 'BLOCKED';
        reasons.push({ code: 'HIGH_RISK', text: `Fraud model: high risk${pct(t.fraudProbability)}` });
    } else if (t.riskLevel === 'MEDIUM') {
        decision = 'FLAGGED';
        reasons.push({ code: 'MEDIUM_RISK', text: `Fraud model: medium risk${pct(t.fraudProbability)}` });
    } else if (t.riskLevel === null && t.anomalySeverity !== null) {
        // No XGBoost result (model not loaded): fall back on the anomaly model, but never block on it
        decision = 'FLAGGED';
        reasons.push({ code: 'ANOMALY_ONLY', text: `Anomaly model: ${t.anomalySeverity.toLowerCase()} (no fraud model result)` });
    }

    if (isImpossibleTravel(t)) {
        decision = stricter(decision, 'FLAGGED');
        reasons.push({
            code: 'IMPOSSIBLE_TRAVEL',
            text: `Rule: in-store payment ${Math.round(t.distanceFromLastTxn!)} map units from the previous one, ${Math.round(t.timeSinceLastTxnMin!)} min later`,
        });
    }

    if (decision === 'APPROVED') {
        reasons.push({ code: 'LOW_RISK', text: `Fraud model: low risk${pct(t.fraudProbability)}` });
    }

    const investigation: InvestigationTrigger | null =
        decision !== 'APPROVED' ? 'RISK' : random() < AUDIT_RATE ? 'AUDIT' : null;

    return { decision, reasons, investigation };
}

export interface AgentResult {
    recommendedAction: string; // APPROVE / VERIFY / BLOCK
    confidence: number;
    model: string;
}

export interface CurrentDecision {
    decision: DecisionState | null;
    decisionSource: string | null;
}

/**
 * Policy validation: the decision after the agent's recommendation, or null when it stays.
 * - Decisions made by the customer or an analyst are final.
 * - A rule-based fallback (no LLM answered) never changes a decision.
 * - Below the confidence floor nothing changes.
 * - BLOCK escalates a FLAGGED payment to BLOCKED. A payment that was already approved (audit)
 *   is at most FLAGGED, because it has gone through: the customer is asked to confirm it.
 * - VERIFY escalates an APPROVED payment to FLAGGED.
 * - APPROVE never releases a held payment.
 */
export function applyAgentRecommendation(current: CurrentDecision, agent: AgentResult): { decision: DecisionState; reason: DecisionReason } | null {
    if (!current.decision || current.decisionSource === 'CUSTOMER' || current.decisionSource === 'ANALYST') return null;
    if (agent.model === 'rules-fallback') return null;
    if (!(agent.confidence >= ESCALATION_MIN_CONFIDENCE)) return null;

    let target: DecisionState | null = null;
    if (agent.recommendedAction === 'BLOCK') {
        target = current.decision === 'FLAGGED' ? 'BLOCKED' : current.decision === 'APPROVED' ? 'FLAGGED' : null;
    } else if (agent.recommendedAction === 'VERIFY') {
        target = current.decision === 'APPROVED' ? 'FLAGGED' : null;
    }
    if (!target || target === current.decision) return null;

    const action = agent.recommendedAction.toLowerCase();
    return {
        decision: target,
        reason: {
            code: 'AGENT_ESCALATION',
            text: `Investigation agent recommended ${action} (confidence ${Math.round(agent.confidence * 100)}%)`,
        },
    };
}

/**
 * New state after the customer's reply to a "Was this you?" alert, or null if not allowed.
 * A YES cannot release a payment an analyst confirmed as fraud (a customer can be coached
 * by a scammer); a NO always blocks.
 */
export function applyCustomerReply(current: CurrentDecision, reply: 'YES' | 'NO'): DecisionState | null {
    const { decision } = current;
    if (decision !== 'FLAGGED' && decision !== 'BLOCKED' && decision !== 'VERIFIED') return null;
    if (reply === 'YES' && decision === 'BLOCKED' && current.decisionSource === 'ANALYST') return null;
    return reply === 'YES' ? 'VERIFIED' : 'BLOCKED';
}

/**
 * Decision after an analyst labels a payment, or null when it stays.
 * - GENUINE releases a held (FLAGGED / BLOCKED) payment as VERIFIED, unless the customer
 *   said it was not theirs: the customer's own denial is not overruled.
 * - FRAUD blocks the payment, whatever it was (approved payments included: the bank then
 *   reverses or disputes it).
 * - Clearing a label changes nothing.
 * Payments stored before risk routing existed have no decision and are not changed.
 */
export function applyAnalystLabel(
    current: CurrentDecision & { customerReply: string | null },
    label: 'FRAUD' | 'GENUINE' | null,
): { decision: DecisionState; reason: DecisionReason } | null {
    if (!current.decision || !label) return null;
    if (label === 'GENUINE') {
        if (current.decision !== 'FLAGGED' && current.decision !== 'BLOCKED') return null;
        if (current.customerReply === 'NO') return null;
        return { decision: 'VERIFIED', reason: { code: 'ANALYST_GENUINE', text: 'Analyst marked the payment genuine' } };
    }
    if (current.decision === 'BLOCKED') return null;
    return { decision: 'BLOCKED', reason: { code: 'ANALYST_FRAUD', text: 'Analyst confirmed the payment as fraud' } };
}
