import { Router, Request, Response } from 'express';
import { prisma, Prisma } from '@sentinelpay/database';
import { sseManager } from '../services/sse.service';
import { computeSignals } from '../services/signals';
import { requireAdmin } from '../middleware/auth.middleware';
import { applyAnalystLabel, applyCustomerReply, DecisionState } from '../services/policy';
import { DECISION_SELECT, DecisionTx, announceDecision, loadDecisionTx, reasonsOf, requestInvestigation } from '../services/decisions';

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
const DECISIONS = ['APPROVED', 'FLAGGED', 'VERIFIED', 'BLOCKED'];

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
 *       - { in: query, name: risk, schema: { type: string, enum: [ELEVATED, LOW, MEDIUM, HIGH] }, description: XGBoost risk level (ELEVATED = MEDIUM or HIGH) }
 *       - { in: query, name: label, schema: { type: string, enum: [FRAUD, GENUINE, UNLABELED] } }
 *       - { in: query, name: decision, schema: { type: string, enum: [HELD, APPROVED, FLAGGED, VERIFIED, BLOCKED] }, description: Current decision (HELD = FLAGGED or BLOCKED) }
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

        const risk = String(req.query.risk ?? '');
        if (risk === 'ELEVATED') where.riskLevel = { in: ['MEDIUM', 'HIGH'] };
        else if (['LOW', 'MEDIUM', 'HIGH'].includes(risk)) where.riskLevel = risk;

        const label = String(req.query.label ?? '');
        if (label === 'FRAUD' || label === 'GENUINE') where.analystLabel = label;
        else if (label === 'UNLABELED') where.analystLabel = null;

        const decision = String(req.query.decision ?? '');
        if (decision === 'HELD') where.decision = { in: ['FLAGGED', 'BLOCKED'] };
        else if (DECISIONS.includes(decision)) where.decision = decision as DecisionState;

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
                customerAlerts: { orderBy: { createdAt: 'asc' } },
                investigationResult: true,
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
 *     description: The label is training data for the next model version. It also changes the decision - GENUINE releases a held payment as VERIFIED (unless the customer said it was not theirs), FRAUD blocks it.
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

        const found = await prisma.transaction.findFirst({ where: { OR: [{ id }, { txId: id }] }, select: { id: true } });
        if (!found) return res.status(404).json({ error: 'Transaction not found' });
        const tx = (await loadDecisionTx({ id: found.id }))!;
        const lastReply = await prisma.customerAlert.findFirst({
            where: { transactionId: tx.id, reply: { not: null } },
            orderBy: { repliedAt: 'desc' },
            select: { reply: true },
        });
        const change = applyAnalystLabel(
            { decision: tx.decision as DecisionState | null, decisionSource: tx.decisionSource, customerReply: lastReply?.reply ?? null },
            label,
        );

        const now = new Date();
        const updated = await prisma.transaction.update({
            where: { id: tx.id },
            data: {
                analystLabel: label,
                labelNote: label ? (typeof note === 'string' ? note.slice(0, 1000) : null) : null,
                labeledById: label ? req.user!.userId : null,
                labeledAt: label ? now : null,
                ...(change && {
                    decision: change.decision,
                    decisionSource: 'ANALYST',
                    decisionReasons: [...reasonsOf(tx), change.reason] as unknown as Prisma.InputJsonValue,
                    decidedAt: now,
                    flaggedAt: tx.flaggedAt ?? (change.decision === 'BLOCKED' ? now : null),
                }),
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
                details: {
                    transactionId: updated.id, txId: updated.txId, label, note: note ?? null,
                    ...(change && { from: tx.decision, to: change.decision }),
                },
            },
        });

        sseManager.broadcast('transaction.labeled', { txId: updated.txId, analystLabel: updated.analystLabel });
        if (change) {
            const decided = await loadDecisionTx({ id: tx.id });
            if (decided) await announceDecision(decided, 'ANALYST');
        }
        res.json(present(updated, isAdmin(req)));
    } catch (error) {
        console.error('Error labelling transaction:', error);
        res.status(500).json({ error: 'Failed to label transaction' });
    }
});

/**
 * @swagger
 * /transactions/{id}/customer-reply:
 *   post:
 *     summary: Record the customer's reply to a "Was this you?" alert (YES releases the payment, NO blocks it)
 *     description: Staff record a reply taken by phone or SMS. Only for payments that were flagged or blocked.
 *     tags: [Transactions]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reply: { type: string, enum: [YES, NO] }
 */
router.post('/transactions/:id/customer-reply', async (req: Request, res: Response) => {
    try {
        const reply = req.body?.reply;
        if (reply !== 'YES' && reply !== 'NO') return res.status(400).json({ error: 'reply must be YES or NO' });

        const { id } = req.params;
        const found = await prisma.transaction.findFirst({ where: { OR: [{ id }, { txId: id }] }, select: { id: true } });
        if (!found) return res.status(404).json({ error: 'Transaction not found' });
        const tx = (await loadDecisionTx({ id: found.id }))!;

        const next = applyCustomerReply({ decision: tx.decision as DecisionState | null, decisionSource: tx.decisionSource }, reply);
        if (!next) {
            const error = tx.decisionSource === 'ANALYST' && tx.decision === 'BLOCKED'
                ? 'An analyst confirmed this payment as fraud; a YES reply cannot release it'
                : 'Only a flagged or blocked payment can be confirmed by the customer';
            return res.status(409).json({ error });
        }

        const now = new Date();
        const reason = reply === 'YES'
            ? { code: 'CUSTOMER_CONFIRMED', text: 'Customer confirmed the payment (replied YES)' }
            : { code: 'CUSTOMER_DENIED', text: 'Customer said the payment was not theirs (replied NO)' };

        const [updated] = await prisma.$transaction([
            prisma.transaction.update({
                where: { id: tx.id },
                data: {
                    decision: next,
                    decisionSource: 'CUSTOMER',
                    decisionReasons: [...reasonsOf(tx), reason] as unknown as Prisma.InputJsonValue,
                    decidedAt: now,
                },
                select: DECISION_SELECT,
            }),
            prisma.customerAlert.updateMany({
                where: { transactionId: tx.id },
                data: { reply, repliedAt: now, recordedById: req.user!.userId },
            }),
            prisma.auditLog.create({
                data: {
                    userId: req.user!.userId,
                    action: 'CUSTOMER_REPLY_RECORDED',
                    details: { transactionId: tx.id, txId: tx.txId, reply, from: tx.decision, to: next },
                },
            }),
        ]);

        await announceDecision(updated as DecisionTx, 'CUSTOMER');
        res.json({ txId: tx.txId, decision: next, reply });
    } catch (error) {
        console.error('Error recording customer reply:', error);
        res.status(500).json({ error: 'Failed to record the reply' });
    }
});

/**
 * @swagger
 * /transactions/{id}/investigate:
 *   post:
 *     summary: Ask the investigation agent to (re)investigate a payment
 *     description: The agent runs asynchronously; its result arrives on the transaction (SSE "transaction.investigated").
 *     tags: [Transactions]
 */
router.post('/transactions/:id/investigate', async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const found = await prisma.transaction.findFirst({ where: { OR: [{ id }, { txId: id }] }, select: { id: true } });
        if (!found) return res.status(404).json({ error: 'Transaction not found' });
        const tx = (await loadDecisionTx({ id: found.id }))!;
        if (!tx.decision) return res.status(409).json({ error: 'The payment has not been scored yet' });

        await requestInvestigation(tx, 'MANUAL');
        await prisma.auditLog.create({
            data: { userId: req.user!.userId, action: 'INVESTIGATION_REQUESTED', details: { transactionId: tx.id, txId: tx.txId } },
        });
        res.status(202).json({ txId: tx.txId, status: 'queued' });
    } catch (error) {
        console.error('Error requesting investigation:', error);
        res.status(500).json({ error: 'Failed to request an investigation' });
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
                _count: { _all: true, flaggedAt: true },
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
                flagged: s?._count.flaggedAt ?? 0,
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
                _count: { _all: true, flaggedAt: true, analystLabel: true },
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
                flagged: agg._count.flaggedAt,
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

        const [agg, bySeverity, byLabel, byDecision, customers] = await Promise.all([
            prisma.transaction.aggregate({
                where,
                _count: { _all: true, flaggedAt: true },
                _sum: { amount: true },
                _avg: { amount: true },
            }),
            prisma.transaction.groupBy({ by: ['anomalySeverity'], where: { ...where, anomalySeverity: { not: null } }, _count: { _all: true } }),
            prisma.transaction.groupBy({ by: ['analystLabel'], where: { ...where, analystLabel: { not: null } }, _count: { _all: true } }),
            prisma.transaction.groupBy({ by: ['decision'], where: { ...where, decision: { not: null } }, _count: { _all: true } }),
            prisma.transaction.groupBy({ by: ['customerId'], where }),
        ]);

        const total = agg._count._all;
        const flagged = agg._count.flaggedAt;
        const severity = Object.fromEntries(SEVERITIES.map(s => [s, 0]));
        bySeverity.forEach(s => { if (s.anomalySeverity) severity[s.anomalySeverity] = s._count._all; });
        const labels = { FRAUD: 0, GENUINE: 0 };
        byLabel.forEach(l => { if (l.analystLabel) labels[l.analystLabel] = l._count._all; });
        const decisions = Object.fromEntries(DECISIONS.map(d => [d, 0]));
        byDecision.forEach(d => { if (d.decision) decisions[d.decision] = d._count._all; });

        res.json({
            range: String(req.query.range ?? '24h'),
            transactions: total,
            volume: Math.round((agg._sum.amount ?? 0) * 100) / 100,
            avgAmount: Math.round((agg._avg.amount ?? 0) * 100) / 100,
            flagged,
            flagRate: total ? Math.round((flagged / total) * 10000) / 100 : 0,
            severity,
            decisions,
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
                   COUNT(t."flaggedAt")::int           AS flagged,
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
            prisma.transaction.groupBy({ by: ['channel'], where, _count: { _all: true, flaggedAt: true }, _sum: { amount: true } }),
            prisma.transaction.groupBy({ by: ['category'], where, _count: { _all: true, flaggedAt: true }, _sum: { amount: true } }),
        ]);

        const shape = (key: string, r: any) => ({
            name: r[key],
            transactions: r._count._all,
            flagged: r._count.flaggedAt,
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

/** Confusion matrix and metrics of one model's flag against simulator ground truth. */
async function evaluateFlag(base: Prisma.TransactionWhereInput, flagged: Prisma.TransactionWhereInput) {
    const notFlagged: Prisma.TransactionWhereInput = { NOT: flagged };
    const [tp, fp, fn, tn] = await Promise.all([
        prisma.transaction.count({ where: { AND: [base, flagged, { simIsFraud: true }] } }),
        prisma.transaction.count({ where: { AND: [base, flagged, { simIsFraud: false }] } }),
        prisma.transaction.count({ where: { AND: [base, notFlagged, { simIsFraud: true }] } }),
        prisma.transaction.count({ where: { AND: [base, notFlagged, { simIsFraud: false }] } }),
    ]);
    const precision = ratio(tp, tp + fp);
    const recall = ratio(tp, tp + fn);
    const f1 = precision !== null && recall !== null && precision + recall > 0
        ? Math.round(((2 * precision * recall) / (precision + recall)) * 10000) / 10000
        : null;
    return {
        confusionMatrix: { tp, fp, fn, tn },
        metrics: {
            precision,
            recall,
            f1,
            falsePositiveRate: ratio(fp, fp + tn),
            accuracy: ratio(tp + tn, tp + fp + fn + tn),
        },
    };
}

function ratio(a: number, b: number) {
    return b ? Math.round((a / b) * 10000) / 10000 : null;
}

/**
 * @swagger
 * /evaluation:
 *   get:
 *     summary: Model and routing flags vs simulator ground truth (admin) - confusion matrices, metrics, per-scenario flag rates
 *     description: Only transactions that were scored by both models and routed are counted. Isolation Forest flags MEDIUM / HIGH anomalies; XGBoost flags MEDIUM / HIGH risk; risk routing flags what it held (FLAGGED or BLOCKED), which adds the deterministic rules.
 *     tags: [Evaluation]
 */
router.get('/evaluation', requireAdmin, async (req: Request, res: Response) => {
    try {
        const since = rangeStart(req.query.range ?? 'all');
        // Only transactions the ML service has scored with both models and that were routed
        const base: Prisma.TransactionWhereInput = {
            ...(since ? { timestamp: { gte: since } } : {}),
            riskLevel: { not: null },
            routing: { not: null },
        };
        const forestFlag: Prisma.TransactionWhereInput = { anomalySeverity: { not: null } };
        const xgbFlag: Prisma.TransactionWhereInput = { riskLevel: { in: ['MEDIUM', 'HIGH'] } };
        const routingFlag: Prisma.TransactionWhereInput = { routing: { in: ['FLAGGED', 'BLOCKED'] } };

        const [forest, xgboost, routing, byScenario, xgbByScenario, routingByScenario, labelTp, labelFp, labelFn, labelTn] = await Promise.all([
            evaluateFlag(base, forestFlag),
            evaluateFlag(base, xgbFlag),
            evaluateFlag(base, routingFlag),
            prisma.transaction.groupBy({
                by: ['simScenario', 'simIsFraud'],
                where: base,
                _count: { _all: true, anomalySeverity: true },
            }),
            prisma.transaction.groupBy({
                by: ['simScenario', 'simIsFraud'],
                where: { AND: [base, xgbFlag] },
                _count: { _all: true },
            }),
            prisma.transaction.groupBy({
                by: ['simScenario', 'simIsFraud'],
                where: { AND: [base, routingFlag] },
                _count: { _all: true },
            }),
            prisma.transaction.count({ where: { ...base, simIsFraud: true, analystLabel: 'FRAUD' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, analystLabel: 'FRAUD' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: true, analystLabel: 'GENUINE' } }),
            prisma.transaction.count({ where: { ...base, simIsFraud: false, analystLabel: 'GENUINE' } }),
        ]);

        const xgbFlagged = new Map(xgbByScenario.map(s => [`${s.simScenario}|${s.simIsFraud}`, s._count._all]));
        const routingFlagged = new Map(routingByScenario.map(s => [`${s.simScenario}|${s.simIsFraud}`, s._count._all]));
        const cm = forest.confusionMatrix;
        res.json({
            total: cm.tp + cm.fp + cm.fn + cm.tn,
            models: [
                {
                    key: 'isolation_forest',
                    name: 'Isolation Forest',
                    prediction: 'the Isolation Forest rated the payment MEDIUM or HIGH',
                    ...forest,
                },
                {
                    key: 'xgboost',
                    name: 'Isolation Forest + XGBoost',
                    prediction: 'XGBoost rated the payment MEDIUM or HIGH risk',
                    ...xgboost,
                },
                {
                    key: 'routing',
                    name: 'Risk routing (XGBoost + rules)',
                    prediction: 'routing held the payment (FLAGGED or BLOCKED)',
                    ...routing,
                },
            ],
            byScenario: byScenario
                .map(s => {
                    const key = `${s.simScenario}|${s.simIsFraud}`;
                    const xf = xgbFlagged.get(key) ?? 0;
                    const rf = routingFlagged.get(key) ?? 0;
                    return {
                        scenario: s.simScenario,
                        isFraud: s.simIsFraud,
                        transactions: s._count._all,
                        forestFlagged: s._count.anomalySeverity,
                        forestRate: ratio(s._count.anomalySeverity, s._count._all),
                        xgboostFlagged: xf,
                        xgboostRate: ratio(xf, s._count._all),
                        routingFlagged: rf,
                        routingRate: ratio(rf, s._count._all),
                    };
                })
                .sort((a, b) => a.scenario.localeCompare(b.scenario)),
            analystLabels: { tp: labelTp, fp: labelFp, fn: labelFn, tn: labelTn },
        });
    } catch (error) {
        console.error('Error computing evaluation:', error);
        res.status(500).json({ error: 'Failed to compute evaluation' });
    }
});

export default router;
