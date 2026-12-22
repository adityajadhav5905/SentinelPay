// src/kafka/consumer.ts
import { Kafka, EachMessagePayload } from 'kafkajs';
import { prisma, Prisma } from '@sentinelpay/database';

import { sendEmailNotification } from '../services/email.service';
import { sendSmsNotification } from '../services/sms.service';
import { getUserContext, canSendNotification } from '../services/user-context.service';

const KAFKA_BROKERS = process.env.KAFKA_BOOTSTRAP_SERVERS?.split(',') || ['localhost:9092'];
const DECISIONS_TOPIC = process.env.KAFKA_DECISIONS_TOPIC || 'decisions';
const KAFKA_GROUP_ID = process.env.KAFKA_GROUP_ID || 'notification-service-group';
const BANK_TIMEZONE = process.env.BANK_TIMEZONE || 'Asia/Kolkata';

/**
 * Customer and staff alerts, driven by the risk routing decision (CLAUDE.md section 9).
 *
 * decisions -> FLAGGED or BLOCKED by routing or by the agent (policy validation):
 *   1. a "Was this you?" alert to the customer, stored as a CustomerAlert
 *   2. for BLOCKED payments, an email / SMS to each active staff member whose settings allow it
 * Decisions made by the customer themselves (their reply) are not alerted again.
 *
 * Replaying the topic is safe: one customer alert per (payment, decision) and one staff
 * notification per (payment, staff member, channel).
 */
interface DecisionEvent {
  tx_id: string;
  transaction_id: string;
  customer_id: string;
  decision: 'APPROVED' | 'FLAGGED' | 'VERIFIED' | 'BLOCKED';
  source: 'ROUTING' | 'POLICY' | 'CUSTOMER' | 'ANALYST';
  reasons: { code: string; text: string }[];
  risk_level: string | null;
  fraud_probability: number | null;
  amount: number;
  merchant: string | null;
  category: string;
  timestamp: string;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });

function when(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: BANK_TIMEZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The text the customer receives. Plain and short, as CLAUDE.md section 9 asks. */
export function customerMessage(e: Pick<DecisionEvent, 'decision' | 'amount' | 'merchant' | 'category' | 'timestamp'> & { source?: DecisionEvent['source'] }) {
  const what = `${inr.format(e.amount)} at ${e.merchant ?? e.category} on ${when(e.timestamp)}`;
  if (e.decision === 'BLOCKED' && e.source === 'ANALYST') {
    // An analyst confirmed it as fraud; a YES reply no longer releases it (policy.ts)
    return `SentinelPay: we blocked a payment of ${what} because our fraud team found it was not made by you. If you did make it, please call the bank.`;
  }
  if (e.decision === 'BLOCKED') {
    return `SentinelPay: we blocked a payment of ${what} to protect your account. Reply YES if it was you and we will release it, or NO if it was not.`;
  }
  return `SentinelPay: a payment of ${what} is on hold. Was this you? Reply YES or NO.`;
}

export const startKafkaConsumer = async () => {
  const kafka = new Kafka({ clientId: 'notification-service', brokers: KAFKA_BROKERS });
  const consumer = kafka.consumer({ groupId: KAFKA_GROUP_ID });

  // Subscribing to a topic that does not exist yet fails, so create it first
  const admin = kafka.admin();
  await admin.connect();
  try {
    if (!(await admin.listTopics()).includes(DECISIONS_TOPIC)) {
      await admin.createTopics({ topics: [{ topic: DECISIONS_TOPIC }], waitForLeaders: true });
    }
  } finally {
    await admin.disconnect();
  }

  await consumer.connect();
  // From the beginning when this group has no saved position, so no alert is lost; replays are harmless
  await consumer.subscribe({ topic: DECISIONS_TOPIC, fromBeginning: true });
  console.log(`📩 Subscribed to topic: ${DECISIONS_TOPIC}`);

  await consumer.run({
    eachMessage: async ({ message }: EachMessagePayload) => {
      if (!message.value) return;
      try {
        const event = JSON.parse(message.value.toString()) as DecisionEvent;
        await handleDecision(event);
      } catch (err) {
        console.error('❌ Failed to process decision event:', err);
      }
    },
  });
};

async function handleDecision(e: DecisionEvent) {
  if (!e?.tx_id || !e.transaction_id) return;
  if (e.decision !== 'FLAGGED' && e.decision !== 'BLOCKED') return;
  if (e.source === 'CUSTOMER') return;

  await alertCustomer(e);
  // Staff are alerted about blocks made by the system; an analyst's own block needs no alert
  if (e.decision === 'BLOCKED' && e.source !== 'ANALYST') await alertStaff(e);
}

async function alertCustomer(e: DecisionEvent) {
  const exists = await prisma.customerAlert.findUnique({
    where: { transactionId_decision: { transactionId: e.transaction_id, decision: e.decision } },
    select: { id: true },
  });
  if (exists) return;

  // The simulated customers have no phone number on file, so the message is stored and shown
  // in the console, where staff can record a reply taken by phone.
  const message = customerMessage(e);
  try {
    await prisma.customerAlert.create({
      data: {
        transactionId: e.transaction_id,
        customerId: e.customer_id,
        decision: e.decision,
        channel: 'SMS',
        message,
        status: 'NO_CONTACT',
      },
    });
    console.log(`📨 Customer alert for ${e.tx_id} (${e.decision}) stored: no phone number on file`);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return; // created meanwhile
    throw err;
  }
}

async function alertStaff(e: DecisionEvent) {
  const staff = await prisma.user.findMany({ where: { accountStatus: 'ACTIVE' }, select: { id: true } });
  const reasons = e.reasons.map(r => r.text).join('; ');
  const subject = `Blocked payment ${e.tx_id}: ${inr.format(e.amount)} at ${e.merchant ?? e.category}`;
  const body =
    `A payment was blocked by SentinelPay.\n\n` +
    `Transaction: ${e.tx_id}\nCustomer: ${e.customer_id}\nAmount: ${inr.format(e.amount)}\n` +
    `Merchant: ${e.merchant ?? e.category}\nTime: ${when(e.timestamp)}\n` +
    `Fraud probability: ${e.fraud_probability === null ? 'n/a' : `${(e.fraud_probability * 100).toFixed(1)}%`}\n` +
    `Why: ${reasons || 'n/a'}\n\nOpen the transaction in the console to review it.`;

  for (const { id } of staff) {
    const ctx = await getUserContext(id);
    if (!ctx) continue;

    if (ctx.email && canSendNotification(ctx, 'EMAIL', 'HIGH')) {
      await notifyOnce(id, 'EMAIL', e.tx_id, () => sendEmailNotification({ to: ctx.email!, subject, body }), { to: ctx.email });
    }
    if (ctx.phone && canSendNotification(ctx, 'SMS', 'HIGH')) {
      const sms = `SentinelPay: blocked ${inr.format(e.amount)} at ${e.merchant ?? e.category} (${e.tx_id}). Review it in the console.`;
      await notifyOnce(id, 'SMS', e.tx_id, () => sendSmsNotification({ to: ctx.phone!, message: sms }), { to: ctx.phone });
    }
  }
}

/** Send one staff notification per (staff member, channel, payment) and log the outcome. */
async function notifyOnce(
  userId: string,
  channel: 'EMAIL' | 'SMS',
  txId: string,
  send: () => Promise<boolean>,
  meta: Record<string, unknown>,
) {
  const done = await prisma.notificationLog.findFirst({ where: { userId, channel, anomalyId: txId }, select: { id: true } });
  if (done) return;

  const delivered = await send();
  await prisma.notificationLog.create({
    data: {
      userId,
      channel,
      // SKIPPED: no provider configured (the message was only written to the log) or it failed
      status: delivered ? 'SENT' : 'SKIPPED',
      anomalyId: txId,
      metadata: { ...meta, type: 'BLOCKED_PAYMENT', delivered } as Prisma.InputJsonValue,
    },
  });
}
