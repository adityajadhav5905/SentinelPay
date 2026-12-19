import { Kafka, EachMessagePayload, CompressionTypes, CompressionCodecs } from 'kafkajs';
import { SnappyCodec } from 'kafkajs-snappy';
import { prisma, Severity } from '@sentinelpay/database';
import { sseManager } from '../services/sse.service';
import { computeSignals } from '../services/signals';

// The ML service may publish Snappy-compressed messages
CompressionCodecs[CompressionTypes.Snappy] = SnappyCodec;

const KAFKA_BROKERS = (process.env.KAFKA_BOOTSTRAP_SERVERS || 'localhost:9092').split(',');
const CLIENT_ID = process.env.SERVICE_NAME || 'analytics-service';
const GROUP_ID = `${CLIENT_ID}-group`;
const CONSUMER_RETRY_DELAY_MS = 5000;
const SEVERITIES = new Set<string>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

/**
 * transactions -> stream every new payment to the console (SSE "transaction.new")
 * anomalies    -> attach the Isolation Forest result to that payment (SSE "transaction.scored")
 */
export const startKafkaConsumer = async () => {
    const kafka = new Kafka({
        clientId: CLIENT_ID,
        brokers: KAFKA_BROKERS,
        retry: { initialRetryTime: 100, retries: 8 },
    });
    const consumer = kafka.consumer({ groupId: GROUP_ID });

    try {
        await consumer.connect();
        await consumer.subscribe({ topics: ['transactions', 'anomalies'], fromBeginning: false });
        console.log(`✅ [${CLIENT_ID}] Kafka consumer subscribed to: transactions, anomalies`);

        await consumer.run({
            eachMessage: async ({ topic, message }: EachMessagePayload) => {
                if (!message.value) return;
                try {
                    const event = JSON.parse(message.value.toString());
                    if (topic === 'transactions') {
                        handleTransactionEvent(event);
                    } else if (topic === 'anomalies') {
                        await handleAnomalyEvent(event);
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

async function handleAnomalyEvent(event: any) {
    const txId: string | undefined = event?.data?.tx_id;
    if (!txId) return;

    const severityRaw = String(event.verdict?.final_severity || 'MEDIUM');
    const severity = (SEVERITIES.has(severityRaw) ? severityRaw : 'MEDIUM') as Severity;

    const result = await prisma.transaction.updateMany({
        where: { txId },
        data: {
            anomalyScore: Number(event.analysis?.ml_score ?? 0),
            anomalySeverity: severity,
            anomalyFlags: Array.isArray(event.analysis?.rule_flags) ? event.analysis.rule_flags : [],
            anomalyExplanation: event.verdict?.explanation ?? null,
            scoredAt: new Date(),
        },
    });

    if (result.count === 0) {
        console.warn(`⚠️ [${CLIENT_ID}] Anomaly for unknown transaction ${txId} (ignored)`);
        return;
    }

    const delivered = sseManager.broadcast('transaction.scored', {
        txId,
        anomalyScore: Number(event.analysis?.ml_score ?? 0),
        anomalySeverity: severity,
        anomalyFlags: event.analysis?.rule_flags || [],
        anomalyExplanation: event.verdict?.explanation ?? null,
    });
    console.log(`🚩 [${CLIENT_ID}] ${txId} flagged ${severity} (sent to ${delivered} console connection(s))`);
}
