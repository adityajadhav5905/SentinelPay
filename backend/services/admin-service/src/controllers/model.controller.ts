import { Request, Response } from 'express';
import axios from 'axios';
import { prisma } from '@sentinelpay/database';

// 127.0.0.1, not localhost: uvicorn listens on IPv4 only and Node may resolve localhost to ::1.
const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000';
const INVESTIGATION_SERVICE_URL = process.env.INVESTIGATION_SERVICE_URL || 'http://127.0.0.1:8001';

/**
 * GET /admin/models
 * The active Isolation Forest and XGBoost models (metadata, cut-offs, test metrics) and
 * every saved version, as reported by the ML service. Models are versioned files in the
 * ML service (models/<family>/<version>/), trained offline by its scripts/train_*.py.
 * Also the investigation agent's status (Gemini usage, queue, knowledge base size).
 */
export const listModels = async (_req: Request, res: Response) => {
    const [health, active, versions, xgboost, agent] = await Promise.allSettled([
        axios.get(`${ML_SERVICE_URL}/v1/health`, { timeout: 5000 }),
        axios.get(`${ML_SERVICE_URL}/v1/model`, { timeout: 5000 }),
        axios.get(`${ML_SERVICE_URL}/v1/models`, { timeout: 5000 }),
        axios.get(`${ML_SERVICE_URL}/v1/xgboost`, { timeout: 5000 }),
        axios.get(`${INVESTIGATION_SERVICE_URL}/v1/status`, { timeout: 5000 }),
    ]);
    const investigationAgent = agent.status === 'fulfilled' ? agent.value.data : null;

    if (health.status === 'rejected') {
        res.json({ mlServiceStatus: 'unreachable', activeModel: null, versions: [], xgboostModel: null, xgboostVersions: [], investigationAgent });
        return;
    }

    res.json({
        mlServiceStatus: health.value.data?.status ?? 'unknown',
        activeModel: active.status === 'fulfilled' ? active.value.data : null,
        versions: versions.status === 'fulfilled' ? versions.value.data?.versions ?? [] : [],
        xgboostModel: xgboost.status === 'fulfilled' ? xgboost.value.data : null,
        xgboostVersions: versions.status === 'fulfilled' ? versions.value.data?.xgboostVersions ?? [] : [],
        investigationAgent,
    });
};

/** Raw fields the models read (ml-service src/ml/features.py RAW_FIELDS). */
const RAW_FIELDS = {
    amount: true,
    amountToAvgRatio: true,
    txCount1h: true,
    amount24h: true,
    geoDistance: true,
    distanceFromLastTxn: true,
    timeSinceLastTxnMin: true,
    visitCount: true,
    isNewDevice: true,
    hour: true,
    isNight: true,
    highRiskMcc: true,
    channel: true,
    currency: true,
} as const;

/**
 * Labelled live payments for retraining. A payment's label is the analyst's (FRAUD / GENUINE);
 * without one, the customer's reply to the "Was this you?" alert (NO = fraud, YES = genuine).
 * The simulator's ground truth is never exported.
 */
export async function labelledPayments() {
    const txs = await prisma.transaction.findMany({
        where: {
            OR: [
                { analystLabel: { not: null } },
                { customerAlerts: { some: { reply: { not: null } } } },
            ],
        },
        select: {
            txId: true,
            timestamp: true,
            analystLabel: true,
            ...RAW_FIELDS,
            customerAlerts: {
                where: { reply: { not: null } },
                orderBy: { repliedAt: 'desc' },
                take: 1,
                select: { reply: true },
            },
        },
        orderBy: { timestamp: 'asc' },
    });

    return txs.map(({ customerAlerts, analystLabel, timestamp, ...rest }) => {
        const reply = customerAlerts[0]?.reply ?? null;
        const label = analystLabel ?? (reply === 'NO' ? 'FRAUD' : 'GENUINE');
        return { ...rest, timestamp: timestamp.toISOString(), label, labelSource: analystLabel ? 'ANALYST' : 'CUSTOMER' };
    });
}

function mlError(err: unknown) {
    if (axios.isAxiosError(err)) {
        if (err.response) return { status: err.response.status, error: err.response.data?.detail ?? 'ML service error' };
        return { status: 503, error: 'The ML service did not answer. Start it and try again.' };
    }
    return { status: 500, error: 'Unexpected error' };
}

/**
 * GET /admin/models/retrain
 * The current or last retraining run, and how many labelled payments a new run would use.
 */
export const retrainStatus = async (_req: Request, res: Response) => {
    try {
        const rows = await labelledPayments();
        const fraud = rows.filter(r => r.label === 'FRAUD').length;
        const labels = { total: rows.length, fraud, genuine: rows.length - fraud };
        try {
            const { data } = await axios.get(`${ML_SERVICE_URL}/v1/xgboost/retrain`, { timeout: 5000 });
            res.json({ labels, run: data });
        } catch {
            res.json({ labels, run: null });
        }
    } catch (error) {
        console.error('Error reading retraining status:', error);
        res.status(500).json({ error: 'Failed to read retraining status' });
    }
};

/**
 * POST /admin/models/retrain
 * Retrains XGBoost with the dataset plus every labelled live payment (the feedback loop).
 * Runs in the ML service in the background; the new version goes live only if it is not
 * worse on the test days than the active one.
 */
export const startRetrain = async (req: Request, res: Response) => {
    try {
        const rows = await labelledPayments();
        if (rows.length === 0) {
            res.status(400).json({ error: 'No labelled payments yet. Mark payments fraud or genuine first.' });
            return;
        }
        const user = (req as any).user;
        let run;
        try {
            ({ data: run } = await axios.post(
                `${ML_SERVICE_URL}/v1/xgboost/retrain`,
                { rows, requestedBy: user?.email ?? user?.userId ?? null },
                { timeout: 30000 },
            ));
        } catch (err) {
            const e = mlError(err);
            res.status(e.status).json({ error: e.error });
            return;
        }
        const fraud = rows.filter(r => r.label === 'FRAUD').length;
        await prisma.auditLog.create({
            data: {
                userId: user?.userId,
                action: 'MODEL_RETRAIN_STARTED',
                details: { family: 'xgboost', labelledPayments: rows.length, fraud, genuine: rows.length - fraud },
            },
        });
        res.status(202).json({ labels: { total: rows.length, fraud, genuine: rows.length - fraud }, run });
    } catch (error) {
        console.error('Error starting retraining:', error);
        res.status(500).json({ error: 'Failed to start retraining' });
    }
};

/**
 * POST /admin/models/activate { version }
 * Makes a saved XGBoost version the live one (for example to roll back a retrained version).
 */
export const activateVersion = async (req: Request, res: Response) => {
    const version = req.body?.version;
    if (typeof version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(version)) {
        res.status(400).json({ error: 'version must look like v1.2.0' });
        return;
    }
    try {
        const { data } = await axios.post(`${ML_SERVICE_URL}/v1/xgboost/activate`, { version }, { timeout: 30000 });
        await prisma.auditLog.create({
            data: { userId: (req as any).user?.userId, action: 'MODEL_ACTIVATED', details: { family: 'xgboost', version } },
        });
        res.json(data);
    } catch (err) {
        const e = mlError(err);
        res.status(e.status).json({ error: e.error });
    }
};
