import { Kafka, Producer } from 'kafkajs';

/**
 * decisions              -> notification service (customer and staff alerts)
 * investigation-requests -> investigation service (the agent)
 */
export const DECISIONS_TOPIC = 'decisions';
export const INVESTIGATION_REQUESTS_TOPIC = 'investigation-requests';

const KAFKA_BROKERS = (process.env.KAFKA_BOOTSTRAP_SERVERS || 'localhost:9092').split(',');
const CLIENT_ID = `${process.env.SERVICE_NAME || 'analytics-service'}-producer`;

let producer: Producer | null = null;
let connecting: Promise<Producer> | null = null;

async function getProducer(): Promise<Producer> {
    if (producer) return producer;
    if (!connecting) {
        const p = new Kafka({ clientId: CLIENT_ID, brokers: KAFKA_BROKERS }).producer({ allowAutoTopicCreation: true });
        connecting = p.connect().then(() => {
            producer = p;
            return p;
        }).catch((err) => {
            connecting = null;
            throw err;
        });
    }
    return connecting;
}

async function send(topic: string, key: string, value: unknown) {
    const p = await getProducer();
    await p.send({ topic, messages: [{ key, value: JSON.stringify(value) }] });
}

export interface DecisionEvent {
    meta: { timestamp: string; source: string };
    tx_id: string;
    transaction_id: string;
    customer_id: string;
    decision: string;
    routing: string | null;
    source: 'ROUTING' | 'POLICY' | 'CUSTOMER' | 'ANALYST';
    reasons: { code: string; text: string }[];
    risk_level: string | null;
    fraud_probability: number | null;
    expected_loss: number | null;
    amount: number;
    currency: string;
    channel: string;
    merchant: string | null;
    category: string;
    timestamp: string;
}

export interface InvestigationRequest {
    meta: { timestamp: string; source: string };
    tx_id: string;
    transaction_id: string;
    trigger: 'RISK' | 'AUDIT' | 'MANUAL';
    /** Higher goes first: 3 blocked, 2 flagged or manual, 1 audit. Ties go by expected loss. */
    priority: number;
    expected_loss: number | null;
}

export function publishDecision(event: DecisionEvent) {
    return send(DECISIONS_TOPIC, event.tx_id, event);
}

export function publishInvestigationRequest(request: InvestigationRequest) {
    return send(INVESTIGATION_REQUESTS_TOPIC, request.tx_id, request);
}

export async function stopProducer() {
    if (producer) await producer.disconnect();
    producer = null;
    connecting = null;
}
