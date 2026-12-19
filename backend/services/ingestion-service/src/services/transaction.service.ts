import { prisma } from '@sentinelpay/database';
import { TransactionInput } from '../api/validators';
import { kafkaProducer } from '../kafka/producer';
import { config } from '../config';
import { contextService } from './context.service';
import { referenceService } from './reference.service';

/** Distance under which a merchant counts as local (dataset: is_local = geo_distance < 30). */
const LOCAL_DISTANCE = 30;

export class UnknownReferenceError extends Error {}
export class DuplicateTransactionError extends Error {}

/** Hour (0-23) and day of week (0 = Monday, as in the dataset) in the bank's timezone. */
function localTime(date: Date): { hour: number; dayOfWeek: number } {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: config.bank.timezone,
        hour: 'numeric',
        hourCycle: 'h23',
        weekday: 'short',
    }).formatToParts(date);
    const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
    const weekday = parts.find(p => p.type === 'weekday')?.value ?? 'Mon';
    const dayOfWeek = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday);
    return { hour, dayOfWeek };
}

function round2(x: number): number {
    return Math.round(x * 100) / 100;
}

export class TransactionService {
    /**
     * 1. Look up the customer and merchant
     * 2. Derive the dataset features + context features (Redis)
     * 3. Save to PostgreSQL
     * 4. Publish to Kafka (ML scores it, analytics streams it to the console)
     */
    async processTransaction(input: TransactionInput) {
        const [customer, merchant] = await Promise.all([
            referenceService.getCustomer(input.customerId),
            referenceService.getMerchant(input.merchantId),
        ]);
        if (!customer) throw new UnknownReferenceError(`Unknown customer ${input.customerId}`);
        if (!merchant) throw new UnknownReferenceError(`Unknown merchant ${input.merchantId}`);

        const existing = await prisma.transaction.findUnique({ where: { txId: input.txId }, select: { id: true } });
        if (existing) throw new DuplicateTransactionError(`Transaction ${input.txId} already exists`);

        const timestamp = input.timestamp ? new Date(input.timestamp) : new Date();
        const { hour, dayOfWeek } = localTime(timestamp);
        const geoDistance = round2(Math.hypot(customer.homeX - merchant.x, customer.homeY - merchant.y));

        const context = await contextService.computeAndRecord({
            customerId: customer.id,
            txId: input.txId,
            ts: timestamp.getTime(),
            amount: input.amount,
            merchantId: merchant.id,
            merchantX: merchant.x,
            merchantY: merchant.y,
            deviceId: input.deviceId,
            knownDevices: customer.knownDevices,
        });

        const tx = await prisma.transaction.create({
            data: {
                txId: input.txId,
                customerId: customer.id,
                merchantId: merchant.id,
                timestamp,

                amount: input.amount,
                currency: input.currency,
                channel: input.channel,
                deviceId: input.deviceId,
                mcc: merchant.mcc,
                category: merchant.category,
                highRiskMcc: merchant.highRiskMcc,
                customerX: customer.homeX,
                customerY: customer.homeY,
                merchantX: merchant.x,
                merchantY: merchant.y,

                hour,
                dayOfWeek,
                isWeekend: dayOfWeek >= 5,
                geoDistance,
                isLocal: geoDistance < LOCAL_DISTANCE,
                visitCount: context.visitCount,
                timeSinceLastTxnMin: context.timeSinceLastTxnMin,
                distanceFromLastTxn: context.distanceFromLastTxn,

                isNewDevice: context.isNewDevice,
                isNight: hour < 6,
                txCount1h: context.txCount1h,
                amount24h: context.amount24h,
                amountToAvgRatio: customer.avgAmount > 0 ? round2(input.amount / customer.avgAmount) : 0,

                simScenario: input.sim?.scenario ?? 'NORMAL',
                simIsFraud: input.sim?.isFraud ?? false,
            },
        });

        await kafkaProducer.publishTransaction(tx, merchant.name);

        return tx;
    }
}

export const transactionService = new TransactionService();
