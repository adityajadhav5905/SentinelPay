import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { analyticsApi } from '../../api-integration/analytics';
import { Header } from '../../components/layout/Header';
import { RangeTabs } from '../../components/common/RangeTabs';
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

function ConfusionMatrix({ model }) {
    const cm = model.confusionMatrix;
    return (
        <div className="card p-5">
            <h2 className="mb-1 text-sm font-semibold">{model.name}</h2>
            <p className="mb-4 text-xs text-muted-foreground">Flagged means: {model.prediction}.</p>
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
    );
}

function RateBar({ rate, isFraud }) {
    return (
        <div className="flex items-center justify-end gap-2">
            <div className="h-1.5 w-20 rounded-sm bg-muted">
                <div
                    className={cn('h-1.5 rounded-sm', isFraud ? 'bg-primary' : 'bg-red-600')}
                    style={{ width: `${Math.round((rate ?? 0) * 100)}%` }}
                />
            </div>
            <span className="w-12 text-right font-mono text-xs">{pct(rate)}</span>
        </div>
    );
}

/**
 * How well each model catches the simulator's labelled fraud.
 * Ground truth only exists because the traffic is simulated.
 */
export default function AdminEvaluation() {
    const [range, setRange] = useState('all');
    const { data, isLoading, refetch, isFetching } = useQuery({
        queryKey: ['evaluation', range],
        queryFn: () => analyticsApi.evaluation(range),
        refetchInterval: 15_000,
    });

    const models = data?.models ?? [];
    const al = data?.analystLabels ?? { tp: 0, fp: 0, fn: 0, tn: 0 };

    return (
        <div className="space-y-4">
            <Header
                title="Model evaluation"
                description={data ? `Both models and the routing decision compared with the simulator's ground truth over ${num(data.total)} routed transactions.` : 'Loading'}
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
                    <div className="card overflow-hidden">
                        <div className="px-5 pb-1 pt-5">
                            <h2 className="text-sm font-semibold">Results on simulated traffic</h2>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Accuracy is shown for completeness only: when fraud is rare, flagging nothing already scores high.
                            </p>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Model</th>
                                        <th className="text-right">Precision</th>
                                        <th className="text-right">Recall</th>
                                        <th className="text-right">F1</th>
                                        <th className="text-right">False positive rate</th>
                                        <th className="text-right">Accuracy</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {models.map((m) => (
                                        <tr key={m.key}>
                                            <td>{m.name}</td>
                                            <td className="text-right font-mono">{pct(m.metrics.precision)}</td>
                                            <td className="text-right font-mono">{pct(m.metrics.recall)}</td>
                                            <td className="text-right font-mono">{m.metrics.f1 == null ? '-' : m.metrics.f1.toFixed(3)}</td>
                                            <td className="text-right font-mono">{pct(m.metrics.falsePositiveRate, 2)}</td>
                                            <td className="text-right font-mono text-muted-foreground">{pct(m.metrics.accuracy)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                        {models.map((m) => <ConfusionMatrix key={m.key} model={m} />)}
                    </div>

                    <div className="card overflow-hidden">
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
                                        <th className="text-right">Isolation Forest</th>
                                        <th className="text-right">Isolation Forest + XGBoost</th>
                                        <th className="text-right">Risk routing</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data?.byScenario?.length === 0 && (
                                        <tr><td colSpan={6} className="py-6 text-center text-muted-foreground">No scored simulated traffic yet.</td></tr>
                                    )}
                                    {data?.byScenario?.map((s) => (
                                        <tr key={`${s.scenario}-${s.isFraud}`}>
                                            <td className="font-mono">{s.scenario}</td>
                                            <td><Badge tone={s.isFraud ? 'red' : 'green'}>{s.isFraud ? 'Fraud' : 'Genuine'}</Badge></td>
                                            <td className="text-right">{num(s.transactions)}</td>
                                            <td><RateBar rate={s.forestRate} isFraud={s.isFraud} /></td>
                                            <td><RateBar rate={s.xgboostRate} isFraud={s.isFraud} /></td>
                                            <td><RateBar rate={s.routingRate} isFraud={s.isFraud} /></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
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
