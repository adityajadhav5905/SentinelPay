import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { useAuth } from '../contexts/AuthContext';
import { LabelBadge, SeverityBadge, SignalChips } from '../components/common/Badges';
import { dateTime, inr } from '../lib/format';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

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

    const labelMutation = useMutation({
        mutationFn: ({ label }) => analyticsApi.labelTransaction(tx.id, label, note || undefined),
        onSuccess: (updated) => {
            queryClient.setQueryData(['transaction', id], (old) => ({ ...old, ...updated }));
            queryClient.invalidateQueries({ queryKey: ['transactions'] });
            queryClient.invalidateQueries({ queryKey: ['overview'] });
            setNote('');
            toast.success(updated.analystLabel ? `Marked as ${updated.analystLabel.toLowerCase()}` : 'Label cleared');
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
                    <SeverityBadge severity={tx.anomalySeverity} score={tx.anomalyScore} />
                    <LabelBadge label={tx.analystLabel} />
                </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                {/* Left: model + signals + decision */}
                <div className="space-y-4 xl:col-span-2">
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
                            <div className="rounded-md border border-dashed border-border p-4">
                                <div className="text-xs text-muted-foreground">Fraud probability (XGBoost + SHAP)</div>
                                <div className="mt-2 text-sm text-muted-foreground">
                                    {tx.fraudProbability != null ? `${(tx.fraudProbability * 100).toFixed(1)}% · ${tx.riskLevel}` : 'Not available yet. The supervised model trained on the dataset is the next phase.'}
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Analyst decision</h2>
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
                        <p className="mt-3 text-xs text-muted-foreground">Labels are stored with the transaction and become training data when the model is retrained.</p>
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
                                        <td className="py-2 pl-3 text-right"><SeverityBadge severity={r.anomalySeverity} /></td>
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
