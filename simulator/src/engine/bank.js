/**
 * Bank reference data helpers (customers + merchants loaded from the ingestion API).
 * All locations are on the dataset's 0-100 map; "local" means distance < 30 (dataset is_local).
 */

export const LOCAL_DISTANCE = 30;
export const BANK_UTC_OFFSET_MIN = 330; // Asia/Kolkata, used to place night-time payments

export function distance(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

export function homeDistance(customer, merchant) {
  return distance(customer.homeX, customer.homeY, merchant.x, merchant.y);
}

export function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** Picks with a bias toward the start of the list (a customer's most frequent items come first). */
export function pickBiased(arr) {
  const i = Math.floor(Math.pow(Math.random(), 1.8) * arr.length);
  return arr[Math.min(i, arr.length - 1)];
}

export function randBetween(min, max) {
  return min + Math.random() * (max - min);
}

export function round2(x) {
  return Math.round(x * 100) / 100;
}

/** Log-normal amount with the customer's own mean and spread, clamped to the dataset range. */
export function customerAmount(customer, factor = 1) {
  const mean = Math.max(customer.avgAmount, 5);
  const std = Math.max(customer.stdAmount, 1);
  const sigma2 = Math.log(1 + (std / mean) ** 2);
  const mu = Math.log(mean) - sigma2 / 2;
  const z = Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
  const amount = Math.exp(mu + Math.sqrt(sigma2) * z) * factor;
  return round2(Math.min(Math.max(amount, 1), 520 * Math.max(factor, 1)));
}

export class Bank {
  constructor({ customers, merchants }) {
    this.customers = customers;
    this.merchants = merchants;
    this.merchantById = new Map(merchants.map(m => [m.id, m]));
    this.customerById = new Map(customers.map(c => [c.id, c]));
    // Weighted by how active each customer is
    this.totalActivity = customers.reduce((s, c) => s + Math.max(c.txPerDay, 0.1), 0);
  }

  randomCustomer() {
    let r = Math.random() * this.totalActivity;
    for (const c of this.customers) {
      r -= Math.max(c.txPerDay, 0.1);
      if (r <= 0) return c;
    }
    return this.customers[this.customers.length - 1];
  }

  usualMerchants(customer) {
    return customer.usualMerchants.map(id => this.merchantById.get(id)).filter(Boolean);
  }

  /** Merchants sorted by distance from the customer's home. */
  byHomeDistance(customer) {
    return [...this.merchants].sort((a, b) => homeDistance(customer, a) - homeDistance(customer, b));
  }

  nonLocalMerchants(customer, { excludeUsual = true } = {}) {
    const usual = new Set(customer.usualMerchants);
    return this.merchants.filter(
      m => homeDistance(customer, m) >= LOCAL_DISTANCE && (!excludeUsual || !usual.has(m.id))
    );
  }

  highRiskMerchants(customer) {
    const usual = new Set(customer.usualMerchants);
    const all = this.merchants.filter(m => m.highRiskMcc);
    const unusual = all.filter(m => !usual.has(m.id));
    return unusual.length ? unusual : all;
  }

  merchantsInCategories(categories) {
    return this.merchants.filter(m => categories.includes(m.category));
  }
}

/** A recent night-time moment (01:00-04:59 bank time), today or yesterday, as an ISO string. */
export function recentNightTimestamp() {
  const now = Date.now();
  const offsetMs = BANK_UTC_OFFSET_MIN * 60_000;
  const local = new Date(now + offsetMs); // "bank local" clock expressed in UTC fields
  const target = new Date(local);
  target.setUTCHours(1 + Math.floor(Math.random() * 4), Math.floor(Math.random() * 60), Math.floor(Math.random() * 60), 0);
  if (target.getTime() > local.getTime()) target.setUTCDate(target.getUTCDate() - 1);
  return new Date(target.getTime() - offsetMs).toISOString();
}

export function formatINR(amount) {
  return '₹' + Number(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
