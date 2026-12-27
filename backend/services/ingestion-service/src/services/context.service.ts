import Redis from 'ioredis';
import { config } from '../config';

/**
 * Transaction Context Engine (CLAUDE.md layer 2).
 *
 * Keeps a short rolling history per customer in Redis so each new payment can be
 * compared with what the same customer did just before it:
 *   ctx:{customerId}:tx   sorted set, score = event time (ms),
 *                         member = "txId|amount|merchantId|merchantX|merchantY"
 *   ctx:{customerId}:dev  hash, deviceId -> first time seen (ms)
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEEP_MS = 25 * HOUR;
const KEY_TTL_SECONDS = 2 * 24 * 3600;

export interface ContextFeatures {
    txCount1h: number;
    amount24h: number;
    visitCount: number;
    timeSinceLastTxnMin: number | null;
    distanceFromLastTxn: number | null;
    isNewDevice: boolean;
}

interface HistoryEntry {
    ts: number;
    amount: number;
    merchantId: number;
    x: number;
    y: number;
}

class ContextService {
    private redis: Redis;

    constructor() {
        this.redis = new Redis(config.redis.url, { maxRetriesPerRequest: 3, lazyConnect: true });
        this.redis.on('error', err => console.error('❌ Redis error:', err.message));
    }

    async connect(): Promise<void> {
        if (this.redis.status === 'wait') await this.redis.connect();
        await this.redis.ping();
        console.log('✅ Redis connected (context engine)');
    }

    async disconnect(): Promise<void> {
        await this.redis.quit();
    }

    /**
     * Computes the context features for a payment, then records it in the history.
     */
    async computeAndRecord(params: {
        customerId: string;
        txId: string;
        ts: number;
        amount: number;
        merchantId: number;
        merchantX: number;
        merchantY: number;
        deviceId: string;
        knownDevices: string[];
    }): Promise<ContextFeatures> {
        const { customerId, txId, ts, amount, merchantId, merchantX, merchantY, deviceId, knownDevices } = params;
        const txKey = `ctx:${customerId}:tx`;
        const devKey = `ctx:${customerId}:dev`;

        const [windowRaw, lastRaw, deviceFirstSeen] = await Promise.all([
            this.redis.zrangebyscore(txKey, ts - DAY, `(${ts}`, 'WITHSCORES'),
            this.redis.zrevrangebyscore(txKey, `(${ts}`, '-inf', 'WITHSCORES', 'LIMIT', 0, 1),
            this.redis.hget(devKey, deviceId),
        ]);

        const window = parseEntries(windowRaw);
        const last = parseEntries(lastRaw)[0];

        const txCount1h = window.filter(e => e.ts > ts - HOUR).length;
        const amount24h = round2(window.reduce((sum, e) => sum + e.amount, 0));
        const visitCount = window.filter(e => e.merchantId === merchantId).length;
        const timeSinceLastTxnMin = last ? round2((ts - last.ts) / 60_000) : null;
        const distanceFromLastTxn = last ? round2(Math.hypot(merchantX - last.x, merchantY - last.y)) : null;

        // A device is "new" if it is not one of the customer's known devices and
        // was first seen less than 24h ago (so a fraudster's burst keeps showing as new).
        const firstSeen = deviceFirstSeen ? Number(deviceFirstSeen) : null;
        const isNewDevice = !knownDevices.includes(deviceId) && (firstSeen === null || ts - firstSeen < DAY);

        const member = `${txId}|${amount}|${merchantId}|${merchantX}|${merchantY}`;
        const trimBefore = Math.max(ts, Date.now()) - KEEP_MS;
        await this.redis
            .multi()
            .zadd(txKey, ts, member)
            .zremrangebyscore(txKey, '-inf', trimBefore)
            .expire(txKey, KEY_TTL_SECONDS)
            .hsetnx(devKey, deviceId, String(ts))
            .expire(devKey, KEY_TTL_SECONDS * 15)
            .exec();

        return { txCount1h, amount24h, visitCount, timeSinceLastTxnMin, distanceFromLastTxn, isNewDevice };
    }
}

function parseEntries(raw: string[]): HistoryEntry[] {
    const out: HistoryEntry[] = [];
    for (let i = 0; i < raw.length; i += 2) {
        const [, amount, merchantId, x, y] = raw[i].split('|');
        out.push({ ts: Number(raw[i + 1]), amount: Number(amount), merchantId: Number(merchantId), x: Number(x), y: Number(y) });
    }
    return out;
}

function round2(x: number): number {
    return Math.round(x * 100) / 100;
}

export const contextService = new ContextService();
