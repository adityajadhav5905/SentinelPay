import { cn } from '../../lib/utils';

const TONE = {
    red: 'border-red-600/25 bg-red-600/10 text-red-700 dark:text-red-400',
    orange: 'border-orange-600/25 bg-orange-600/10 text-orange-700 dark:text-orange-400',
    amber: 'border-amber-600/25 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    blue: 'border-sky-600/25 bg-sky-600/10 text-sky-800 dark:text-sky-300',
    green: 'border-emerald-600/25 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400',
    grey: 'border-border bg-muted text-muted-foreground',
};

const SEVERITY_TONE = { CRITICAL: 'red', HIGH: 'orange', MEDIUM: 'amber', LOW: 'blue' };
const SEVERITY_LABEL = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };

export function Badge({ tone = 'grey', className, children }) {
    return <span className={cn('badge', TONE[tone], className)}>{children}</span>;
}

/** Isolation Forest result for a transaction (null = not flagged). */
export function SeverityBadge({ severity, score }) {
    if (!severity) return <span className="text-xs text-muted-foreground">Not flagged</span>;
    return (
        <Badge tone={SEVERITY_TONE[severity]}>
            {SEVERITY_LABEL[severity] || severity}
            {typeof score === 'number' && <span className="font-mono font-normal opacity-80">{score.toFixed(2)}</span>}
        </Badge>
    );
}

const SIGNAL_TONE = { high: 'red', medium: 'amber', info: 'grey' };

/** Risk signals computed by the analytics service from the transaction's features. */
export function SignalChips({ signals = [], max = 4 }) {
    if (!signals.length) return <span className="text-xs text-muted-foreground">None</span>;
    return (
        <span className="flex flex-wrap gap-1">
            {signals.slice(0, max).map((s) => (
                <Badge key={s.code} tone={SIGNAL_TONE[s.level]}>{s.label}</Badge>
            ))}
            {signals.length > max && <span className="text-xs text-muted-foreground">+{signals.length - max} more</span>}
        </span>
    );
}

export function LabelBadge({ label }) {
    if (!label) return <span className="text-xs text-muted-foreground">Unlabelled</span>;
    return <Badge tone={label === 'FRAUD' ? 'red' : 'green'}>{label === 'FRAUD' ? 'Fraud' : 'Genuine'}</Badge>;
}

/** Whether the live event stream is connected. */
export function LiveDot({ connected }) {
    return (
        <span className={cn('inline-flex items-center gap-1.5 text-xs', connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}>
            <span className={cn('h-1.5 w-1.5 rounded-full', connected ? 'bg-emerald-600' : 'bg-muted-foreground')} />
            {connected ? 'Live updates on' : 'Live updates off'}
        </span>
    );
}
