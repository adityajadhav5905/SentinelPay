import { Router, Request, Response } from 'express';
import { prisma, Prisma } from '@sentinelpay/database';
import { sseManager } from '../services/sse.service';
import { computeSignals } from '../services/signals';
import { requireAdmin } from '../middleware/auth.middleware';

const router = Router();

/**
 * Admin analysis API for the bank console.
 * Every route requires a staff login (requireAuth is applied in app.ts).
 * Amounts are stored at the dataset's scale; the console shows them in ₹.
 */

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

const RANGES: Record<string, number | null> = {
    '1h': 3_600_000,
    '24h': 24 * 3_600_000,
    '7d': 7 * 24 * 3_600_000,
    '30d': 30 * 24 * 3_600_000,
    all: null,
};

function rangeStart(range: unknown): Date | null {
    const ms = RANGES[String(range ?? '24h')] ?? RANGES['24h'];
    return ms === null ? null : new Date(Date.now() - ms);
}

const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** Simulator ground truth is only shown to admins (and only for evaluation). */
function present(tx: any, isAdmin: boolean) {
    const { simScenario, simIsFraud, ...rest } = tx;
    return {
        ...rest,
        signals: computeSignals(tx),
        ...(isAdmin ? { simulation: { scenario: simScenario, isFraud: simIsFraud } } : {}),
    };
}

function isAdmin(req: Request) {
    return req.user?.role === 'ADMIN';
}

function intParam(v: unknown, def: number, max: number) {
    const n = parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def;
}

// ----------------------------------------------------------------------------
// Live stream
// ----------------------------------------------------------------------------

/**
 * @swagger
 * /events:
 *   get:
 *     summary: Live stream (SSE) of new and scored transactions
 *     description: Pass the login token as ?token= (EventSource cannot send headers). Events are transaction.new and transaction.scored.
 *     tags: [Live]
 */
router.get('/events', (req: Request, res: Response) => {
    sseManager.subscribe(req, res, req.user!.userId, req.user!.role);
});

// ----------------------------------------------------------------------------
// Transactions
// ----------------------------------------------------------------------------

/**
 * @swagger
 * /transactions:
 *   get:
 *     summary: List transactions (newest first) with filters
 *     tags: [Transactions]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, maximum: 100 } }
 *       - { in: query, name: range, schema: { type: string, enum: [1h, 24h, 7d, 30d, all] } }
 *       - { in: query, name: customerId, schema: { type: string } }
 *       - { in: query, name: channel, schema: { type: string, enum: [POS, Mobile, Web] } }
 *       - { in: query, name: category, schema: { type: string } }
 *       - { in: query, name: flag, schema: { type: string, enum: [FLAGGED, UNFLAGGED, LOW, MEDIUM, HIGH, CRITICAL] } }
 *       - { in: query, name: label, schema: { type: string, enum: [FRAUD, GENUINE, UNLABELED] } }
 *       - { in: query, name: search, schema: { type: string }, description: txId, customer id or merchant name }
 */
router.get('/transactions', async (req: Request, res: Response) => {
    try {
        const page = intParam(req.query.page, 1, 100_000);
        const limit = intParam(req.query.limit, 25, 100);
        const where: Prisma.TransactionWhereInput = {};

        const since = req.query.range ? rangeStart(req.query.range) : null;
        if (since) where.timestamp = { gte: since };
        if (req.query.customerId) where.customerId = String(req.query.customerId);
        if (req.query.channel) where.channel = String(req.query.channel);
        if (req.query.category) where.category = String(req.query.category);

        const flag = String(req.query.flag ?? '');
        if (flag === 'FLAGGED') where.anomalySeverity = { not: null };
        else if (flag === 'UNFLAGGED') where.anomalySeverity = null;
        else if (SEVERITIES.includes(flag)) where.anomalySeverity = flag as any;

        const label = String(req.query.label ?? '');
        if (label === 'FRAUD' || label === 'GENUINE') where.analystLabel = label;
        else if (label === 'UNLABELED') where.analystLabel = null;

        const search = String(req.query.search ?? '').trim();
        if (search) {
            where.OR = [
                { txId: { contains: search, mode: 'insensitive' } },
                { customerId: { contains: search, mode: 'insensitive' } },
                { merchant: { name: { contains: search, mode: 'insensitive' } } },
            ];
        }

        const [rows, total] = await Promise.all([
            prisma.transaction.findMany({
                where,
                orderBy: { timestamp: 'desc' },
                skip: (page - 1) * limit,
                take: limit,
                include: { merchant: { select: { name: true } } },
            }),
            prisma.transaction.count({ where }),
        ]);

        // The list never shows simulator ground truth
        res.json({
            data: rows.map(r => present(r, false)),
            total,
            page,
            pages: Math.max(1, Math.ceil(total / limit)),
        });
    } catch (error) {
        console.error('Error listing transactions:', error);
        res.status(500).json({ error: 'Failed to list transactions' });
    }
});

/**
 * @swagger
 * /transactions/{id}:
 *   get:
 *     summary: Full transaction detail (features, signals, anomaly result, customer context)
 *     tags: [Transactions]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string }, description: internal id or txId }
 */
router.get('/transactions/:id', async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const tx = await prisma.transaction.findFirst({
            where: { OR: [{ id }, { txId: id }] },
            include: {
                merchant: true,
                customer: true,
                labeledBy: { select: { id: true, name: true, email: true } },
            },
        });
        if (!tx) return res.status(404).json({ error: 'Transaction not found' });

        const recent = await prisma.transaction.findMany({
            where: { customerId: tx.customerId, id: { not: tx.id } },
            orderBy: { timestamp: 'desc' },
            take: 10,
            include: { merchant: { select: { name: true } } },
        });

        res.json({
            ...present(tx, isAdmin(req)),
            recentTransactions: recent.map(r => present(r, false)),
        });
    } catch (error) {
        console.error('Error fetching transaction:', error);
        res.status(500).json({ error: 'Failed to fetch transaction' });
    }
});

/**
 * @swagger
 * /transactions/{id}/label:
 *   patch:
 *     summary: Analyst feedback - mark a transaction as FRAUD or GENUINE (null clears it)
 *     tags: [Transactions]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               label: { type: string, enum: [FRAUD, GENUINE], nullable: true }
 *               note: { type: string }
 */
router.patch('/transactions/:id/label', async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { label, note } = req.body ?? {};
        if (label !== null && label !== 'FRAUD' && label !== 'GENUINE') {
            return res.status(400).json({ error: 'label must be FRAUD, GENUINE or null' });
        }

        const tx = await prisma.transaction.findFirst({ where: { OR: [{ id }, { txId: id }] }, select: { id: true } });
        if (!tx) return res.status(404).json({ error: 'Transaction not found' });

        const updated = await prisma.transaction.update({
            where: { id: tx.id },
            data: {
                analystLabel: label,
                labelNote: label ? (typeof note === 'string' ? note.slice(0, 1000) : null) : null,
                labeledById: label ? req.user!.userId : null,
                labeledAt: label ? new Date() : null,
            },
            include: {
                merchant: true,
                customer: true,
                labeledBy: { select: { id: true, name: true, email: true } },
            },
        });

        await prisma.auditLog.create({
            data: {
                userId: req.user!.userId,
                action: 'TRANSACTION_LABELED',
                details: { transactionId: updated.id, txId: updated.txId, label, note: note ?? null },
            },
        });

        sseManager.broadcast('transaction.labeled', { txId: updated.txId, analystLabel: updated.analystLabel });
        res.json(present(updated, isAdmin(req)));
    } catch (error) {
        console.error('Error labelling transaction:', error);
        res.status(500).json({ error: 'Failed to label transaction' });
    }
});

// ----------------------------------------------------------------------------
// Customers
// ----------------------------------------------------------------------------

/**
 * @swagger
 * /customers:
 *   get:
 *     summary: Bank customers with activity statistics
 *     tags: [Customers]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: sort, schema: { type: string, enum: [id, transactions, flagged, volume, recent] } }
 */
router.get('/customers', async (req: Request, res: Response) => {
    try {
        const page = intParam(req.query.page, 1, 100_000);
        const limit = intParam(req.query.limit, 25, 100);
        const search = String(req.query.search ?? '').trim().toLowerCase();
        const sort = String(req.query.sort ?? 'flagged');

        const [customers, stats, frauds] = await Promise.all([
            prisma.customer.findMany({ orderBy: { id: 'asc' } }),
            prisma.transaction.groupBy({
                by: ['customerId'],
                _count: { _all: true, anomalySeverity: true },
                _sum: { amount: true },
                _max: { timestamp: true },
            }),
            prisma.transaction.groupBy({
                by: ['customerId'],
                where: { analystLabel: 'FRAUD' },
                _count: { _all: true },
            }),
        ]);

        const statMap = new Map(stats.map(s => [s.customerId, s]));
        const fraudMap = new Map(frauds.map(f => [f.customerId, f._count._all]));

        let rows = customers.map(c => {
            const s = statMap.get(c.id);
            return {
                id: c.id,
                name: c.name,
                homeX: c.homeX,
                homeY: c.homeY,
                avgAmount: c.avgAmount,
                knownDevices: c.knownDevices.length,
                transactions: s?._count._all ?? 0,
                flagged: s?._count.anomalySeverity ?? 0,
                confirmedFraud: fraudMap.get(c.id) ?? 0,
                volume: Math.round((s?._sum.amount ?? 0) * 100) / 100,
                lastTransactionAt: s?._max.timestamp ?? null,
            };
        });

        if (search) rows = rows.filter(r => r.id.toLowerCase().includes(search) || r.name.toLowerCase().includes(search));

        const sorters: Record<string, (a: any, b: any) => number> = {
            id: (a, b) => a.id.localeCompare(b.id),
            transactions: (a, b) => b.transactions - a.transactions,
            flagged: (a, b) => b.flagged - a.flagged || b.transactions - a.transactions,
            volume: (a, b) => b.volume - a.volume,
            recent: (a, b) => (b.lastTransactionAt?.getTime() ?? 0) - (a.lastTransactionAt?.getTime() ?? 0),
        };
        rows.sort(sorters[sort] ?? sorters.flagged);

        res.json({
            data: rows.slice((page - 1) * limit, page * limit),
            total: rows.length,
            page,
            pages: Math.max(1, Math.ceil(rows.length / limit)),
        });
    } catch (error) {
        console.error('Error listing customers:', error);
        res.status(500).json({ error: 'Failed to list customers' });
    }
});

/**
 * @swagger
 * /customers/{id}:
 *   get:
 *     summary: Customer profile, usual merchants, devices and recent transactions
 *     tags: [Customers]
 */
router.get('/customers/:id', async (req: Request, res: Response) => {
    try {
        const customer = await prisma.customer.findUnique({ where: { id: req.params.id } });
        if (!customer) return res.status(404).json({ error: 'Customer not found' });

        const [usualMerchants, recent, agg, devicesUsed] = await Promise.all([
            prisma.merchant.findMany({ where: { id: { in: customer.usualMerchants } } }),
            prisma.transaction.findMany({
                where: { customerId: customer.id },
                orderBy: { timestamp: 'desc' },
                take: 25,
                include: { merchant: { select: { name: true } } },
            }),
            prisma.transaction.aggregate({
                where: { customerId: customer.id },
                _count: { _all: true, anomalySeverity: true, analystLabel: true },
                _sum: { amount: true },
            }),
            prisma.transaction.groupBy({
                by: ['deviceId'],
                where: { customerId: customer.id },
                _count: { _all: true },
            }),
        ]);

        res.json({
            ...customer,
            usualMerchants: customer.usualMerchants
                .map(id => usualMerchants.find(m => m.id === id))
                .filter(Boolean),
            stats: {
                transactions: agg._count._all,
                flagged: agg._count.anomalySeverity,
                labeled: agg._count.analystLabel,
                volume: Math.round((agg._sum.amount ?? 0) * 100) / 100,
            },
            devicesUsed: devicesUsed.map(d => ({
                deviceId: d.deviceId,
                transactions: d._count._all,
                known: customer.knownDevices.includes(d.deviceId),
            })),
            recentTransactions: recent.map(r => present(r, false)),
        });
    } catch (error) {
        console.error('Error fetching customer:', error);
        res.status(500).json({ error: 'Failed to fetch customer' });
    }
});

// ----------------------------------------------------------------------------
// Dashboard statistics
// ----------------------------------------------------------------------------

/**
 * @swagger
 * /stats/overview:
 *   get:
 *     summary: KPI totals for the dashboard
 *     tags: [Stats]
 *     parameters:
 *       - { in: query, name: range, schema: { type: string, enum: [1h, 24h, 7d, 30d, all] } }
 */
router.get('/stats/overview', async (req: Request, res: Response) => {
    try {
        const since = rangeStart(req.query.range);
        const where: Prisma.TransactionWhereInput = since ? { timestamp: { gte: since } } : {};

        const [agg, bySeverity, byLabel, customers] = await Promise.all([
            prisma.transaction.aggregate({
                where,
                _count: { _all: true, anomalySeverity: true },
                _sum: { amount: true },
                _avg: { amount: true },
            }),
            prisma.transaction.groupBy({ by: ['anomalySeverity'], where: { ...where, anomalySeverity: { not: null } }, _count: { _all: true } }),
            prisma.transaction.groupBy({ by: ['analystLabel'], where: { ...where, analystLabel: { not: null } }, _count: { _all: true } }),
            prisma.transaction.groupBy({ by: ['customerId'], where }),
        ]);

        const total = agg._count._all;
        const flagged = agg._count.anomalySeverity;
        const severity = Object.fromEntries(SEVERITIES.map(s => [s, 0]));
        bySeverity.forEach(s => { if (s.anomalySeverity) severity[s.anomalySeverity] = s._count._all; });
        const labels = { FRAUD: 0, GENUINE: 0 };
        byLabel.forEach(l => { if (l.analystLabel) labels[l.analystLabel] = l._count._all; });

        res.json({
            range: String(req.query.range ?? '24h'),
            transactions: total,
            volume: Math.round((agg._sum.amount ?? 0) * 100) / 100,
            avgAmount: Math.round((agg._avg.amount ?? 0) * 100) / 100,
            flagged,
            flagRate: total ? Math.round((flagged / total) * 10000) / 100 : 0,
            severity,
            labels,
            activeCustomers: customers.length,
        });
    } catch (error) {
        console.error('Error computing overview:', error);
        res.status(500).json({ error: 'Failed to compute overview' });
    }
});

/**
 * @swagger
 * /stats/timeseries:
 *   get:
 *     summary: Transactions, flagged and volume per time bucket
 *     tags: [Stats]
 *     parameters:
 *       - { in: query, name: range, schema: { type: string, enum: [1h, 24h, 7d, 30d] } }
 */
router.get('/stats/timeseries', async (req: Request, res: Response) => {
    try {
        const range = ['1h', '24h', '7d', '30d'].includes(String(req.query.range)) ? String(req.query.range) : '24h';
        const unit = range === '1h' ? 'minute' : range === '24h' ? 'hour' : 'day'; // whitelisted, safe to inline
        const since = rangeStart(range)!;

        const rows = await prisma.$queryRawUnsafe<{ bucket: Date; transactions: number; flagged: number; volume: number }[]>(
            `
            WITH buckets AS (
                SELECT generate_series(
                    date_trunc('${unit}', $1::timestamp),
                    date_trunc('${unit}', (NOW() AT TIME ZONE 'UTC')),
                    '1 ${unit}'::interval
                ) AS bucket
            )
            SELECT b.bucket,
                   COUNT(t.id)::int                    AS transactions,
                   COUNT(t."anomalySeverity")::int     AS flagged,
                   COALESCE(SUM(t.amount), 0)::float   AS volume
            FROM buckets b
            LEFT JOIN transactions t
                   ON date_trunc('${unit}', t."timestamp") = b.bucket
            GROUP BY b.bucket
            ORDER BY b.bucket
            `,
            since.toISOString(),
        );

        res.json({
            range,
            unit,
            points: rows.map(r => ({
                time: new Date(`${r.bucket.toISOString().slice(0, 19)}Z`).toISOString(),
                transactions: r.transactions,
                flagged: r.flagged,
                volume: Math.round(r.volume * 100) / 100,
            })),
        });
    } catch (error) {
        console.error('Error computing timeseries:', error);
        res.status(500).json({ error: 'Failed to compute timeseries' });
    }
});

/**
 * @swagger
 * /stats/breakdown:
 *   get:
 *     summary: Transactions and flagged counts by channel and by merchant category
 *     tags: [Stats]
 */
router.get('/stats/breakdown', async (req: Request, res: Response) => {
    try {
        const since = rangeStart(req.query.range);
        const where: Prisma.TransactionWhereInput = since ? { timestamp: { gte: since } } : {};

        const [byChannel, byCategory] = await Promise.all([
            prisma.transaction.groupBy({ by: ['channel'], where, _count: { _all: true, anomalySeverity: true }, _sum: { amount: true } }),
            prisma.transaction.groupBy({ by: ['category'], where, _count: { _all: true, anomalySeverity: true }, _sum: { amount: true } }),
        ]);

        const shape = (key: string, r: any) => ({
            name: r[key],
            transactions: r._count._all,
            flagged: r._count.anomalySeverity,
            volume: Math.round((r._sum.amount ?? 0) * 100) / 100,
        });

        res.json({
            byChannel: byChannel.map(r => shape('channel', r)).sort((a, b) => b.transactions - a.transactions),
            byCategory: byCategory.map(r => shape('category', r)).sort((a, b) => b.transactions - a.transactions),
        });
    } catch (error) {
        console.error('Error computing breakdown:', error);
        res.status(500).json({ error: 'Failed to compute breakdown' });
    }
});

// ----------------------------------------------------------------------------
// Evaluation (admin): detection quality against simulator ground truth
// ----------------------------------------------------------------------------

/**
 * @swagger
 * /evaluation:
 *   get:
 *     summary: Confusion matrix, precision, recall and per-scenario recall of the anomaly flag vs simulator ground truth (admin)
 *     tags: [Evaluation]
 */
router.get('/evaluation', requireAdmin, async (req: Request, res: Response) => {
    try {
        const since = rangeStart(req.query.range ?? 'all');
        const base: Prisma.TransactionWhereInput = since ? { timestamp: { gte: since } } : {};
        const flagged = { anomalySeverity: { not: null } } as const;

        const [tp, fp, fn, tn, byScenario, labelTp, labelFp, labelFn, labelTn] = await Promise.all([
            prisma.transaction.count({ where: { ...base, simIsFraud: true, ...flagged } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, ...flagged } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: true, anomalySeverity: null } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, anomalySeverity: null } }),
            prisma.transaction.groupBy({
                by: ['simScenario', 'simIsFraud'],
                where: base,
                _count: { _all: true, anomalySeverity: true },
            }),
            prisma.transaction.count({ where: { ...base, simIsFraud: true, analystLabel: 'FRAUD' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, analystLabel: 'FRAUD' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: true, analystLabel: 'GENUINE' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, analystLabel: 'GENUINE' } }),
        ]);

        const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 10000) / 10000 : null);
        const precision = ratio(tp, tp + fp);
        const recall = ratio(tp, tp + fn);
        const f1 = precision !== null && recall !== null && precision + recall > 0
            ? Math.round(((2 * precision * recall) / (precision + recall)) * 10000) / 10000
            : null;

        res.json({
            model: 'Isolation Forest (current ML service)',
            prediction: 'the ML service published an anomaly for the transaction',
            total: tp + fp + fn + tn,
            confusionMatrix: { tp, fp, fn, tn },
            metrics: {
                precision,
                recall,
                f1,
                falsePositiveRate: ratio(fp, fp + tn),
                accuracy: ratio(tp + tn, tp + fp + fn + tn),
            },
            byScenario: byScenario
                .map(s => ({
                    scenario: s.simScenario,
                    isFraud: s.simIsFraud,
                    transactions: s._count._all,
                    flagged: s._count.anomalySeverity,
                    flagRate: ratio(s._count.anomalySeverity, s._count._all),
                }))
                .sort((a, b) => a.scenario.localeCompare(b.scenario)),
            analystLabels: { tp: labelTp, fp: labelFp, fn: labelFn, tn: labelTn },
        });
    } catch (error) {
        console.error('Error computing evaluation:', error);
        res.status(500).json({ error: 'Failed to compute evaluation' });
    }
});

export default router;
