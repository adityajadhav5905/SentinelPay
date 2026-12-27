import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { useAuth } from '../contexts/AuthContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { Badge, DecisionBadge, LabelBadge, RiskBadge, SeverityBadge, SignalChips } from '../components/common/Badges';
import { dateTime, inr, probability } from '../lib/format';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Top TreeSHAP reasons from XGBoost: what pushed this payment's fraud probability up. */
function ShapReasons({ reasons }) {
    if (!reasons?.length) {
        return <p className="mt-2 text-sm text-muted-foreground">Nothing pushed the fraud probability up.</p>;
    }
    const max = Math.max(...reasons.map((r) => r.shap));
    return (
        <ul className="mt-3 space-y-2">
            {reasons.map((r) => (
                <li key={r.feature} className="text-sm">
                    <div className="flex items-baseline justify-between gap-3">
                        <span>{r.text}</span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">+{r.shap.toFixed(2)}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-sm bg-muted">
                        <div className="h-1.5 rounded-sm bg-red-600/70" style={{ width: `${Math.max(4, (r.shap / max) * 100)}%` }} />
                    </div>
                </li>
            ))}
        </ul>
    );
}

const SOURCE_LABEL = {
    ROUTING: 'risk routing',
    POLICY: 'policy validation of the agent recommendation',
    CUSTOMER: "the customer's reply",
    ANALYST: "an analyst's label",
};
const ALERT_STATUS = {
    SENT: 'Sent by SMS',
    LOGGED: 'Not sent: no SMS provider configured',
    NO_CONTACT: 'Not sent: no phone number on file. Call the customer and record the reply below.',
};
const TRIGGER_LABEL = {
    RISK: 'it was flagged or blocked',
    AUDIT: 'it was picked for the random low-risk audit',
    MANUAL: 'a staff member asked for it',
};
const ACTION_TONE = { BLOCK: 'red', VERIFY: 'amber', APPROVE: 'green' };
const ACTION_LABEL = { BLOCK: 'Block', VERIFY: 'Verify with customer', APPROVE: 'Approve' };
const ASSESS_TONE = { HIGH: 'red', MEDIUM: 'amber', LOW: 'green' };

/** Risk routing result, the reasons behind it, and the customer's "Was this you?" alert. */
function DecisionCard({ tx, onReply, replying }) {
    const held = tx.decision === 'FLAGGED' || tx.decision === 'BLOCKED';
    // An analyst confirmed it as fraud: only a NO can still be recorded (policy in analytics)
    const analystBlocked = tx.decision === 'BLOCKED' && tx.decisionSource === 'ANALYST';
    return (
        <div className="card p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">Decision</h2>
                <DecisionBadge decision={tx.decision} />
            </div>
            {!tx.decision ? (
                <p className="text-sm text-muted-foreground">Not routed yet. Routing runs as soon as the models have scored the payment.</p>
            ) : (
                <>
                    <p className="text-sm text-muted-foreground">
                        Set by {SOURCE_LABEL[tx.decisionSource] ?? tx.decisionSource} on {dateTime(tx.decidedAt)}
                        {tx.routing && tx.routing !== tx.decision && <> (routing first decided <DecisionBadge decision={tx.routing} />)</>}.
                    </p>
                    <ul className="mt-3 space-y-1.5 text-sm">
                        {(tx.decisionReasons ?? []).map((r, i) => (
                            <li key={`${r.code}-${i}`} className="flex gap-2">
                                <span className="mt-0.5 shrink-0 font-mono text-xs text-muted-foreground">{r.code}</span>
                                <span>{r.text}</span>
                            </li>
                        ))}
                    </ul>
                </>
            )}

            {tx.customerAlerts?.length > 0 && (
                <div className="mt-4 space-y-3 border-t border-border pt-4">
                    <div className="text-xs font-medium text-muted-foreground">Customer alert</div>
                    {tx.customerAlerts.map((a) => (
                        <div key={a.id} className="rounded-md border border-border p-3 text-sm">
                            <p>{a.message}</p>
                            <p className="mt-2 text-xs text-muted-foreground">
                                {dateTime(a.createdAt)} · {ALERT_STATUS[a.status] ?? a.status}
                                {a.reply && <> · Customer replied <span className="font-semibold text-foreground">{a.reply}</span> on {dateTime(a.repliedAt)}</>}
                            </p>
                        </div>
                    ))}
                </div>
            )}

            {held && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                    <span className="text-sm text-muted-foreground">Customer's reply:</span>
                    {!analystBlocked && (
                        <button type="button" disabled={replying} onClick={() => onReply('YES')} className="btn btn-secondary btn-sm">
                            <Check className="h-4 w-4" /> Yes, it was me (release)
                        </button>
                    )}
                    <button type="button" disabled={replying} onClick={() => onReply('NO')} className="btn btn-danger btn-sm">
                        <X className="h-4 w-4" /> No, it was not me (block)
                    </button>
                </div>
            )}
        </div>
    );
}

/** Result of the investigation agent (LangGraph + RAG). */
function InvestigationCard({ tx, onInvestigate, requesting }) {
    const inv = tx.investigationResult;
    const fallback = inv?.model === 'rules-fallback';
    return (
        <div className="card p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">Investigation</h2>
                {tx.decision && (
                    <button type="button" disabled={requesting} onClick={onInvestigate} className="btn btn-secondary btn-sm">
                        <RefreshCw className="h-3.5 w-3.5" /> {inv ? 'Investigate again' : 'Investigate'}
                    </button>
                )}
            </div>

            {!inv && (
                <p className="text-sm text-muted-foreground">
                    {tx.investigation
                        ? `Queued for the investigation agent because ${TRIGGER_LABEL[tx.investigation] ?? tx.investigation}. The result appears here when it is ready.`
                        : 'Not investigated. The agent looks at flagged and blocked payments and a random 2% of approved ones.'}
                </p>
            )}

            {inv && (
                <>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-muted-foreground">Recommends</span>
                        <Badge tone={ACTION_TONE[inv.recommendedAction]}>{ACTION_LABEL[inv.recommendedAction] ?? inv.recommendedAction}</Badge>
                        <span className="text-muted-foreground">Assessed risk</span>
                        <Badge tone={ASSESS_TONE[inv.riskAssessment]}>{inv.riskAssessment.toLowerCase()}</Badge>
                        <span className="text-muted-foreground">Confidence {Math.round(inv.confidence * 100)}%</span>
                    </div>
                    <p className="mt-3 text-sm leading-relaxed">{inv.summary}</p>

                    {inv.evidence?.length > 0 && (
                        <>
                            <div className="mt-4 text-xs font-medium text-muted-foreground">Evidence</div>
                            <ul className="mt-2 space-y-1.5 text-sm">
                                {inv.evidence.map((e, i) => (
                                    <li key={i} className="flex gap-2">
                                        <span className="mt-0.5 w-36 shrink-0 font-mono text-xs text-muted-foreground">{e.tool}</span>
                                        <span>{e.finding}</span>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {inv.sources?.length > 0 && (
                        <>
                            <div className="mt-4 text-xs font-medium text-muted-foreground">Knowledge base passages used</div>
                            <ul className="mt-2 space-y-1 text-sm">
                                {inv.sources.map((src) => (
                                    <li key={src.id}>
                                        {src.title} <span className="text-xs text-muted-foreground">({src.kind})</span>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {inv.steps?.length > 0 && (
                        <details className="mt-4 text-sm">
                            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Agent steps</summary>
                            <ol className="mt-2 list-decimal space-y-1 pl-5">
                                {inv.steps.map((st, i) => (
                                    <li key={i}><span className="font-mono text-xs">{st.step}</span> {st.detail}</li>
                                ))}
                            </ol>
                        </details>
                    )}

                    <p className="mt-4 text-xs text-muted-foreground">
                        {fallback
                            ? 'Written by the rule-based fallback because no language model answered, so it cannot change the decision.'
                            : `Written by ${inv.model}.`}{' '}
                        {dateTime(inv.updatedAt)}, took {(inv.durationMs / 1000).toFixed(1)} s. The agent advises; it can make a decision stricter but never releases a held payment.
                    </p>
                </>
            )}
        </div>
    );
}

function Field({ label, value, mono = true }) {
    return (
        <div className="flex items-center justify-between gap-4 border-b border-border py-2 text-sm last:border-0">
            <span className="text-muted-foreground">{label}</span>
            <span className={mono ? 'font-mono' : ''}>{value}</span>
        </div>
    );
}

const yesNo = (b) => (b ? 'Yes' : 'No');

/** Customer home, merchant and the line between them on the dataset's 0-100 map. */
function MiniMap({ tx }) {
    const sx = (x) => 10 + x * 2.8;
    const sy = (y) => 290 - y * 2.8;
    return (
        <svg viewBox="0 0 300 300" className="h-64 w-full rounded-md border border-border bg-muted/40" role="img" aria-label="Customer home and merchant on the dataset map">
            {[0, 25, 50, 75, 100].map((g) => (
                <g key={g} stroke="var(--border)" strokeWidth="0.5">
                    <line x1={sx(g)} y1={sy(0)} x2={sx(g)} y2={sy(100)} />
                    <line x1={sx(0)} y1={sy(g)} x2={sx(100)} y2={sy(g)} />
                </g>
            ))}
            <circle cx={sx(tx.customerX)} cy={sy(tx.customerY)} r={2.8 * 30} fill="#1f8a5b" opacity="0.08" />
            <line
                x1={sx(tx.customerX)} y1={sy(tx.customerY)} x2={sx(tx.merchantX)} y2={sy(tx.merchantY)}
                stroke={tx.isLocal ? '#1f8a5b' : '#d64545'} strokeDasharray="4 3" strokeWidth="1.5"
            />
            <circle cx={sx(tx.customerX)} cy={sy(tx.customerY)} r="6" fill="#1f8a5b" />
            <text x={sx(tx.customerX) + 9} y={sy(tx.customerY) + 4} fontSize="11" fill="var(--foreground)">Home</text>
            <circle cx={sx(tx.merchantX)} cy={sy(tx.merchantY)} r="6" fill="#3b7dd8" />
            <text x={sx(tx.merchantX) + 9} y={sy(tx.merchantY) + 4} fontSize="11" fill="var(--foreground)">Merchant</text>
        </svg>
    );
}

export default function TransactionDetail() {
    const { id } = useParams();
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const [note, setNote] = useState('');

    const { data: tx, isLoading, error } = useQuery({ queryKey: ['transaction', id], queryFn: () => analyticsApi.getTransaction(id) });

    // Decisions and agent results arrive later: refresh this payment when they do
    const onEvent = useCallback((event) => {
        if (!tx || event.data?.txId !== tx.txId) return;
        if (['transaction.scored', 'transaction.decided', 'transaction.investigated'].includes(event.type)) {
            queryClient.invalidateQueries({ queryKey: ['transaction', id] });
        }
    }, [tx, id, queryClient]);
    useLiveEvents(onEvent);

    const replyMutation = useMutation({
        mutationFn: (reply) => analyticsApi.recordCustomerReply(tx.id, reply),
        onSuccess: (result) => {
            queryClient.invalidateQueries({ queryKey: ['transaction', id] });
            queryClient.invalidateQueries({ queryKey: ['transactions'] });
            queryClient.invalidateQueries({ queryKey: ['overview'] });
            toast.success(result.decision === 'VERIFIED' ? 'Payment released: the customer confirmed it' : 'Payment blocked: the customer did not make it');
        },
        onError: (err) => toast.error(err.response?.data?.error || 'Could not record the reply'),
    });

    const investigateMutation = useMutation({
        mutationFn: () => analyticsApi.requestInvestigation(tx.id),
        onSuccess: () => toast.success('Sent to the investigation agent. The result appears here when it is ready.'),
        onError: (err) => toast.error(err.response?.data?.error || 'Could not start an investigation'),
    });

    const labelMutation = useMutation({
        mutationFn: ({ label }) => analyticsApi.labelTransaction(tx.id, label, note || undefined),
        onSuccess: (updated) => {
            const before = tx.decision;
            queryClient.setQueryData(['transaction', id], (old) => ({ ...old, ...updated }));
            queryClient.invalidateQueries({ queryKey: ['transaction', id] });
            queryClient.invalidateQueries({ queryKey: ['transactions'] });
            queryClient.invalidateQueries({ queryKey: ['overview'] });
            setNote('');
            const label = updated.analystLabel ? `Marked as ${updated.analystLabel.toLowerCase()}` : 'Label cleared';
            const moved = updated.decision !== before
                ? (updated.decision === 'VERIFIED' ? '. Payment released.' : updated.decision === 'BLOCKED' ? '. Payment blocked.' : '.')
                : '';
            toast.success(label + moved);
        },
        onError: (err) => toast.error(err.response?.data?.error || 'Could not save the label'),
    });

    if (isLoading) {
        return <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading transaction</div>;
    }
    if (error || !tx) {
        return (
            <div className="space-y-4">
                <Header title="Transaction" />
                <p className="text-muted-foreground">Transaction not found.</p>
                <Link to="/transactions" className="text-sm text-primary hover:underline">Back to transactions</Link>
            </div>
        );
    }

    const c = tx.customer;

    return (
        <div className="space-y-4">
            <Link to="/transactions" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                <ArrowLeft className="h-4 w-4" /> Transactions
            </Link>

            <Header title="Transaction" description={tx.txId} />

            {/* Summary */}
            <div className="card flex flex-wrap items-center justify-between gap-4 p-5">
                <div>
                    <div className="text-2xl font-semibold tracking-tight">{inr(tx.amount)}</div>
                    <div className="mt-1 text-sm text-muted-foreground">
                        {tx.merchant.name} · {tx.category} · {tx.channel} · {dateTime(tx.timestamp)}
                    </div>
                    <div className="mt-1 text-sm">
                        Customer{' '}
                        <Link to={`/customers/${tx.customerId}`} className="font-mono text-primary hover:underline">{tx.customerId}</Link>
                    </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                    <DecisionBadge decision={tx.decision} />
                    <RiskBadge level={tx.riskLevel} probability={tx.fraudProbability} />
                    <SeverityBadge severity={tx.anomalySeverity} score={tx.anomalyScore} />
                    <LabelBadge label={tx.analystLabel} />
                </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                {/* Left: model + signals + decision */}
                <div className="space-y-4 xl:col-span-2">
                    <DecisionCard tx={tx} onReply={(reply) => replyMutation.mutate(reply)} replying={replyMutation.isPending} />
                    <InvestigationCard tx={tx} onInvestigate={() => investigateMutation.mutate()} requesting={investigateMutation.isPending} />

                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Risk signals</h2>
                        <SignalChips signals={tx.signals} max={20} />

                        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="rounded-md border border-border p-4">
                                <div className="text-xs text-muted-foreground">Anomaly model (Isolation Forest)</div>
                                <div className="mt-2"><SeverityBadge severity={tx.anomalySeverity} score={tx.anomalyScore} /></div>
                                {tx.anomalyExplanation && <p className="mt-2 text-sm">{tx.anomalyExplanation}</p>}
                                {tx.anomalyFlags?.length > 0 && (
                                    <div className="mt-2 flex flex-wrap gap-1">
                                        {tx.anomalyFlags.map((f) => <span key={f} className="badge border-border bg-muted font-mono text-muted-foreground">{f}</span>)}
                                    </div>
                                )}
                                {!tx.anomalySeverity && <p className="mt-2 text-sm text-muted-foreground">The anomaly model did not flag this payment.</p>}
                            </div>
                            <div className="rounded-md border border-border p-4">
                                <div className="text-xs text-muted-foreground">Fraud probability (Isolation Forest + XGBoost)</div>
                                {tx.riskLevel ? (
                                    <>
                                        <div className="mt-2 flex items-baseline gap-3">
                                            <span className="text-2xl font-semibold tracking-tight">{probability(tx.fraudProbability)}</span>
                                            <RiskBadge level={tx.riskLevel} />
                                        </div>
                                        <p className="mt-1 text-xs text-muted-foreground">
                                            Expected loss {inr(tx.expectedLoss)} (probability x amount). Fraud is about 0.3% of payments, so even a few percent is high.
                                        </p>
                                        <div className="mt-3 text-xs font-medium text-muted-foreground">Why (SHAP, largest push towards fraud first)</div>
                                        <ShapReasons reasons={tx.riskReasons} />
                                    </>
                                ) : (
                                    <p className="mt-2 text-sm text-muted-foreground">Not scored yet. The ML service scores each payment a moment after it arrives.</p>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Analyst label</h2>
                        {tx.analystLabel && (
                            <p className="mb-3 text-sm text-muted-foreground">
                                Marked <LabelBadge label={tx.analystLabel} /> by {tx.labeledBy?.name || tx.labeledBy?.email || 'staff'} on {dateTime(tx.labeledAt)}
                                {tx.labelNote && <>. Note: {tx.labelNote}</>}
                            </p>
                        )}
                        <textarea
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="Optional note, for example: customer confirmed by phone"
                            aria-label="Note for this label"
                            rows={2}
                            className="input h-auto py-2"
                        />
                        <div className="mt-3 flex flex-wrap gap-2">
                            <button
                                type="button"
                                onClick={() => labelMutation.mutate({ label: 'FRAUD' })}
                                disabled={labelMutation.isPending}
                                className="btn btn-danger"
                            >
                                <X className="h-4 w-4" /> Confirm fraud
                            </button>
                            <button
                                type="button"
                                onClick={() => labelMutation.mutate({ label: 'GENUINE' })}
                                disabled={labelMutation.isPending}
                                className="btn btn-secondary"
                            >
                                <Check className="h-4 w-4" /> Mark genuine
                            </button>
                            {tx.analystLabel && (
                                <button
                                    type="button"
                                    onClick={() => labelMutation.mutate({ label: null })}
                                    disabled={labelMutation.isPending}
                                    className="btn btn-ghost"
                                >
                                    Clear label
                                </button>
                            )}
                        </div>
                        <p className="mt-3 text-xs text-muted-foreground">
                            Confirm fraud blocks the payment. Mark genuine releases a held payment, unless the customer said it was not theirs.
                            Labels are also training data: an admin can retrain the fraud model with them on the Models page.
                        </p>
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Customer's recent transactions</h2>
                        <table className="w-full text-sm">
                            <tbody>
                                {tx.recentTransactions.length === 0 && (
                                    <tr><td className="py-4 text-muted-foreground">No other transactions yet.</td></tr>
                                )}
                                {tx.recentTransactions.map((r) => (
                                    <tr key={r.id} className="border-b border-border last:border-0">
                                        <td className="py-2 font-mono text-xs">
                                            <Link to={`/transactions/${r.txId}`} className="hover:underline">{dateTime(r.timestamp)}</Link>
                                        </td>
                                        <td className="py-2">{r.merchant?.name}</td>
                                        <td className="py-2 text-right font-mono">{inr(r.amount)}</td>
                                        <td className="py-2 pl-3 text-right"><RiskBadge level={r.riskLevel} /></td>
                                        <td className="py-2 pl-3 text-right"><DecisionBadge decision={r.decision} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Right: features + map + customer */}
                <div className="space-y-4">
                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Location</h2>
                        <MiniMap tx={tx} />
                        <div className="mt-3">
                            <Field label="Distance from home" value={`${tx.geoDistance} ${tx.isLocal ? '(local)' : '(away)'}`} />
                            <Field label="Distance from previous payment" value={tx.distanceFromLastTxn ?? '-'} />
                        </div>
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-2 text-sm font-semibold">Features</h2>
                        <Field label="Hour and day" value={`${String(tx.hour).padStart(2, '0')}:00, ${DAYS[tx.dayOfWeek]}`} />
                        <Field label="Night (00:00 to 06:00)" value={yesNo(tx.isNight)} />
                        <Field label="Weekend" value={yesNo(tx.isWeekend)} />
                        <Field label="Amount ÷ customer average" value={`${tx.amountToAvgRatio}×`} />
                        <Field label="Payments in last hour" value={tx.txCount1h} />
                        <Field label="Spent in last 24 h" value={inr(tx.amount24h)} />
                        <Field label="Minutes since last payment" value={tx.timeSinceLastTxnMin ?? '-'} />
                        <Field label="Earlier visits to merchant (24 h)" value={tx.visitCount} />
                        <Field label="Device" value={`${tx.deviceId}${tx.isNewDevice ? ' (new)' : ''}`} />
                        <Field label="Merchant MCC" value={`${tx.mcc}${tx.highRiskMcc ? ' (high risk)' : ''}`} />
                        <Field label="Channel and currency code" value={`${tx.channel}, ${tx.currency}`} />
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-2 text-sm font-semibold">Customer profile</h2>
                        <Field label="Customer" value={c.id} />
                        <Field label="Average payment" value={inr(c.avgAmount)} />
                        <Field label="Typical activity" value={`${c.txPerDay} a day`} />
                        <Field label="Known devices" value={c.knownDevices.length} />
                        <Link to={`/customers/${c.id}`} className="mt-3 inline-block text-sm text-primary hover:underline">Open customer</Link>
                    </div>

                    {user?.role === 'ADMIN' && tx.simulation && (
                        <div className="card border-dashed p-5">
                            <h2 className="mb-2 text-sm font-semibold">Simulator ground truth (admin only)</h2>
                            <p className="mb-2 text-xs text-muted-foreground">Sent by the simulator so the model can be evaluated. It is never used for detection.</p>
                            <Field label="Scenario" value={tx.simulation.scenario} />
                            <Field label="Actually fraud" value={yesNo(tx.simulation.isFraud)} />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
