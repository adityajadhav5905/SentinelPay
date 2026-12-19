import { Kafka, Producer, Partitioners } from 'kafkajs';
import crypto from 'crypto';
import type { Transaction } from '@sentinelpay/database';
import { config } from '../config';

/**
 * Kafka message for the "transactions" topic.
 *
 * The shape (meta + data with tx_id/amount/currency/location/merchant/category) is the one
 * the existing ML service already consumes, so it keeps scoring without changes.
 * `data.details` carries the full transaction for other consumers; the ML service ignores it.
 */
export interface TransactionEvent {
    meta: {
        trace_id: string;
        timestamp: string;
        source: 'REALTIME_API';
        user_id: string;      // the bank channel (no staff account owns a transaction)
        end_user_id: string;  // the bank customer
    };
    data: {
        tx_id: string;
        amount: number;
        currency: string;
        location: string;
        merchant: string;
        category: string;
        details: Transaction;
    };
}

export class KafkaProducer {
    private producer: Producer;
    private isConnected = false;

    constructor() {
        const kafka = new Kafka({
            clientId: config.kafka.clientId,
            brokers: config.kafka.brokers,
        });
        this.producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner });
    }

    async connect(): Promise<void> {
        if (this.isConnected) return;
        await this.producer.connect();
        this.isConnected = true;
        console.log('✅ Kafka Producer connected');
    }

    async disconnect(): Promise<void> {
        if (!this.isConnected) return;
        await this.producer.disconnect();
        this.isConnected = false;
        console.log('🔌 Kafka Producer disconnected');
    }

    async publishTransaction(tx: Transaction, merchantName: string): Promise<string> {
        if (!this.isConnected) throw new Error('Kafka Producer is not connected');

        const traceId = crypto.randomUUID();
        const event: TransactionEvent = {
            meta: {
                trace_id: traceId,
                timestamp: tx.timestamp.toISOString(),
                source: 'REALTIME_API',
                user_id: 'bank',
                end_user_id: tx.customerId,
            },
            data: {
                tx_id: tx.txId,
                amount: tx.amount,
                currency: tx.currency,
                location: `${tx.merchantX},${tx.merchantY}`,
                merchant: merchantName,
                category: tx.category,
                details: tx,
            },
        };

        await this.producer.send({
            topic: config.kafka.topics.transactions,
            messages: [
                {
                    key: tx.customerId, // keeps one customer's payments in order
                    value: JSON.stringify(event),
                    headers: { 'trace-id': traceId, source: 'REALTIME_API' },
                },
            ],
        });
        return traceId;
    }
}

export const kafkaProducer = new KafkaProducer();
