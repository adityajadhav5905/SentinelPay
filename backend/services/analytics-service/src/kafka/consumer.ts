import { Kafka, EachMessagePayload, CompressionTypes, CompressionCodecs } from 'kafkajs';
import { SnappyCodec } from 'kafkajs-snappy';
import { prisma, Prisma, Severity } from '@sentinelpay/database';
import { sseManager } from '../services/sse.service';
import { computeSignals } from '../services/signals';
import { routeTransaction, applyAgentRecommendation, DecisionState } from '../services/policy';
import { DECISION_SELECT, DecisionTx, announceDecision, loadDecisionTx, reasonsOf, requestInvestigation } from '../services/decisions';

// The ML service may publish Snappy-compressed messages
CompressionCodecs[CompressionTypes.Snappy] = SnappyCodec;

const KAFKA_BROKERS = (process.env.KAFKA_BOOTSTRAP_SERVERS || 'localhost:9092').split(',');
const CLIENT_ID = process.env.SERVICE_NAME || 'analytics-service';
const GROUP_ID = `${CLIENT_ID}-group`;
const CONSUMER_RETRY_DELAY_MS = 5000;
const SEVERITIES = new Set<string>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

/**
 * transactions   -> stream every new payment to the console (SSE "transaction.new")
 * scores         -> attach both model results to that payment (SSE "transaction.scored"),
 *                   then route it once: APPROVED / FLAGGED / BLOCKED (SSE "transaction.decided"),
 *                   publish the decision and, when needed, ask the agent to investigate
 * investigations -> store the agent's result (SSE "transaction.investigated") and apply
 *                   policy validation, which may make the decision stricter
 */
export const startKafkaConsumer = async () => {
    const kafka = new Kafka({
        clientId: CLIENT_ID,
        brokers: KAFKA_BROKERS,
        retry: { initialRetryTime: 100, retries: 8 },
    });
    const consumer = kafka.consumer({ groupId: GROUP_ID });
    const topics = ['transactions', 'scores', 'investigations'];

    try {
        // A topic only appears once someone writes to it, and subscribing to a missing
        // topic fails. Create them here so start-up order between services does not matter.
        const admin = kafka.admin();
        await admin.connect();
        try {
            const existing = new Set(await admin.listTopics());
            const missing = topics.filter((topic) => !existing.has(topic));
            if (missing.length > 0) {
                await admin.createTopics({ topics: missing.map((topic) => ({ topic })), waitForLeaders: true });
            }
        } finally {
            await admin.disconnect();
        }

        await consumer.connect();
        // New payments only stream to open consoles, so old ones can be skipped.
        await consumer.subscribe({ topics: ['transactions'], fromBeginning: false });
        // Scores and investigations are written to the database and must never be skipped.
        // When this group has no saved position yet (new topic or new group), "latest" would
        // silently drop every message produced before the first fetch, so start from the
        // beginning instead. Both handlers are safe to replay: a payment is routed only once,
        // and an agent result can only make a decision stricter.
        await consumer.subscribe({ topics: ['scores', 'investigations'], fromBeginning: true });
        console.log(`✅ [${CLIENT_ID}] Kafka consumer subscribed to: ${topics.join(', ')}`);

        await consumer.run({
            eachMessage: async ({ topic, message }: EachMessagePayload) => {
                if (!message.value) return;
                try {
                    const event = JSON.parse(message.value.toString());
                    if (topic === 'transactions') {
                        handleTransactionEvent(event);
                    } else if (topic === 'scores') {
                        await handleScoreEvent(event);
                    } else if (topic === 'investigations') {
                        await handleInvestigationEvent(event);
                    }
                } catch (err) {
                    // Never crash the consumer on one bad message
                    console.error(`[${CLIENT_ID}] ❌ Failed to process message on ${topic}:`, err);
                }
            },
        });
    } catch (error) {
        console.error(`❌ [${CLIENT_ID}] Failed to start consumer:`, error);
        try {
            await consumer.disconnect();
        } catch {
            // it may never have connected
        }
        console.log(`🔁 [${CLIENT_ID}] Retrying Kafka consumer in ${CONSUMER_RETRY_DELAY_MS / 1000}s...`);
        setTimeout(() => void startKafkaConsumer(), CONSUMER_RETRY_DELAY_MS);
    }
};

function handleTransactionEvent(event: any) {
    const tx = event?.data?.details;
    if (!tx?.txId) return; // message from an older format

    sseManager.broadcast('transaction.new', {
        id: tx.id,
        txId: tx.txId,
        customerId: tx.customerId,
        merchantId: tx.merchantId,
        merchantName: event.data.merchant,
        amount: tx.amount,
        channel: tx.channel,
        category: tx.category,
        timestamp: tx.timestamp,
        signals: computeSignals(tx),
    });
}

const LEVELS = new Set(['LOW', 'MEDIUM', 'HIGH']);

async function handleScoreEvent(event: any) {
    const txId: string | undefined = event?.tx_id;
    if (!txId) return;

    const existing = await prisma.transaction.findUnique({
        where: { txId },
        select: { id: true, channel: true, timeSinceLastTxnMin: true, distanceFromLastTxn: true, routing: true },
    });
    if (!existing) {
        console.warn(`⚠️ [${CLIENT_ID}] Score for unknown transaction ${txId} (ignored)`);
        return;
    }

    // Isolation Forest: kept on the transaction only when it flagged it (MEDIUM / HIGH)
    const forest = event.isolation_forest;
    const forestSeverity = String(forest?.severity ?? 'LOW');
    const flagged = forestSeverity !== 'LOW' && SEVERITIES.has(forestSeverity);
    const anomaly = {
        anomalyScore: flagged ? Number(forest.score) : null,
        anomalySeverity: flagged ? (forestSeverity as Severity) : null,
        anomalyFlags: flagged && Array.isArray(forest.flags) ? forest.flags : [],
        anomalyExplanation: flagged ? forest.explanation ?? null : null,
    };

    // XGBoost: kept for every transaction
    const xgb = event.xgboost;
    const level = String(xgb?.risk_level ?? '');
    const hasRisk = Boolean(xgb) && LEVELS.has(level);
    const risk = {
        fraudProbability: hasRisk ? Number(xgb.fraud_probability) : null,
        riskLevel: hasRisk ? level : null,
        expectedLoss: hasRisk ? Number(xgb.expected_loss) : null,
        riskReasons: hasRisk && Array.isArray(xgb.reasons) ? xgb.reasons : hasRisk ? [] : Prisma.DbNull,
    };

    // Risk routing happens once per payment; a replayed score only rewrites the same values
    const routed = existing.routing
        ? null
        : routeTransaction({
            channel: existing.channel,
            timeSinceLastTxnMin: existing.timeSinceLastTxnMin,
            distanceFromLastTxn: existing.distanceFromLastTxn,
            riskLevel: risk.riskLevel,
            fraudProbability: risk.fraudProbability,
            anomalySeverity: anomaly.anomalySeverity,
        });
    const now = new Date();

    const updated = (await prisma.transaction.update({
        where: { id: existing.id },
        data: {
            ...anomaly,
            ...risk,
            scoredAt: now,
            ...(routed
                ? {
                    routing: routed.decision,
                    decision: routed.decision,
                    decisionSource: 'ROUTING',
                    decisionReasons: routed.reasons as unknown as Prisma.InputJsonValue,
                    decidedAt: now,
                    flaggedAt: routed.decision === 'APPROVED' ? null : now,
                    investigation: routed.investigation,
                }
                : {}),
        },
        select: DECISION_SELECT,
    })) as DecisionTx;

    sseManager.broadcast('transaction.scored', {
        txId,
        ...anomaly,
        fraudProbability: risk.fraudProbability,
        riskLevel: risk.riskLevel,
        expectedLoss: risk.expectedLoss,
        riskReasons: Array.isArray(risk.riskReasons) ? risk.riskReasons : null,
    });

    if (!routed) return;
    await announceDecision(updated, 'ROUTING');
    if (routed.investigation) {
        try {
            await requestInvestigation(updated, routed.investigation);
        } catch (err) {
            console.error(`[${CLIENT_ID}] Failed to request an investigation for ${txId}:`, err);
        }
    }
}

const ACTIONS = new Set(['APPROVE', 'VERIFY', 'BLOCK']);
const TRIGGERS = new Set(['RISK', 'AUDIT', 'MANUAL']);

async function handleInvestigationEvent(event: any) {
    const txId: string | undefined = event?.tx_id;
    if (!txId) return;
    const action = String(event.recommended_action ?? '');
    const assessment = String(event.risk_assessment ?? '');
    if (!ACTIONS.has(action) || !LEVELS.has(assessment)) {
        console.warn(`⚠️ [${CLIENT_ID}] Investigation for ${txId} has an unknown action or assessment (ignored)`);
        return;
    }

    const tx = await loadDecisionTx({ txId });
    if (!tx) {
        console.warn(`⚠️ [${CLIENT_ID}] Investigation for unknown transaction ${txId} (ignored)`);
        return;
    }

    const confidence = Math.min(Math.max(Number(event.confidence) || 0, 0), 1);
    const model = String(event.model ?? 'unknown');
    const data = {
        trigger: TRIGGERS.has(event.trigger) ? event.trigger : 'RISK',
        riskAssessment: assessment,
        confidence,
        recommendedAction: action,
        summary: String(event.summary ?? '').slice(0, 4000),
        evidence: Array.isArray(event.evidence) ? event.evidence : [],
        sources: Array.isArray(event.sources) ? event.sources : [],
        steps: Array.isArray(event.steps) ? event.steps : [],
        model,
        durationMs: Math.round(Number(event.duration_ms) || 0),
    };
    const saved = await prisma.investigation.upsert({
        where: { transactionId: tx.id },
        create: { transactionId: tx.id, ...data },
        update: data,
    });
    sseManager.broadcast('transaction.investigated', { txId, investigationResult: saved });

    // Policy validation: deterministic rules decide whether the recommendation is applied
    const change = applyAgentRecommendation(
        { decision: tx.decision as DecisionState | null, decisionSource: tx.decisionSource },
        { recommendedAction: action, confidence, model },
    );
    if (!change) return;

    const updated = (await prisma.transaction.update({
        where: { id: tx.id },
        data: {
            decision: change.decision,
            decisionSource: 'POLICY',
            decisionReasons: [...reasonsOf(tx), change.reason] as unknown as Prisma.InputJsonValue,
            decidedAt: new Date(),
            flaggedAt: tx.flaggedAt ?? new Date(), // first time this payment is held
        },
        select: DECISION_SELECT,
    })) as DecisionTx;
    await announceDecision(updated, 'POLICY');
}
