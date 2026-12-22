/** Amounts are stored at the dataset's scale and shown in rupees. */
export function inr(amount, { compact = false } = {}) {
    const n = Number(amount ?? 0);
    if (compact && Math.abs(n) >= 1000) {
        return '₹' + new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
    }
    return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function num(n) {
    return Number(n ?? 0).toLocaleString('en-IN');
}

export function dateTime(value) {
    if (!value) return '-';
    return new Date(value).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
}

export function timeOnly(value) {
    if (!value) return '-';
    return new Date(value).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function pct(x, digits = 1) {
    if (x === null || x === undefined) return '-';
    return `${(Number(x) * 100).toFixed(digits)}%`;
}

/** P(fraud) as a percentage; small values keep two decimals so 0.4% and 0.04% differ. */
export function probability(p) {
    if (p === null || p === undefined) return '-';
    const v = Number(p) * 100;
    return `${v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)}%`;
}
