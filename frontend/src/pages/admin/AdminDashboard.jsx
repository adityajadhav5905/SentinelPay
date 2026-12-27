import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar, Legend } from 'recharts';
import { adminApi } from '../../api-integration/admin';
import { Header } from '../../components/layout/Header';
import { Kpi } from '../../components/common/RangeTabs';
import { Badge } from '../../components/common/Badges';
import { num } from '../../lib/format';
import { CHART } from '../../lib/chart';
import { cn } from '../../lib/utils';

const HEALTH_TONE = { HEALTHY: 'green', DEGRADED: 'amber', DOWN: 'red', UNKNOWN: 'grey' };
const HEALTH_LABEL = { HEALTHY: 'Healthy', DEGRADED: 'Degraded', DOWN: 'Down', UNKNOWN: 'Not configured' };

function HealthRow({ label, value }) {
    return (
        <div className="flex items-center justify-between py-2.5 text-sm">
            <span>{label}</span>
            <Badge tone={HEALTH_TONE[value] ?? 'grey'}>{HEALTH_LABEL[value] ?? value ?? 'Unknown'}</Badge>
        </div>
    );
}

function ChartCard({ title, empty, children }) {
    return (
        <div className="card p-4">
            <h2 className="mb-3 text-sm font-semibold">{title}</h2>
            <div className="h-[280px]">
                {empty ? (
                    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No data for the last 7 days.</div>
                ) : children}
            </div>
        </div>
    );
}

export default function AdminDashboard() {
    const [stats, setStats] = useState(null);
    const [chartData, setChartData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [failed, setFailed] = useState(false);

    const loadData = async () => {
        try {
            const [statsData, charts] = await Promise.all([adminApi.getStats(), adminApi.getChartData()]);
            setStats(statsData);
            setChartData(charts);
            setFailed(false);
        } catch (error) {
            console.error(error);
            setFailed(true);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => {
        loadData();
    }, []);

    const trafficData = chartData?.trafficData || [];
    const staffData = chartData?.userAcquisition || [];
    const components = stats?.system?.components;

    return (
        <div className="space-y-4">
            <Header
                title="Overview"
                description="System health and activity across the bank."
                actions={
                    <button
                        type="button"
                        onClick={() => { setRefreshing(true); loadData(); }}
                        disabled={refreshing}
                        className="btn btn-secondary"
                    >
                        <RefreshCw className={cn('h-4 w-4', refreshing && 'opacity-50')} /> Refresh
                    </button>
                }
            />

            {loading ? (
                <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading overview</div>
            ) : failed ? (
                <div className="card p-5 text-sm text-red-700 dark:text-red-400">Could not load the overview. Check that the admin service is running.</div>
            ) : (
                <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Kpi label="Transactions" value={num(stats?.activity?.transactions)} sub="All time" />
                        <Kpi label="Flagged by the model" value={num(stats?.activity?.flagged)} sub="All time" tone={stats?.activity?.flagged ? 'bad' : undefined} />
                        <Kpi label="Flag rate" value={stats?.activity?.flagRate ?? '0%'} sub="Flagged as a share of all transactions" />
                        <Kpi
                            label="Staff accounts"
                            value={num(stats?.users?.total)}
                            sub={`${num(stats?.users?.active)} active, ${num(stats?.users?.newThisMonth)} added this month`}
                        />
                    </div>

                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                        <div className="card p-4">
                            <div className="mb-1 flex items-center justify-between">
                                <h2 className="text-sm font-semibold">Infrastructure</h2>
                                <Badge tone={HEALTH_TONE[stats?.system?.health] ?? 'grey'}>
                                    {HEALTH_LABEL[stats?.system?.health] ?? 'Unknown'}
                                </Badge>
                            </div>
                            <p className="mb-2 text-xs text-muted-foreground">Checked when this page loads.</p>
                            <div className="divide-y divide-border">
                                <HealthRow label="PostgreSQL" value={components?.db} />
                                <HealthRow label="Redis" value={components?.redis} />
                                <HealthRow label="Apache Kafka" value={components?.kafka} />
                            </div>
                        </div>

                        <div className="lg:col-span-2">
                            <ChartCard title="Transactions and flags, last 7 days" empty={trafficData.length === 0}>
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={trafficData}>
                                        <CartesianGrid stroke={CHART.grid} vertical={false} />
                                        <XAxis dataKey="name" tick={CHART.tick} />
                                        <YAxis tick={CHART.tick} allowDecimals={false} width={40} />
                                        <Tooltip {...CHART.tooltip} />
                                        <Legend {...CHART.legend} />
                                        <Area type="monotone" dataKey="transactions" name="Transactions" stroke={CHART.primary} fill={CHART.primary} fillOpacity={0.08} strokeWidth={1.5} />
                                        <Area type="monotone" dataKey="flagged" name="Flagged" stroke={CHART.danger} fill={CHART.danger} fillOpacity={0.08} strokeWidth={1.5} />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </ChartCard>
                        </div>
                    </div>

                    <ChartCard title="Staff accounts created, last 7 days" empty={staffData.length === 0}>
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={staffData}>
                                <CartesianGrid stroke={CHART.grid} vertical={false} />
                                <XAxis dataKey="name" tick={CHART.tick} />
                                <YAxis tick={CHART.tick} allowDecimals={false} width={40} />
                                <Tooltip {...CHART.tooltip} />
                                <Bar dataKey="newUsers" name="Accounts created" fill={CHART.primary} radius={[2, 2, 0, 0]} />
                            </BarChart>
                        </ResponsiveContainer>
                    </ChartCard>
                </>
            )}
        </div>
    );
}
