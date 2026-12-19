import { z } from 'zod';

/**
 * A payment as the bank's channel sends it: raw attributes only.
 * Everything else (MCC, locations, distance, hour, velocity, new device, ...)
 * is derived by the ingestion service, mirroring dataset/FraudX_SimS.csv.
 */
export const TransactionSchema = z.object({
    txId: z.string().min(1).max(100),
    customerId: z.string().regex(/^C\d{4}$/, 'customerId must look like C0042'),
    merchantId: z.number().int().nonnegative(),
    amount: z.number().positive().max(10_000_000),
    currency: z.enum(['USD', 'EUR', 'GBP', 'INR']).default('USD'),
    channel: z.enum(['POS', 'Mobile', 'Web']),
    deviceId: z.string().min(1).max(100),
    timestamp: z.string().datetime({ offset: true }).optional(), // defaults to now

    // Ground truth, only sent by the simulator (used for evaluation, never for detection)
    sim: z
        .object({
            scenario: z.string().max(40).default('NORMAL'),
            isFraud: z.boolean().default(false),
        })
        .optional(),
});

export type TransactionInput = z.infer<typeof TransactionSchema>;
