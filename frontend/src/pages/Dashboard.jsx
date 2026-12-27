import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { Kpi, RangeTabs } from '../components/common/RangeTabs';
import { DecisionBadge, LiveDot, RiskBadge, SignalChips } from '../components/common/Badges';
import { inr, num, timeOnly } from '../lib/format';
import { CHART } from '../lib/chart';

const CHART_RANGES = [
    { value: '1h', label: '1 hour' },
    { value: '24h', label: '24 hours' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
];

export default function Dashboard() {
    const [range, setRange] = useState('24h');
    const [live, setLive] = useState([]);
    const queryClient = useQueryClient();

    const overview = useQuery({ queryKey: ['overview', range], queryFn: () => analyticsApi.overview(range), refetchInterval: 10_000 });
    const series = useQuery({ queryKey: ['timeseries', range], queryFn: () => analyticsApi.timeseries(range === 'all' ? '30d' : range), refetchInterval: 15_000 });
    const breakdown = useQuery({ queryKey: ['breakdown', range], queryFn: () => analyticsApi.breakdown(range), refetchInterval: 20_000 });

    const onEvent = useCallback((event) => {
        if (event.type === 'transaction.new') {
            setLive((prev) => [{ ...event.data, anomalySeverity: null }, ...prev].slice(0, 12));
        } else if (event.type === 'transaction.scored' || event.type === 'transaction.decided') {
            setLive((prev) => prev.map((t) => (t.txId === event.data.txId ? { ...t, ...event.data } : t)));
            if (event.type === 'transaction.decided') queryClient.invalidateQueries({ queryKey: ['overview'] });
        }
    }, [queryClient]);
    const connected = useLiveEvents(onEvent);

    const o = overview.data;
    const unit = series.data?.unit;
    const points = (series.data?.points ?? []).map((p) => ({
        ...p,
        label: new Date(p.time).toLocaleString('en-IN', unit === 'day'
            ? { day: '2-digit', month: 'short' }
            : { hour: '2-digit', minute: '2-digit' }),
    }));

    return (
        <div className="space-y-6">
            <Header title="Dashboard" description="Payments received from the bank channel and what risk routing did with them." />

            <div className="flex flex-wrap items-center justify-between gap-3">
                <RangeTabs value={range} onChange={setRange} />
                <LiveDot connected={connected} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <Kpi label="Transactions" value={num(o?.transactions)} sub={`Average ${inr(o?.avgAmount)}`} />
                <Kpi label="Volume" value={inr(o?.volume, { compact: true })} sub="Total amount processed" />
                <Kpi
                    label="Held for review"
                    value={num(o?.flagged)}
                    sub={`${o?.flagRate ?? 0}% flagged or blocked`}
                    tone={o?.flagged ? 'bad' : undefined}
                />
                <Kpi
                    label="Analyst labels"
                    value={`${num(o?.labels?.FRAUD)} fraud`}
                    sub={`${num(o?.labels?.GENUINE)} marked genuine`}
                />
                <Kpi label="Active customers" value={num(o?.activeCustomers)} sub="With a payment in this range" />
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <div className="card p-4 xl:col-span-2">
                    <div className="mb-4 flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Transactions vs flagged</h2>
                        {range === 'all' && <span className="text-xs text-muted-foreground">Showing the last 30 days</span>}
                    </div>
                    <div className="h-72">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={points}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="label" tick={CHART.tick} minTickGap={24} />
                                <YAxis tick={CHART.tick} allowDecimals={false} width={40} />
                                <Tooltip {...CHART.tooltip} />
                                <Legend {...CHART.legend} />
                                <Area type="monotone" dataKey="transactions" name="Transactions" stroke={CHART.primary} fill={CHART.primary} fillOpacity={0.08} strokeWidth={1.5} />
                                <Area type="monotone" dataKey="flagged" name="Flagged" stroke={CHART.danger} fill={CHART.danger} fillOpacity={0.08} strokeWidth={1.5} />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                <div className="card p-4">
                    <div className="mb-3 flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Live transactions</h2>
                        <Link to="/transactions" className="text-xs text-primary hover:underline">View all</Link>
                    </div>
                    <div className="divide-y divide-border">
                        {live.length === 0 && (
                            <p className="py-10 text-center text-sm text-muted-foreground">No payments yet. Start the simulator to send traffic.</p>
                        )}
                        {live.map((t) => (
                            <Link
                                key={t.txId}
                                to={`/transactions/${t.txId}`}
                                className="-mx-2 block rounded-md px-2 py-2.5 transition-colors hover:bg-muted"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-sm font-medium">{t.merchantName}</span>
                                    <span className="font-mono text-sm">{inr(t.amount)}</span>
                                </div>
                                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <span className="font-mono">{t.customerId} · {t.channel} · {timeOnly(t.timestamp)}</span>
                                    <span className="flex items-center gap-1">
                                        <RiskBadge level={t.riskLevel} probability={t.fraudProbability} />
                                        {t.decision && <DecisionBadge decision={t.decision} />}
                                    </span>
                                </div>
                                {t.signals?.some((s) => s.level !== 'info') && (
                                    <div className="mt-2"><SignalChips signals={t.signals.filter((s) => s.level !== 'info')} max={3} /></div>
                                )}
                            </Link>
                        ))}
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <div className="card p-4 xl:col-span-2">
                    <h2 className="mb-3 text-sm font-semibold">By merchant category</h2>
                    <div className="h-72">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={breakdown.data?.byCategory ?? []}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="name" tick={{ ...CHART.tick, fontSize: 10 }} interval={0} angle={-20} textAnchor="end" height={50} />
                                <YAxis tick={CHART.tick} allowDecimals={false} width={40} />
                                <Tooltip {...CHART.tooltip} />
                                <Legend {...CHART.legend} />
                                <Bar dataKey="transactions" name="Transactions" fill={CHART.primary} radius={[2, 2, 0, 0]} />
                                <Bar dataKey="flagged" name="Flagged" fill={CHART.danger} radius={[2, 2, 0, 0]} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                <div className="card p-4">
                    <h2 className="mb-1 text-sm font-semibold">Current decisions</h2>
                    <p className="mb-3 text-xs text-muted-foreground">Verified means the customer confirmed a held payment.</p>
                    <div className="space-y-3">
                        {['BLOCKED', 'FLAGGED', 'VERIFIED', 'APPROVED'].map((d) => {
                            const count = o?.decisions?.[d] ?? 0;
                            const decided = Object.values(o?.decisions ?? {}).reduce((a, b) => a + b, 0);
                            const width = decided ? Math.round((count / decided) * 100) : 0;
                            return (
                                <div key={d}>
                                    <div className="mb-1 flex justify-between text-sm">
                                        <DecisionBadge decision={d} />
                                        <span>{num(count)}</span>
                                    </div>
                                    <div className="h-1.5 rounded-sm bg-muted">
                                        <div className="h-1.5 rounded-sm bg-primary" style={{ width: `${width}%` }} />
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <h2 className="mb-2 mt-6 text-sm font-semibold">By channel</h2>
                    <table className="w-full text-sm">
                        <tbody>
                            {(breakdown.data?.byChannel ?? []).map((c) => (
                                <tr key={c.name} className="border-b border-border last:border-0">
                                    <td className="py-2">{c.name}</td>
                                    <td className="py-2 text-right">{num(c.transactions)}</td>
                                    <td className="py-2 text-right text-muted-foreground">{num(c.flagged)} flagged</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
