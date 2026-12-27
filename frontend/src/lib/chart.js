/** Chart colours and shared Recharts props. Flat colours that read on light and dark backgrounds. */
export const CHART = {
    primary: '#3b7dd8',
    danger: '#d64545',
    grid: 'var(--border)',
    tick: { fontSize: 11, fill: 'var(--muted-foreground)' },
    tooltip: {
        contentStyle: {
            background: 'var(--popover)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            fontSize: 12,
            color: 'var(--popover-foreground)',
        },
        labelStyle: { color: 'var(--muted-foreground)' },
        cursor: { fill: 'var(--muted)', opacity: 0.6 },
    },
    legend: { wrapperStyle: { fontSize: 12 } },
};
