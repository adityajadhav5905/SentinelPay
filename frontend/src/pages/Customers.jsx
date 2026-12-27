import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Header } from '../components/layout/Header';
import { analyticsApi } from '../api-integration/analytics';
import { dateTime, inr, num } from '../lib/format';

const SORTS = [
    { value: 'flagged', label: 'Most flagged' },
    { value: 'transactions', label: 'Most transactions' },
    { value: 'volume', label: 'Highest volume' },
    { value: 'recent', label: 'Most recent' },
    { value: 'id', label: 'Customer ID' },
];

export default function Customers() {
    const navigate = useNavigate();
    const [page, setPage] = useState(1);
    const [sort, setSort] = useState('flagged');
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');

    useEffect(() => {
        const t = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 300);
        return () => clearTimeout(t);
    }, [searchInput]);

    const { data, isLoading } = useQuery({
        queryKey: ['customers', page, sort, search],
        queryFn: () => analyticsApi.listCustomers({ page, sort, search, limit: 25 }),
        placeholderData: keepPreviousData,
        refetchInterval: 15_000,
    });

    return (
        <div className="space-y-5">
            <Header title="Customers" description="Bank customers with their usual behaviour and how often their payments were flagged." />

            <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <input
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search customer ID"
                        aria-label="Search customers"
                        className="input pl-9"
                    />
                </div>
                <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} aria-label="Sort customers" className="input w-auto pr-8">
                    {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
            </div>

            <div className="card overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Customer</th>
                                <th className="text-right">Average payment</th>
                                <th className="text-right">Known devices</th>
                                <th className="text-right">Transactions</th>
                                <th className="text-right">Volume</th>
                                <th className="text-right">Flagged</th>
                                <th className="text-right">Confirmed fraud</th>
                                <th>Last payment</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading && <tr><td colSpan={8} className="p-10 text-center text-muted-foreground">Loading</td></tr>}
                            {data?.data?.map((c) => (
                                <tr
                                    key={c.id}
                                    onClick={() => navigate(`/customers/${c.id}`)}
                                    className="cursor-pointer transition-colors hover:bg-muted/60"
                                >
                                    <td className="font-mono">{c.id}</td>
                                    <td className="text-right font-mono">{inr(c.avgAmount)}</td>
                                    <td className="text-right">{c.knownDevices}</td>
                                    <td className="text-right">{num(c.transactions)}</td>
                                    <td className="text-right font-mono">{inr(c.volume, { compact: true })}</td>
                                    <td className={`text-right ${c.flagged ? 'font-semibold text-red-700 dark:text-red-400' : ''}`}>{num(c.flagged)}</td>
                                    <td className={`text-right ${c.confirmedFraud ? 'font-semibold text-red-700 dark:text-red-400' : ''}`}>{num(c.confirmedFraud)}</td>
                                    <td className="text-xs text-muted-foreground">{dateTime(c.lastTransactionAt)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm text-muted-foreground">
                    <span>{num(data?.total)} customers</span>
                    <div className="flex items-center gap-2">
                        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)} className="btn btn-secondary btn-sm px-2">
                            <ChevronLeft className="h-4 w-4" />
                        </button>
                        <span>Page {page} of {data?.pages ?? 1}</span>
                        <button type="button" aria-label="Next page" disabled={page >= (data?.pages ?? 1)} onClick={() => setPage(page + 1)} className="btn btn-secondary btn-sm px-2">
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
