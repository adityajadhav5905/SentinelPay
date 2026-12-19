import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { analyticsApi } from '../../api-integration/analytics';
import { Header } from '../../components/layout/Header';
import { RangeTabs, Kpi } from '../../components/common/RangeTabs';
import { Badge } from '../../components/common/Badges';
import { num, pct } from '../../lib/format';
import { cn } from '../../lib/utils';

function Cell({ title, value, correct }) {
    return (
        <div className={cn('rounded-md border p-4 text-center', correct ? 'border-border bg-muted/50' : 'border-red-600/25 bg-red-600/5')}>
            <div className="text-xs text-muted-foreground">{title}</div>
            <div className="mt-1 text-xl font-semibold">{num(value)}</div>
        </div>
    );
}

/**
 * How well the current model catches the simulator's labelled fraud.
 * Ground truth only exists because the traffic is simulated.
 */
export default function AdminEvaluation() {
    const [range, setRange] = useState('all');
    const { data, isLoading, refetch, isFetching } = useQuery({
        queryKey: ['evaluation', range],
        queryFn: () => analyticsApi.evaluation(range),
        refetchInterval: 15_000,
    });

    const cm = data?.confusionMatrix ?? { tp: 0, fp: 0, fn: 0, tn: 0 };
    const m = data?.metrics ?? {};
    const al = data?.analystLabels ?? { tp: 0, fp: 0, fn: 0, tn: 0 };

    return (
        <div className="space-y-4">
            <Header
                title="Model evaluation"
                description={data ? `${data.model} compared with the simulator's ground truth over ${num(data.total)} transactions.` : 'Loading'}
                actions={
                    <button type="button" onClick={() => refetch()} className="btn btn-secondary px-2.5" aria-label="Refresh" title="Refresh">
                        <RefreshCw className={cn('h-4 w-4', isFetching && 'opacity-50')} />
                    </button>
                }
            />

            <RangeTabs value={range} onChange={setRange} />

            {isLoading ? (
                <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading evaluation</div>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                        <Kpi label="Precision" value={pct(m.precision)} sub="Flagged payments that were fraud" />
                        <Kpi label="Recall" value={pct(m.recall)} sub="Fraud payments that were flagged" />
                        <Kpi label="F1 score" value={m.f1 == null ? '-' : m.f1.toFixed(3)} sub="Balance of precision and recall" />
                        <Kpi label="False positive rate" value={pct(m.falsePositiveRate, 2)} sub="Genuine payments flagged" />
                        <Kpi label="Accuracy" value={pct(m.accuracy)} sub="Not reliable when fraud is rare" />
                    </div>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                        <div className="card p-5">
                            <h2 className="mb-1 text-sm font-semibold">Confusion matrix</h2>
                            <p className="mb-4 text-xs text-muted-foreground">Flagged means: {data?.prediction}.</p>
                            <div className="mb-2 grid grid-cols-[72px_1fr_1fr] gap-2 text-center text-xs text-muted-foreground">
                                <span />
                                <span>Flagged</span>
                                <span>Not flagged</span>
                            </div>
                            <div className="grid grid-cols-[72px_1fr_1fr] items-center gap-2">
                                <span className="text-xs text-muted-foreground">Fraud</span>
                                <Cell title="Caught" value={cm.tp} correct />
                                <Cell title="Missed" value={cm.fn} />
                                <span className="text-xs text-muted-foreground">Genuine</span>
                                <Cell title="False alarm" value={cm.fp} />
                                <Cell title="Correctly passed" value={cm.tn} correct />
                            </div>
                        </div>

                        <div className="card overflow-hidden xl:col-span-2">
                            <div className="px-5 pb-3 pt-5">
                                <h2 className="text-sm font-semibold">Detection by scenario</h2>
                                <p className="mt-1 text-xs text-muted-foreground">
                                    For fraud scenarios a high flag rate is good. For genuine scenarios every flag is a false alarm.
                                </p>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Scenario</th>
                                            <th>Truth</th>
                                            <th className="text-right">Transactions</th>
                                            <th className="text-right">Flagged</th>
                                            <th>Flag rate</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data?.byScenario?.length === 0 && (
                                            <tr><td colSpan={5} className="py-6 text-center text-muted-foreground">No simulated traffic yet.</td></tr>
                                        )}
                                        {data?.byScenario?.map((s) => (
                                            <tr key={`${s.scenario}-${s.isFraud}`}>
                                                <td className="font-mono">{s.scenario}</td>
                                                <td><Badge tone={s.isFraud ? 'red' : 'green'}>{s.isFraud ? 'Fraud' : 'Genuine'}</Badge></td>
                                                <td className="text-right">{num(s.transactions)}</td>
                                                <td className="text-right">{num(s.flagged)}</td>
                                                <td>
                                                    <div className="flex items-center gap-2">
                                                        <div className="h-1.5 w-28 rounded-sm bg-muted">
                                                            <div
                                                                className={cn('h-1.5 rounded-sm', s.isFraud ? 'bg-primary' : 'bg-red-600')}
                                                                style={{ width: `${Math.round((s.flagRate ?? 0) * 100)}%` }}
                                                            />
                                                        </div>
                                                        <span className="font-mono text-xs">{pct(s.flagRate)}</span>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>

                    <div className="card p-5">
                        <h2 className="mb-3 text-sm font-semibold">Analyst labels compared with ground truth</h2>
                        <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                            <div><dt className="text-muted-foreground">Confirmed fraud, was fraud</dt><dd className="mt-0.5 font-semibold">{num(al.tp)}</dd></div>
                            <div><dt className="text-muted-foreground">Confirmed fraud, was genuine</dt><dd className="mt-0.5 font-semibold">{num(al.fp)}</dd></div>
                            <div><dt className="text-muted-foreground">Marked genuine, was fraud</dt><dd className="mt-0.5 font-semibold">{num(al.fn)}</dd></div>
                            <div><dt className="text-muted-foreground">Marked genuine, was genuine</dt><dd className="mt-0.5 font-semibold">{num(al.tn)}</dd></div>
                        </dl>
                    </div>
                </>
            )}
        </div>
    );
}
