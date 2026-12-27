import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { Kpi } from '../components/common/RangeTabs';
import { LabelBadge, RiskBadge, SignalChips } from '../components/common/Badges';
import { dateTime, inr, num } from '../lib/format';

export default function CustomerDetail() {
    const { id } = useParams();
    const { data: c, isLoading, error } = useQuery({
        queryKey: ['customer', id],
        queryFn: () => analyticsApi.getCustomer(id),
        refetchInterval: 15_000,
    });

    if (isLoading) {
        return <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading customer</div>;
    }
    if (error || !c) {
        return (
            <div className="space-y-4">
                <Header title="Customer" />
                <p className="text-sm text-muted-foreground">Customer not found.</p>
                <Link to="/customers" className="text-sm text-primary hover:underline">Back to customers</Link>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <Link to="/customers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                <ArrowLeft className="h-4 w-4" /> Customers
            </Link>
            <Header title={`Customer ${c.id}`} description={c.name} />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Kpi label="Transactions" value={num(c.stats.transactions)} sub={`Usually ${c.txPerDay} a day`} />
                <Kpi label="Volume" value={inr(c.stats.volume, { compact: true })} sub={`Average ${inr(c.avgAmount)}`} />
                <Kpi label="Flagged by model" value={num(c.stats.flagged)} tone={c.stats.flagged ? 'bad' : undefined} />
                <Kpi label="Reviewed by analysts" value={num(c.stats.labeled)} />
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <div className="card p-5">
                    <h2 className="mb-3 text-sm font-semibold">Usual behaviour</h2>
                    <div className="space-y-2 text-sm">
                        <div className="flex justify-between"><span className="text-muted-foreground">Home location</span><span className="font-mono">({c.homeX}, {c.homeY})</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Average payment</span><span className="font-mono">{inr(c.avgAmount)}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Standard deviation</span><span className="font-mono">{inr(c.stdAmount)}</span></div>
                    </div>

                    <h4 className="mb-2 mt-5 text-sm font-semibold">Usual merchants</h4>
                    <ul className="space-y-1 text-sm">
                        {c.usualMerchants.map((m) => (
                            <li key={m.id} className="flex justify-between">
                                <span>{m.name}</span>
                                <span className="text-xs text-muted-foreground">{m.category}</span>
                            </li>
                        ))}
                    </ul>

                    <h4 className="mb-2 mt-5 text-sm font-semibold">Devices</h4>
                    <ul className="space-y-1 text-sm">
                        {c.knownDevices.map((d) => <li key={d} className="font-mono text-xs">{d} <span className="text-muted-foreground">known</span></li>)}
                        {c.devicesUsed.filter((d) => !d.known).map((d) => (
                            <li key={d.deviceId} className="font-mono text-xs text-red-700 dark:text-red-400">{d.deviceId} new, {d.transactions} payments</li>
                        ))}
                    </ul>
                </div>

                <div className="card p-5 xl:col-span-2">
                    <div className="mb-3 flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Recent transactions</h2>
                        <Link to={`/transactions?customerId=${c.id}`} className="text-xs text-primary hover:underline">All transactions</Link>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead className="text-left text-xs text-muted-foreground">
                                <tr>
                                    <th className="py-2">Time</th><th className="py-2">Merchant</th><th className="py-2 text-right">Amount</th>
                                    <th className="py-2 pl-3">Signals</th><th className="py-2">Fraud risk</th><th className="py-2">Label</th>
                                </tr>
                            </thead>
                            <tbody>
                                {c.recentTransactions.length === 0 && (
                                    <tr><td colSpan={6} className="py-6 text-center text-muted-foreground">No transactions yet.</td></tr>
                                )}
                                {c.recentTransactions.map((t) => (
                                    <tr key={t.id} className="border-t border-border">
                                        <td className="py-2 font-mono text-xs"><Link to={`/transactions/${t.txId}`} className="hover:underline">{dateTime(t.timestamp)}</Link></td>
                                        <td className="py-2">{t.merchant?.name}</td>
                                        <td className="py-2 text-right font-mono">{inr(t.amount)}</td>
                                        <td className="max-w-[240px] py-2 pl-3"><SignalChips signals={t.signals} max={2} /></td>
                                        <td className="py-2"><RiskBadge level={t.riskLevel} probability={t.fraudProbability} /></td>
                                        <td className="py-2"><LabelBadge label={t.analystLabel} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </div>
    );
}
