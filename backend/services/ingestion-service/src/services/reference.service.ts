import { prisma } from '@sentinelpay/database';

export interface CustomerRef {
    id: string;
    name: string;
    homeX: number;
    homeY: number;
    knownDevices: string[];
    usualMerchants: number[];
    avgAmount: number;
    stdAmount: number;
    txPerDay: number;
}

export interface MerchantRef {
    id: number;
    name: string;
    mcc: number;
    category: string;
    highRiskMcc: boolean;
    x: number;
    y: number;
}

/**
 * Bank reference data (customers + merchants), cached in memory.
 * It is small (1,000 + 200 rows) and only changes when the database is re-seeded.
 */
class ReferenceService {
    private customers = new Map<string, CustomerRef>();
    private merchants = new Map<number, MerchantRef>();
    private loadedAt = 0;
    private static TTL_MS = 5 * 60_000;

    async ensureLoaded(): Promise<void> {
        if (this.customers.size && Date.now() - this.loadedAt < ReferenceService.TTL_MS) return;
        const [customers, merchants] = await Promise.all([
            prisma.customer.findMany({ orderBy: { id: 'asc' } }),
            prisma.merchant.findMany({ orderBy: { id: 'asc' } }),
        ]);
        this.customers = new Map(customers.map(c => [c.id, c]));
        this.merchants = new Map(merchants.map(m => [m.id, m]));
        this.loadedAt = Date.now();
    }

    async getCustomer(id: string): Promise<CustomerRef | undefined> {
        await this.ensureLoaded();
        return this.customers.get(id);
    }

    async getMerchant(id: number): Promise<MerchantRef | undefined> {
        await this.ensureLoaded();
        return this.merchants.get(id);
    }

    async all(): Promise<{ customers: CustomerRef[]; merchants: MerchantRef[] }> {
        await this.ensureLoaded();
        return { customers: [...this.customers.values()], merchants: [...this.merchants.values()] };
    }
}

export const referenceService = new ReferenceService();
