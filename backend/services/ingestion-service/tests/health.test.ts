// Unit tests for the transaction validator (no infrastructure needed)
import { TransactionSchema } from '../src/api/validators';

const valid = {
    txId: 'tx_123',
    customerId: 'C0042',
    merchantId: 30,
    amount: 143.44,
    currency: 'USD',
    channel: 'POS',
    deviceId: 'dev_81',
};

describe('Transaction Validator', () => {
    it('accepts a valid payment', () => {
        expect(TransactionSchema.safeParse(valid).success).toBe(true);
    });

    it('rejects a negative amount', () => {
        expect(TransactionSchema.safeParse({ ...valid, amount: -50 }).success).toBe(false);
    });

    it('rejects a malformed customer id', () => {
        expect(TransactionSchema.safeParse({ ...valid, customerId: 'user_abc' }).success).toBe(false);
    });

    it('rejects an unknown channel', () => {
        expect(TransactionSchema.safeParse({ ...valid, channel: 'Fax' }).success).toBe(false);
    });

    it('defaults simulator ground truth fields', () => {
        const r = TransactionSchema.parse({ ...valid, sim: {} });
        expect(r.sim).toEqual({ scenario: 'NORMAL', isFraud: false });
    });
});
