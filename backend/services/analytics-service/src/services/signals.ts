/**
 * Risk signals: the transaction's own features turned into readable tags for the console.
 * They describe the transaction; they are NOT a fraud decision (the models decide).
 * Thresholds follow what the fraud types in dataset/FraudX_SimS.csv look like.
 */

import { isImpossibleTravel } from './policy';

export type SignalLevel = 'high' | 'medium' | 'info';

export interface Signal {
    code: string;
    label: string;
    level: SignalLevel;
}

export interface SignalInput {
    channel: string;
    isNewDevice: boolean;
    isNight: boolean;
    hour: number;
    geoDistance: number;
    isLocal: boolean;
    highRiskMcc: boolean;
    category: string;
    txCount1h: number;
    visitCount: number;
    amountToAvgRatio: number;
    timeSinceLastTxnMin: number | null;
    distanceFromLastTxn: number | null;
}

export function computeSignals(t: SignalInput): Signal[] {
    const s: Signal[] = [];

    if (t.isNewDevice) s.push({ code: 'NEW_DEVICE', label: 'New device', level: 'high' });
    if (t.amountToAvgRatio >= 3) {
        s.push({ code: 'AMOUNT_SPIKE', label: `${t.amountToAvgRatio.toFixed(1)}× usual amount`, level: 'high' });
    } else if (t.amountToAvgRatio >= 1.6) {
        s.push({ code: 'AMOUNT_HIGH', label: `${t.amountToAvgRatio.toFixed(1)}× usual amount`, level: 'medium' });
    }
    if (t.txCount1h >= 5) s.push({ code: 'BURST', label: `${t.txCount1h} payments in the last hour`, level: 'high' });
    // Same rule as risk routing (policy.ts), so the tag and the decision never disagree
    if (isImpossibleTravel(t)) {
        s.push({ code: 'IMPOSSIBLE_TRAVEL', label: `Moved ${Math.round(t.distanceFromLastTxn ?? 0)} in ${Math.round(t.timeSinceLastTxnMin ?? 0)} min`, level: 'high' });
    }
    if (t.geoDistance >= 90) {
        s.push({ code: 'VERY_FAR', label: `Very far from home (${Math.round(t.geoDistance)})`, level: 'high' });
    }
    if (t.isNight) s.push({ code: 'NIGHT', label: `Night-time (${String(t.hour).padStart(2, '0')}:00)`, level: 'medium' });
    if (t.visitCount >= 2) s.push({ code: 'REPEAT_HITS', label: `${t.visitCount} earlier hits at this merchant today`, level: 'medium' });
    if (t.highRiskMcc) s.push({ code: 'HIGH_RISK_MCC', label: `High-risk merchant (${t.category})`, level: 'info' });
    if (!t.isLocal && t.geoDistance < 90) s.push({ code: 'NON_LOCAL', label: 'Away from home area', level: 'info' });

    return s;
}
