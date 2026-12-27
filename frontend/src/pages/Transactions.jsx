import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { DecisionBadge, LabelBadge, LiveDot, RiskBadge, SeverityBadge, SignalChips } from '../components/common/Badges';
import { RANGES } from '../lib/ranges';
import { dateTime, inr, num } from '../lib/format';
import { cn } from '../lib/utils';

const CATEGORIES = [
    'Clothing Stores', 'Department Stores', 'Digital Wallets', 'Electronics', 'Fast Food',
    'Gambling', 'Gas Stations', 'Grocery Stores', 'Jewelry', 'Money Transfer',
];

function Select({ value, onChange, label, children }) {
    return (
        <select
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-label={label}
            className="input w-auto pr-8"
        >
            {children}
        </select>
    );
}

export default function Transactions() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const [searchInput, setSearchInput] = useState(params.get('search') ?? '');

    const filters = {
        range: params.get('range') ?? 'all',
        decision: params.get('decision') ?? '',
        flag: params.get('flag') ?? '',
        risk: params.get('risk') ?? '',
        label: params.get('label') ?? '',
        channel: params.get('channel') ?? '',
        category: params.get('category') ?? '',
        customerId: params.get('customerId') ?? '',
        search: params.get('search') ?? '',
        page: Number(params.get('page') ?? 1),
    };

    const setFilter = (key, value) => {
        const next = new URLSearchParams(params);
        if (value) next.set(key, value); else next.delete(key);
        if (key !== 'page') next.delete('page');
        setParams(next, { replace: true });
    };

    useEffect(() => {
        const t = setTimeout(() => { if (searchInput !== filters.search) setFilter('search', searchInput.trim()); }, 350);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchInput]);

    const query = useQuery({
        queryKey: ['transactions', filters],
        queryFn: () => analyticsApi.listTransactions({
            ...filters,
            range: filters.range === 'all' ? undefined : filters.range,
            limit: 25,
        }),
        placeholderData: keepPreviousData,
    });

    // New and scored transactions arrive live: refresh the first page (at most every 2 s)
    const refreshTimer = useRef(null);
    const onEvent = useCallback(() => {
        if (filters.page !== 1 || refreshTimer.current) return;
        refreshTimer.current = setTimeout(() => {
            refreshTimer.current = null;
            queryClient.invalidateQueries({ queryKey: ['transactions'] });
        }, 2000);
    }, [filters.page, queryClient]);
    useEffect(() => () => clearTimeout(refreshTimer.current), []);
    const connected = useLiveEvents(onEvent);

    const data = query.data;

    return (
        <div className="space-y-5">
            <Header title="Transactions" description="Every payment the bank channel has sent. Select a row to review it." actions={<LiveDot connected={connected} />} />

            <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <input
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search ID, customer or merchant"
                        aria-label="Search transactions"
                        className="input pl-9"
                    />
                </div>
                <Select label="Time range" value={filters.range} onChange={(v) => setFilter('range', v === 'all' ? '' : v)}>
                    {RANGES.map((r) => <option key={r.value} value={r.value}>{r.value === 'all' ? 'All time' : `Last ${r.label}`}</option>)}
                </Select>
                <Select label="Decision" value={filters.decision} onChange={(v) => setFilter('decision', v)}>
                    <option value="">All decisions</option>
                    <option value="HELD">Held (flagged or blocked)</option>
                    <option value="BLOCKED">Blocked</option>
                    <option value="FLAGGED">Flagged</option>
                    <option value="VERIFIED">Verified by customer</option>
                    <option value="APPROVED">Approved</option>
                </Select>
                <Select label="Fraud risk (XGBoost)" value={filters.risk} onChange={(v) => setFilter('risk', v)}>
                    <option value="">All risk levels</option>
                    <option value="ELEVATED">Medium or high</option>
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="LOW">Low</option>
                </Select>
                <Select label="Anomaly (Isolation Forest)" value={filters.flag} onChange={(v) => setFilter('flag', v)}>
                    <option value="">All anomaly results</option>
                    <option value="FLAGGED">Flagged only</option>
                    <option value="UNFLAGGED">Not flagged</option>
                    <option value="CRITICAL">Critical</option>
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                </Select>
                <Select label="Analyst label" value={filters.label} onChange={(v) => setFilter('label', v)}>
                    <option value="">All labels</option>
                    <option value="UNLABELED">Not reviewed</option>
                    <option value="FRAUD">Confirmed fraud</option>
                    <option value="GENUINE">Marked genuine</option>
                </Select>
                <Select label="Channel" value={filters.channel} onChange={(v) => setFilter('channel', v)}>
                    <option value="">All channels</option>
                    <option value="POS">POS</option>
                    <option value="Mobile">Mobile</option>
                    <option value="Web">Web</option>
                </Select>
                <Select label="Merchant category" value={filters.category} onChange={(v) => setFilter('category', v)}>
                    <option value="">All categories</option>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
                {filters.customerId && (
                    <button type="button" onClick={() => setFilter('customerId', '')} className="btn btn-secondary" title="Clear customer filter">
                        Customer {filters.customerId} <X className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            <div className="card overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Time</th>
                                <th>Customer</th>
                                <th>Merchant</th>
                                <th className="text-right">Amount</th>
                                <th>Channel</th>
                                <th>Risk signals</th>
                                <th>Decision</th>
                                <th>Fraud risk</th>
                                <th>Anomaly</th>
                                <th>Label</th>
                            </tr>
                        </thead>
                        <tbody>
                            {query.isLoading && (
                                <tr><td colSpan={10} className="p-10 text-center text-muted-foreground">Loading</td></tr>
                            )}
                            {data?.data?.length === 0 && (
                                <tr><td colSpan={10} className="p-10 text-center text-muted-foreground">No transactions match these filters.</td></tr>
                            )}
                            {data?.data?.map((t) => (
                                <tr
                                    key={t.id}
                                    onClick={() => navigate(`/transactions/${t.txId}`)}
                                    className={cn(
                                        'cursor-pointer transition-colors hover:bg-muted/60',
                                        (t.decision === 'FLAGGED' || t.decision === 'BLOCKED') && 'bg-red-600/[0.04]'
                                    )}
                                >
                                    <td className="whitespace-nowrap font-mono text-xs">
                                        {dateTime(t.timestamp)}
                                        <div className="text-muted-foreground">{t.txId}</div>
                                    </td>
                                    <td className="font-mono">{t.customerId}</td>
                                    <td>
                                        {t.merchant?.name}
                                        <div className="text-xs text-muted-foreground">{t.category}</div>
                                    </td>
                                    <td className="whitespace-nowrap text-right font-mono">{inr(t.amount)}</td>
                                    <td>{t.channel}</td>
                                    <td className="max-w-[280px]"><SignalChips signals={t.signals} max={3} /></td>
                                    <td><DecisionBadge decision={t.decision} /></td>
                                    <td><RiskBadge level={t.riskLevel} probability={t.fraudProbability} /></td>
                                    <td><SeverityBadge severity={t.anomalySeverity} score={t.anomalyScore} /></td>
                                    <td><LabelBadge label={t.analystLabel} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm text-muted-foreground">
                    <span>{num(data?.total)} transactions</span>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            aria-label="Previous page"
                            disabled={filters.page <= 1}
                            onClick={() => setFilter('page', String(filters.page - 1))}
                            className="btn btn-secondary btn-sm px-2"
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </button>
                        <span>Page {filters.page} of {data?.pages ?? 1}</span>
                        <button
                            type="button"
                            aria-label="Next page"
                            disabled={filters.page >= (data?.pages ?? 1)}
                            onClick={() => setFilter('page', String(filters.page + 1))}
                            className="btn btn-secondary btn-sm px-2"
                        >
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
