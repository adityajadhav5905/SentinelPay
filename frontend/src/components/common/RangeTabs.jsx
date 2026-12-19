import { cn } from '../../lib/utils';
import { RANGES } from '../../lib/ranges';

/** Segmented control for picking a time range. */
export function RangeTabs({ value, onChange, options = RANGES }) {
    return (
        <div className="inline-flex overflow-hidden rounded-md border border-border bg-card" role="group">
            {options.map((r, i) => (
                <button
                    key={r.value}
                    type="button"
                    onClick={() => onChange(r.value)}
                    aria-pressed={value === r.value}
                    className={cn(
                        'h-8 px-3 text-xs font-medium transition-colors',
                        i > 0 && 'border-l border-border',
                        value === r.value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    )}
                >
                    {r.label}
                </button>
            ))}
        </div>
    );
}

/** A single figure with a label. Only ever pass values that come from the API. */
export function Kpi({ label, value, sub, tone }) {
    return (
        <div className="card p-4">
            <div className="text-xs font-medium text-muted-foreground">{label}</div>
            <div className={cn('mt-1.5 text-2xl font-semibold tracking-tight', tone === 'bad' && 'text-red-700 dark:text-red-400')}>{value}</div>
            {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
        </div>
    );
}
