import {
    routeTransaction,
    applyAgentRecommendation,
    applyCustomerReply,
    applyAnalystLabel,
    isImpossibleTravel,
    IMPOSSIBLE_TRAVEL,
    RoutingInput,
} from '../src/services/policy';

const base: RoutingInput = {
    channel: 'POS',
    timeSinceLastTxnMin: 30,
    distanceFromLastTxn: 20,
    riskLevel: 'LOW',
    fraudProbability: 0.001,
    anomalySeverity: null,
};
const never = () => 0.99; // no audit sample
const always = () => 0; // always picked for the audit sample

describe('risk routing', () => {
    it('maps the XGBoost risk level to a decision', () => {
        expect(routeTransaction({ ...base, riskLevel: 'HIGH' }, never)).toMatchObject({ decision: 'BLOCKED', investigation: 'RISK' });
        expect(routeTransaction({ ...base, riskLevel: 'MEDIUM' }, never)).toMatchObject({ decision: 'FLAGGED', investigation: 'RISK' });
        expect(routeTransaction(base, never)).toMatchObject({ decision: 'APPROVED', investigation: null });
    });

    it('sends a random sample of approved payments to the agent as an audit', () => {
        expect(routeTransaction(base, always)).toMatchObject({ decision: 'APPROVED', investigation: 'AUDIT' });
    });

    it('flags an impossible jump between in-store payments even at low risk', () => {
        const t = { ...base, timeSinceLastTxnMin: 5, distanceFromLastTxn: 125 };
        const r = routeTransaction(t, never);
        expect(r.decision).toBe('FLAGGED');
        expect(r.reasons.map(x => x.code)).toEqual(['IMPOSSIBLE_TRAVEL']);
    });

    it('never makes a blocked payment less strict because of a rule', () => {
        const t = { ...base, riskLevel: 'HIGH', timeSinceLastTxnMin: 5, distanceFromLastTxn: 125 };
        expect(routeTransaction(t, never).decision).toBe('BLOCKED');
    });

    it('applies the travel rule only to in-store payments within the calibrated window', () => {
        const near = { ...base, timeSinceLastTxnMin: IMPOSSIBLE_TRAVEL.maxMinutes, distanceFromLastTxn: IMPOSSIBLE_TRAVEL.minDistance };
        expect(isImpossibleTravel(near)).toBe(true);
        expect(isImpossibleTravel({ ...near, channel: 'Web' })).toBe(false);
        expect(isImpossibleTravel({ ...near, timeSinceLastTxnMin: IMPOSSIBLE_TRAVEL.maxMinutes + 1 })).toBe(false);
        expect(isImpossibleTravel({ ...near, distanceFromLastTxn: IMPOSSIBLE_TRAVEL.minDistance - 1 })).toBe(false);
        expect(isImpossibleTravel({ ...near, timeSinceLastTxnMin: null })).toBe(false);
    });

    it('falls back on the anomaly model without blocking when XGBoost gave no result', () => {
        const r = routeTransaction({ ...base, riskLevel: null, fraudProbability: null, anomalySeverity: 'HIGH' }, never);
        expect(r.decision).toBe('FLAGGED');
        expect(r.reasons[0].code).toBe('ANOMALY_ONLY');
    });
});

describe('policy validation of the agent recommendation', () => {
    const llm = { model: 'gemini-flash-lite-latest', confidence: 0.8 };

    it('escalates a flagged payment to blocked', () => {
        expect(applyAgentRecommendation({ decision: 'FLAGGED', decisionSource: 'ROUTING' }, { ...llm, recommendedAction: 'BLOCK' })?.decision).toBe('BLOCKED');
    });

    it('flags an approved payment from the audit sample, but does not block it', () => {
        expect(applyAgentRecommendation({ decision: 'APPROVED', decisionSource: 'ROUTING' }, { ...llm, recommendedAction: 'BLOCK' })?.decision).toBe('FLAGGED');
        expect(applyAgentRecommendation({ decision: 'APPROVED', decisionSource: 'ROUTING' }, { ...llm, recommendedAction: 'VERIFY' })?.decision).toBe('FLAGGED');
    });

    it('never releases a held payment', () => {
        expect(applyAgentRecommendation({ decision: 'BLOCKED', decisionSource: 'ROUTING' }, { ...llm, recommendedAction: 'APPROVE' })).toBeNull();
        expect(applyAgentRecommendation({ decision: 'FLAGGED', decisionSource: 'ROUTING' }, { ...llm, recommendedAction: 'APPROVE' })).toBeNull();
    });

    it('ignores low confidence, the rule-based fallback, and decisions made by the customer', () => {
        expect(applyAgentRecommendation({ decision: 'FLAGGED', decisionSource: 'ROUTING' }, { ...llm, confidence: 0.5, recommendedAction: 'BLOCK' })).toBeNull();
        expect(applyAgentRecommendation({ decision: 'FLAGGED', decisionSource: 'ROUTING' }, { model: 'rules-fallback', confidence: 0.9, recommendedAction: 'BLOCK' })).toBeNull();
        expect(applyAgentRecommendation({ decision: 'VERIFIED', decisionSource: 'CUSTOMER' }, { ...llm, recommendedAction: 'BLOCK' })).toBeNull();
    });

    it('is safe to apply twice', () => {
        expect(applyAgentRecommendation({ decision: 'BLOCKED', decisionSource: 'POLICY' }, { ...llm, recommendedAction: 'BLOCK' })).toBeNull();
    });
});

describe('customer reply', () => {
    const at = (decision: any, decisionSource = 'ROUTING') => ({ decision, decisionSource });

    it('releases on YES and blocks on NO, only for held payments', () => {
        expect(applyCustomerReply(at('FLAGGED'), 'YES')).toBe('VERIFIED');
        expect(applyCustomerReply(at('BLOCKED'), 'YES')).toBe('VERIFIED');
        expect(applyCustomerReply(at('FLAGGED'), 'NO')).toBe('BLOCKED');
        expect(applyCustomerReply(at('APPROVED'), 'YES')).toBeNull();
        expect(applyCustomerReply(at(null), 'NO')).toBeNull();
    });

    it('cannot release a payment an analyst confirmed as fraud, but NO still blocks', () => {
        expect(applyCustomerReply(at('BLOCKED', 'ANALYST'), 'YES')).toBeNull();
        expect(applyCustomerReply(at('VERIFIED', 'ANALYST'), 'NO')).toBe('BLOCKED');
    });
});

describe('analyst label', () => {
    const at = (decision: any, customerReply: string | null = null, decisionSource = 'ROUTING') => ({ decision, decisionSource, customerReply });

    it('GENUINE releases a held payment as VERIFIED', () => {
        expect(applyAnalystLabel(at('FLAGGED'), 'GENUINE')?.decision).toBe('VERIFIED');
        expect(applyAnalystLabel(at('BLOCKED'), 'GENUINE')?.decision).toBe('VERIFIED');
        expect(applyAnalystLabel(at('BLOCKED', null, 'ANALYST'), 'GENUINE')?.decision).toBe('VERIFIED');
    });

    it('GENUINE does not overrule the customer saying it was not them, and leaves other states alone', () => {
        expect(applyAnalystLabel(at('BLOCKED', 'NO', 'CUSTOMER'), 'GENUINE')).toBeNull();
        expect(applyAnalystLabel(at('APPROVED'), 'GENUINE')).toBeNull();
        expect(applyAnalystLabel(at('VERIFIED', 'YES'), 'GENUINE')).toBeNull();
    });

    it('FRAUD blocks any payment that is not blocked yet', () => {
        expect(applyAnalystLabel(at('APPROVED'), 'FRAUD')).toEqual({ decision: 'BLOCKED', reason: expect.objectContaining({ code: 'ANALYST_FRAUD' }) });
        expect(applyAnalystLabel(at('FLAGGED'), 'FRAUD')?.decision).toBe('BLOCKED');
        expect(applyAnalystLabel(at('VERIFIED', 'YES', 'CUSTOMER'), 'FRAUD')?.decision).toBe('BLOCKED');
        expect(applyAnalystLabel(at('BLOCKED'), 'FRAUD')).toBeNull();
    });

    it('clearing a label, or a payment from before routing, changes nothing', () => {
        expect(applyAnalystLabel(at('FLAGGED'), null)).toBeNull();
        expect(applyAnalystLabel(at(null), 'FRAUD')).toBeNull();
    });

    it('an analyst decision is final for the agent', () => {
        expect(applyAgentRecommendation({ decision: 'VERIFIED', decisionSource: 'ANALYST' }, { model: 'gemini', confidence: 0.9, recommendedAction: 'BLOCK' })).toBeNull();
    });
});
